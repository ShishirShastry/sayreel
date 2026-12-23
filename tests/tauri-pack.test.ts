import { expect, test } from 'vitest'
import { pack, unpack } from '../src/tauri/pack'

test('messages between pages and logic arrive as they were', () => {
  const sent = ['a:b', 1, null, undefined, NaN, new Date(5), { s: new Float32Array([0.25, -1, 3]), b: new Uint8Array([1, 2, 3]), none: undefined, deep: [{ i: new Int16Array([-7]) }] }]
  const bytes = pack(sent)
  // Node gives a part of a larger Buffer, in any place.
  for (const at of [0, 3]) {
    const big = Buffer.alloc(bytes.length + 20, 255)
    big.set(bytes, at)
    const [, , nothing, missing, nan, date, o] = unpack(big.subarray(at, at + bytes.length)) as typeof sent
    expect([nothing, missing, nan, date]).toEqual([null, undefined, NaN, new Date(5)])
    expect(o).toEqual({ s: new Float32Array([0.25, -1, 3]), b: new Uint8Array([1, 2, 3]), deep: [{ i: new Int16Array([-7]) }] })
  }
})
