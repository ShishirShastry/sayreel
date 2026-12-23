import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { InputEvent } from '../src/main/lib/input'

vi.mock('electron', () => ({}))
const { barPlace, canHideFromCapture } = await import('../src/main/recorder/bar')
const { CursorLog, parseLines, placeIn, placeInWindow, shortcutLabel } = await import('../src/main/recorder/cursor')
const { PartFile } = await import('../src/main/recorder/files')
const { projectFolder } = await import('../src/main/recorder/store')
const { Timeline } = await import('../src/main/recorder/timeline')
const { alignSound, fit } = await import('../src/renderer/src/pages/recorder/capture/align')
const { candidates } = await import('../src/renderer/src/pages/recorder/capture/codec')
const { drawRect, resizeRect, shapeRect } = await import('../src/renderer/src/pages/recorder/region-math')

const press = (key: string, mods: Partial<Record<'ctrl' | 'alt' | 'shift' | 'meta', boolean>> = {}, type: 'keydown' | 'keyup' = 'keydown') =>
  ({ type, key, keycode: key.charCodeAt(0), ctrl: false, alt: false, shift: false, meta: false, ...mods }) as Extract<InputEvent, { type: 'keydown' | 'keyup' }>

describe('recorded time', () => {
  it('leaves out pauses', () => {
    const t = new Timeline()
    expect(t.at(5)).toBeNull()
    t.resume(1000)
    t.pause(3000)
    t.resume(10_000)
    expect(t.at(900)).toBeNull()
    expect(t.at(2000)).toBe(1)
    expect(t.at(5000)).toBeNull()
    expect(t.at(10_500)).toBe(2.5)
    t.pause(11_000)
    expect(t.elapsed(99_000)).toBe(3)
  })
})

describe('sound against the clock', () => {
  it('fills silence, gives back what came too early, and ignores uneven delivery', () => {
    expect(alignSound(0, 480, 480, 48000, true)).toEqual({ silence: 480, skip: 0 })
    expect(alignSound(1000, 900, 480, 48000, true)).toEqual({ silence: 0, skip: 100 })
    expect(alignSound(1000, 0, 480, 48000, true)).toEqual({ silence: 0, skip: 480 })
    expect(alignSound(48000, 48900, 480, 48000, false)).toEqual({ silence: 0, skip: 0 })
    expect(alignSound(48000, 96000, 480, 48000, false)).toEqual({ silence: 48000, skip: 0 })
  })
})

describe('pointer and keys', () => {
  it('never keeps typed text', () => {
    const log = new CursorLog('win32')
    for (const [i, c] of [...'Secret'].entries()) log.input(i / 10, press(c.toUpperCase(), { shift: i === 0 }), null)
    log.input(1, press('Q', { ctrl: true, alt: true }), null) // AltGr
    log.input(1.1, press('E', { alt: true }), null)
    log.input(5, press('C', { ctrl: true }), null)
    log.input(5.1, press('C', { ctrl: true }), null) // held down
    const lines = log.takeLines()
    const track = log.finish(10)
    expect(track.keys).toEqual([{ t: 5, label: 'Ctrl C' }])
    expect(track.typing).toHaveLength(1)
    expect(JSON.stringify(track) + lines).not.toMatch(/secret|"[SEQ]"/i)
  })
  it('names shortcuts like each system does', () => {
    expect(shortcutLabel(press('C', { meta: true, shift: true }), 'darwin')).toBe('⇧ ⌘ C')
    expect(shortcutLabel(press('C', { ctrl: true, shift: true }), 'linux')).toBe('Ctrl Shift C')
    expect(shortcutLabel(press('F4', { alt: true }), 'win32')).toBe('Alt F4')
    expect(shortcutLabel(press('A', { alt: true }), 'darwin')).toBeNull()
  })
  it('keeps rests of the pointer in place and survives a cut-off file', () => {
    const log = new CursorLog('linux')
    for (const [t, x] of [[0, 0.1], [1, 0.1], [2, 0.1], [2.1, 0.2]]) log.move(t, { x, y: 0.5 })
    const file = log.takeLines()
    expect(log.finish(9).samples.map((s) => [s.t, s.x])).toEqual([[0, 0.1], [2, 0.1], [2.1, 0.2]])
    expect(parseLines(`${file}{"s":[3,0.`, 9).samples).toHaveLength(3)
  })
  it('places the pointer on a second screen and in a resized window', () => {
    expect(placeIn({ x: -960, y: 540 }, { x: -1920, y: 0, width: 1920, height: 1080 })).toEqual({ x: 0.5, y: 0.5 })
    // Twice as wide as at the start: the picture is half as high, in the middle
    expect(placeInWindow({ x: 0, y: 0 }, { x: 0, y: 0, width: 200, height: 100 }, { width: 100, height: 100 })).toEqual({ x: 0, y: 0.25 })
    expect(fit(200, 100, 100, 100)).toEqual([0, 25, 100, 50])
  })
})

