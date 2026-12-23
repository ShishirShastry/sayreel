import { mkdtemp, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({}))
const { findHelper, HelperRun } = await import('../src/main/recorder/helper')
const { copyTrack } = await import('../src/main/recorder/media')

const fake = resolve('native/fake/screen-capture.mjs')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function run(mode = '', readyWithin?: number) {
  const folder = await mkdtemp(join(tmpdir(), 'helper-'))
  const output = join(folder, 'screen.part.mp4')
  const started: { startedAt: number; width: number }[] = []
  const command = { file: process.execPath, args: [fake], env: { FAKE_HELPER: mode } }
  const helper = new HelperRun(command, { target: { display: '1' }, fps: 30, output }, (s) => started.push(s), readyWithin)
  return { helper, output, started, length: async () => (await copyTrack(output, join(folder, 'screen.mp4'), 'video'))?.duration ?? 0 }
}

describe('screen recording program', () => {
  it('is only used where there is one', () => {
    const o = { packaged: true, resources: '/none', roots: [], node: 'node' }
    expect(findHelper({ ...o, platform: 'linux' })).toBeNull()
    expect(findHelper({ ...o, platform: 'darwin' })).toBeNull()
    expect(findHelper({ ...o, platform: 'linux', override: fake })).toBeNull()
    expect(findHelper({ ...o, packaged: false, platform: 'linux', override: fake })?.args).toEqual([fake])
  })
  it('waits for the start and leaves out pauses, by the moments it is given', async () => {
    const { helper, output, started, length } = await run()
    await helper.ready
    await wait(300)
    expect((await stat(output).catch(() => null))?.size ?? 0).toBeLessThan(2000)
    const at = Date.now()
    helper.resume(at)
    await wait(600)
    const paused = Date.now()
    helper.pause(paused)
    await wait(500)
    const again = Date.now()
    helper.resume(again)
    await wait(400)
    const end = Date.now()
    expect(await helper.finish(end)).toBeUndefined()
    const recorded = (paused - at + end - again) / 1000
    expect(started).toMatchObject([{ startedAt: at, width: 1280 }])
    expect(helper.duration).toBeCloseTo(recorded, 1)
    expect(await length()).toBeCloseTo(recorded, 1)
  }, 15_000)
  it('says when it can not start', async () => {
    await expect((await run('permission')).helper.ready).rejects.toMatchObject({ code: 'permission' })
    const { helper } = await run('silent', 300)
    await expect(helper.ready).rejects.toMatchObject({ code: 'timeout' })
    await helper.ended
    const missing = new HelperRun({ file: '/none', args: [] }, { target: { window: '1' }, fps: 30, output: '/none' }, () => {})
    await expect(missing.ready).rejects.toMatchObject({ code: 'spawn' })
  }, 15_000)
  it('keeps what a crash left, and notices a closed window', async () => {
    const a = await run('crash')
    await a.helper.ready
    a.helper.resume(Date.now())
    expect(await a.helper.ended).toMatchObject({ code: 'crash' })
    expect(await a.length()).toBeGreaterThan(0.5)
    const b = await run('closed')
    await b.helper.ready
    b.helper.resume(Date.now())
    expect(await b.helper.ended).toMatchObject({ code: 'closed' })
    expect(await b.length()).toBeGreaterThan(1.4)
  }, 15_000)
})
