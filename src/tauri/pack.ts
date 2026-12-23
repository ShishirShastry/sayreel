/** Messages between the pages and the app's logic: JSON, with typed arrays kept as they are behind it. */
const kinds = { Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array }
type Kind = keyof typeof kinds

export function pack(value: unknown): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = []
  let size = 0
  const keep = (bytes: Uint8Array): number => {
    const at = size
    parts.push(bytes)
    size += Math.ceil(bytes.byteLength / 8) * 8 // so that every kind of number starts where it may
    return at
  }
  const plain = (v: unknown): unknown => {
    if (v === undefined) return { $: 'undefined' }
    if (typeof v === 'number' && !Number.isFinite(v)) return { $: 'number', v: String(v) }
    if (typeof v !== 'object' || v === null) return v
    if (v instanceof Date) return { $: 'Date', v: v.getTime() }
    if (v instanceof ArrayBuffer) return { $: 'ArrayBuffer', at: keep(new Uint8Array(v)), n: v.byteLength }
    if (ArrayBuffer.isView(v)) {
      // A Buffer is a Uint8Array with another name.
      const kind = v.constructor.name in kinds ? v.constructor.name : 'Uint8Array'
      return { $: kind, at: keep(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)), n: v.byteLength }
    }
    if (Array.isArray(v)) return v.map(plain)
    const out: Record<string, unknown> = {}
    for (const [key, x] of Object.entries(v)) if (x !== undefined) out[key] = plain(x)
    return out
  }
  const json = new TextEncoder().encode(JSON.stringify(plain(value)))
  const start = Math.ceil((4 + json.length) / 8) * 8
  const all = new Uint8Array(start + size)
  new DataView(all.buffer).setUint32(0, json.length, true)
  all.set(json, 4)
  let at = start
  for (const p of parts) {
    all.set(p, at)
    at += Math.ceil(p.byteLength / 8) * 8
  }
  return all
}

export function unpack(all: Uint8Array): unknown {
  const length = new DataView(all.buffer, all.byteOffset).getUint32(0, true)
  const start = Math.ceil((4 + length) / 8) * 8
  const real = (v: unknown): unknown => {
    if (typeof v !== 'object' || v === null) return v
    if (Array.isArray(v)) return v.map(real)
    const { $, at, n, v: inside } = v as { $?: string; at: number; n: number; v?: unknown }
    if ($ === undefined) {
      for (const [key, x] of Object.entries(v)) if (typeof x === 'object') (v as Record<string, unknown>)[key] = real(x)
      return v
    }
    if ($ === 'undefined') return undefined
    if ($ === 'number') return Number(inside)
    if ($ === 'Date') return new Date(inside as number)
    // A Buffer's own slice() would not copy.
    const bytes = Uint8Array.prototype.slice.call(all, start + at, start + at + n)
    if ($ === 'ArrayBuffer') return bytes.buffer
    const Type = kinds[$ as Kind] ?? Uint8Array
    return new Type(bytes.buffer, 0, n / Type.BYTES_PER_ELEMENT)
  }
  return real(JSON.parse(new TextDecoder().decode(all.subarray(4, 4 + length))))
}
