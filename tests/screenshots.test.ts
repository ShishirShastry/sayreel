import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { drawPointer, partOf, toPixels, wholeInPicture } from '../src/main/screenshots/geometry'
import { ShotStore } from '../src/main/screenshots/store'
import { change, cropOf, endStep, layoutOf, noEdit, redo, startHistory, undo } from '../src/renderer/src/pages/screenshots/edit'

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })

test('an area lands on the right pixels on screens with different scaling', () => {
  // Left: 1440 x 900 points at 2x. Right of it: 1920 x 1080 points at 1.5x.
  expect(toPixels(partOf(box(100, 50, 300, 200), box(0, 0, 1440, 900)), 2880, 1800)).toEqual(box(200, 100, 600, 400))
  expect(toPixels(partOf(box(1540, 100, 300, 200), box(1440, 0, 1920, 1080)), 2880, 1620)).toEqual(box(150, 150, 450, 300))
  // Never outside, never empty
  expect(toPixels(box(0.9, 0.9, 0.5, 0.5), 100, 100)).toEqual(box(90, 90, 10, 10))
  expect(toPixels(box(1, 1, 0, 0), 100, 100)).toEqual(box(99, 99, 1, 1))
})

test('a window is cut from the frozen picture only when all of it is there', () => {
  const windows = [{ id: 'a', name: '', bounds: box(0, 0, 100, 100) }, { id: 'b', name: '', bounds: box(50, 50, 100, 100) }, { id: 'c', name: '', bounds: box(300, 0, 400, 100) }]
  const display = box(0, 0, 500, 500)
  expect(windows.map((w) => wholeInPicture(w.id, windows, display))).toEqual([true, false, false])
})

test('the pointer is drawn at its tip and stays inside the picture', () => {
  const pixels = new Uint8Array(40 * 40 * 4).fill(128)
  drawPointer(pixels, 40, 40, 10, 10, 1)
  const at = (x: number, y: number) => pixels[(y * 40 + x) * 4]
  expect([at(12, 17), at(9, 15), at(35, 35)]).toEqual([20, 255, 128])
  expect(() => drawPointer(pixels, 40, 40, 39, 39, 2)).not.toThrow()
})

test('layout, crop and undo', () => {
  expect(cropOf({ ...noEdit, crop: box(-5, 10.4, 5000, 20) }, 100, 50)).toEqual(box(0, 10, 100, 20))
  const pretty = { ...noEdit, look: { ...noEdit.look, background: 'dusk', padding: 0.1, aspect: '16:9' as const } }
  const at = layoutOf(pretty, 1000, 1000)
  expect([at.height, Math.round((at.width / at.height) * 100), at.y]).toEqual([1200, 178, 100])
  let h = startHistory(noEdit)
  h = change(h, { ...noEdit, crop: box(0, 0, 9, 9) }, 'drag')
  h = endStep(change(h, { ...noEdit, crop: box(0, 0, 5, 5) }, 'drag'))
  expect(h.past.length).toBe(1)
  expect(undo(h).now).toBe(noEdit)
  expect(redo(undo(h)).now.crop).toEqual(box(0, 0, 5, 5))
})

test('two pictures in one second are both kept, and a missing file is left out', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'shots-'))
  const store = new ShotStore(join(folder, 'list'))
  const info = { width: 1, height: 1, scale: 1 }
  const [a, b] = [await store.add(new Uint8Array([1]), new Uint8Array([9]), join(folder, 'out'), info), await store.add(new Uint8Array([2]), new Uint8Array([9]), join(folder, 'out'), info)]
  expect(a.file).not.toBe(b.file)
  expect([...(await readFile(a.file))]).toEqual([1])
  await rm(a.file)
  const { items, total } = await new ShotStore(join(folder, 'list')).list(10)
  expect([total, items[0].id]).toEqual([1, b.id])
  await expect(store.get('../x')).rejects.toThrow()
  await rm(folder, { recursive: true })
})