describe('recording bar', () => {
  const one = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const two = { bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1080 } }
  it('stays out of the picture where it can', () => {
    expect(barPlace(one, undefined, [one], false).inPicture).toBe(true)
    expect(barPlace(one, undefined, [one], true).inPicture).toBe(false)
    expect(barPlace(one, undefined, [one, two], false)).toMatchObject({ inPicture: false, x: 2680 })
    expect(barPlace(one, { x: 0, y: 0, width: 1, height: 0.5 }, [one], false).inPicture).toBe(false)
    expect(canHideFromCapture('darwin', '26.1.0')).toBe(false)
    expect(canHideFromCapture('win32', '10.0.26100')).toBe(true)
  })
})

describe('area', () => {
  const area = { width: 1000, height: 600 }
  it('keeps the shape and stays on the screen', () => {
    const r = resizeRect({ x: 500, y: 300, width: 160, height: 90 }, 'se', 2000, 2000, area, 16 / 9)
    expect(r.width / r.height).toBeCloseTo(16 / 9)
    expect(r.x + r.width).toBeLessThanOrEqual(1000.001)
    expect(r.y + r.height).toBeLessThanOrEqual(600.001)
    expect(drawRect(500, 300, 400, 200, area, null)).toEqual({ x: 400, y: 200, width: 100, height: 100 })
    const tall = shapeRect({ x: 0, y: 0, width: 1000, height: 600 }, 9 / 16, area)
    expect(tall.height).toBeCloseTo(600)
    expect(tall.width / tall.height).toBeCloseTo(9 / 16)
  })
})

describe('video format', () => {
  it('uses even sizes and a level that allows the size and speed', () => {
    const [first] = candidates(1921, 1081, 60)
    expect(first.config).toMatchObject({ width: 1920, height: 1080, codec: 'avc1.64002a', hardwareAcceleration: 'prefer-hardware' })
    expect(candidates(3840, 2160, 60)[0].config.codec).toBe('avc1.640034')
    expect(candidates(6016, 3384, 60).some((c) => c.config.width === 3840 && c.config.height === 2160)).toBe(true)
  })
})

describe('files', () => {
  it('writes at any position, and leaves nothing behind when it fails', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'files-'))
    const path = join(folder, 'a.mp4')
    await writeFile(path, 'old')
    const good = await PartFile.create(path)
    await Promise.all([good.write(new Uint8Array([3, 4]), 2), good.write(new Uint8Array([1, 2]), 0)])
    expect(await readFile(path, 'utf8')).toBe('old')
    await good.end(true)
    expect([...(await readFile(path))]).toEqual([1, 2, 3, 4])
    const bad = await PartFile.create(join(folder, 'b.mp4'))
    await expect(bad.write(new Uint8Array([1]), -1)).rejects.toThrow()
    await bad.end(false)
    expect(await readdir(folder)).toEqual(['a.mp4'])
  })
  it('refuses project names that lead elsewhere', () => {
    for (const id of ['..', '../x', 'a/b', '', '.', null, 'a\\b']) expect(() => projectFolder('/data', id)).toThrow()
    expect(projectFolder('/data', '20260101-101010-abcde')).toBe(join(resolve('/data'), '20260101-101010-abcde'))
  })
})
