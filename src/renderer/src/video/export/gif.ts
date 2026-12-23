/** Makes animated GIFs: a palette for each scene, steady dithering, and only the parts that changed. */

const clear = 255 // palette place for "keep what is there"

/** Up to 255 colours that fit the picture best: boxes of similar colours are split where they differ most. */
export function makePalette(rgba: Uint8ClampedArray, colours = 255): Uint8Array {
  const n = 32768
  const count = new Float64Array(n)
  const sums = [new Float64Array(n), new Float64Array(n), new Float64Array(n)]
  const step = rgba.length > 4 * 600_000 ? 8 : 4
  for (let i = 0; i < rgba.length; i += step) {
    const b = ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3)
    count[b]++
    sums[0][b] += rgba[i]
    sums[1][b] += rgba[i + 1]
    sums[2][b] += rgba[i + 2]
  }
  // Small areas of their own colour (a button, a cursor) matter more than their size says.
  const weight = count.map((c) => c ** 0.6)
  const mean = sums.map((s) => s.map((v, i) => (count[i] ? v / count[i] : 0)))
  interface Box { items: number[]; axis: number; middle: number; spread: number }
  const box = (items: number[]): Box => {
    let total = 0
    const m = [0, 0, 0]
    for (const b of items) {
      total += weight[b]
      for (let c = 0; c < 3; c++) m[c] += mean[c][b] * weight[b]
    }
    const v = [0, 0, 0]
    for (let c = 0; c < 3; c++) {
      m[c] /= total
      for (const b of items) v[c] += weight[b] * (mean[c][b] - m[c]) ** 2
    }
    v[1] *= 1.5 // the eye sees green best
    const axis = v[0] > v[1] ? (v[0] > v[2] ? 0 : 2) : v[1] > v[2] ? 1 : 2
    return { items, axis, middle: m[axis], spread: items.length > 1 ? v[axis] : 0 }
  }
  const all: number[] = []
  for (let b = 0; b < n; b++) if (count[b]) all.push(b)
  const boxes = [box(all)]
  while (boxes.length < colours) {
    let widest = 0
    for (let i = 1; i < boxes.length; i++) if (boxes[i].spread > boxes[widest].spread) widest = i
    const { items, axis, middle, spread } = boxes[widest]
    if (spread < 1e-9) break
    const low = items.filter((b) => mean[axis][b] <= middle)
    const high = items.filter((b) => mean[axis][b] > middle)
    if (!low.length || !high.length) {
      boxes[widest].spread = 0
      continue
    }
    boxes[widest] = box(low)
    boxes.push(box(high))
  }
  const palette = new Uint8Array(768)
  boxes.forEach(({ items }, i) => {
    let total = 0
    const m = [0, 0, 0]
    for (const b of items) {
      total += count[b]
      for (let c = 0; c < 3; c++) m[c] += sums[c][b]
    }
    for (let c = 0; c < 3; c++) palette[i * 3 + c] = Math.round(m[c] / total)
  })
  for (let i = boxes.length; i < 256; i++) palette.set(palette.subarray(0, 3), i * 3)
  return palette
}

const bayer = new Float32Array(64)
for (let y = 0; y < 8; y++)
  for (let x = 0; x < 8; x++) {
    let v = 0
    for (let bit = 0; bit < 3; bit++) v |= ((((x ^ y) >> bit) & 1) << (5 - 2 * bit)) | (((y >> bit) & 1) << (4 - 2 * bit))
    bayer[y * 8 + x] = (v + 0.5) / 64 - 0.5
  }

export class GifEncoder {
  private readonly shown: Uint8ClampedArray
  private readonly nearest = new Int16Array(262_144)
  private palette: Uint8Array | null = null
  private globalPalette: Uint8Array | null = null
  private paletteError = 0
  private waiting: { bytes: Uint8Array; time: number } | null = null

  /** @param tolerance differences up to this (0..255) count as noise and are left out */
  constructor(private readonly width: number, private readonly height: number, private readonly tolerance: number) {
    this.shown = new Uint8ClampedArray(width * height * 4)
  }

  /** Time in seconds. Returns bytes that are ready for the file. */
  add(rgba: Uint8ClampedArray, time: number): Uint8Array[] {
    const { width, height, shown, tolerance } = this
    const out: Uint8Array[] = []
    const first = !this.palette
    let left = width, right = -1, top = height, bottom = -1
    const changed = new Uint8Array(width * height)
    let changes = 0
    for (let y = 0, p = 0; y < height; y++)
      for (let x = 0; x < width; x++, p++) {
        const i = p * 4
        if (
          first ||
          Math.abs(rgba[i] - shown[i]) > tolerance ||
          Math.abs(rgba[i + 1] - shown[i + 1]) > tolerance ||
          Math.abs(rgba[i + 2] - shown[i + 2]) > tolerance
        ) {
          changed[p] = 1
          changes++
          if (x < left) left = x
          if (x > right) right = x
          if (y < top) top = y
          if (y > bottom) bottom = y
        }
      }
    if (!changes) return out
    if (first || (changes > width * height * 0.002 && this.error(rgba, changed) > Math.max(30, this.paletteError * 2.5))) {
      this.palette = makePalette(rgba)
      this.nearest.fill(-1)
      this.paletteError = this.error(rgba, changed)
    }
    const w = right - left + 1
    const h = bottom - top + 1
    const pixels = new Uint8Array(w * h)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = (y + top) * width + x + left
        if (!changed[p]) {
          pixels[y * w + x] = clear
          continue
        }
        const i = p * 4
        pixels[y * w + x] = this.pick(rgba[i], rgba[i + 1], rgba[i + 2], bayer[((y + top) & 7) * 8 + ((x + left) & 7)])
        shown[i] = rgba[i]
        shown[i + 1] = rgba[i + 1]
        shown[i + 2] = rgba[i + 2]
      }
    if (first) {
      this.globalPalette = this.palette
      out.push(this.header())
    }
    out.push(...this.release(time))
    this.waiting = { bytes: this.image(pixels, left, top, w, h, first), time }
    return out
  }

  /** @param time end of the last picture */
  finish(time: number): Uint8Array[] {
    return [...this.release(time), new Uint8Array([0x3b])]
  }

  /** A picture is written only when the next one comes, because its length comes before it in the file. */
  private release(time: number): Uint8Array[] {
    if (!this.waiting) return []
    const { bytes, time: start } = this.waiting
    // Rounded from the start of the film, so that the total stays right. Players do not accept less than 2.
    const delay = Math.min(65535, Math.max(2, Math.round(time * 100) - Math.round(start * 100)))
    bytes[4] = delay & 255
    bytes[5] = delay >> 8
    this.waiting = null
    return [bytes]
  }

  private pick(r: number, g: number, b: number, dither: number): number {
    const palette = this.palette!
    const i = this.closest(r, g, b)
    const off = Math.max(Math.abs(palette[i * 3] - r), Math.abs(palette[i * 3 + 1] - g), Math.abs(palette[i * 3 + 2] - b))
    if (off <= 3) return i // flat areas and text stay clean
    const d = dither * Math.min(off * 2.5, 40)
    return this.closest(r + d, g + d, b + d)
  }

  private closest(r: number, g: number, b: number): number {
    const key = (Math.max(0, Math.min(255, r)) >> 2 << 12) | (Math.max(0, Math.min(255, g)) >> 2 << 6) | (Math.max(0, Math.min(255, b)) >> 2)
    const known = this.nearest[key]
    if (known >= 0) return known
    const palette = this.palette!
    const cr = ((key >> 12) * 255) / 63
    const cg = (((key >> 6) & 63) * 255) / 63
    const cb = ((key & 63) * 255) / 63
    let best = 0
    let least = Infinity
    for (let i = 0; i < clear; i++) {
      const dr = palette[i * 3] - cr
      const dg = palette[i * 3 + 1] - cg
      const db = palette[i * 3 + 2] - cb
      const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db
      if (d < least) {
        least = d
        best = i
      }
    }
    this.nearest[key] = best
    return best
  }

  /** Mean squared distance of the changed pixels to the present palette */
  private error(rgba: Uint8ClampedArray, changed: Uint8Array): number {
    const palette = this.palette!
    let sum = 0
    let seen = 0
    for (let p = 0; p < changed.length; p += 3) {
      if (!changed[p]) continue
      const i = p * 4
      const c = this.closest(rgba[i], rgba[i + 1], rgba[i + 2]) * 3
      sum += (palette[c] - rgba[i]) ** 2 + (palette[c + 1] - rgba[i + 1]) ** 2 + (palette[c + 2] - rgba[i + 2]) ** 2
      seen++
    }
    return seen ? sum / seen : 0
  }

  private header(): Uint8Array {
    const { width, height } = this
    return Uint8Array.from([
      ...ascii('GIF89a'), width & 255, width >> 8, height & 255, height >> 8, 0xf7, 0, 0,
      ...this.globalPalette!,
      0x21, 0xff, 11, ...ascii('NETSCAPE2.0'), 3, 1, 0, 0, 0 // repeat for ever
    ])
  }

  private image(pixels: Uint8Array, x: number, y: number, w: number, h: number, first: boolean): Uint8Array {
    const local = this.palette !== this.globalPalette
    const head = [
      0x21, 0xf9, 4, first ? 0x04 : 0x05, 0, 0, clear, 0,
      0x2c, x & 255, x >> 8, y & 255, y >> 8, w & 255, w >> 8, h & 255, h >> 8, local ? 0x87 : 0
    ]
    const data = lzw(pixels)
    const out = new Uint8Array(head.length + (local ? 768 : 0) + data.length)
    out.set(head)
    if (local) out.set(this.palette!, head.length)
    out.set(data, out.length - data.length)
    return out
  }
}

const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0))

/** GIF's variant of LZW with 8-bit pixels, in blocks of up to 255 bytes */
export function lzw(pixels: Uint8Array): Uint8Array {
  let out = new Uint8Array(1024 + (pixels.length >> 2))
  let size = 0
  const push = (byte: number): void => {
    if (size === out.length) {
      const larger = new Uint8Array(out.length * 2)
      larger.set(out)
      out = larger
    }
    out[size++] = byte
  }
  push(8)
  let blockAt = size
  push(0)
  let bits = 0
  let held = 0
  const byte = (value: number): void => {
    push(value)
    if (size - blockAt === 256) {
      out[blockAt] = 255
      blockAt = size
      push(0)
    }
  }
  let width = 9
  const code = (value: number): void => {
    held |= value << bits
    bits += width
    while (bits >= 8) {
      byte(held & 255)
      held >>>= 8
      bits -= 8
    }
  }
  const slots = 16384
  const keys = new Int32Array(slots).fill(-1)
  const values = new Uint16Array(slots)
  const reset = 256
  let next = 258
  code(reset)
  let prefix = pixels[0]
  for (let i = 1; i < pixels.length; i++) {
    const key = (prefix << 8) | pixels[i]
    let slot = (Math.imul(key, 0x9e3779b1) >>> 18) & (slots - 1)
    while (keys[slot] !== -1 && keys[slot] !== key) slot = (slot + 1) & (slots - 1)
    if (keys[slot] === key) {
      prefix = values[slot]
      continue
    }
    code(prefix)
    if (next < 4096) {
      if (next === 1 << width) width++
      keys[slot] = key
      values[slot] = next++
    } else {
      code(reset)
      keys.fill(-1)
      next = 258
      width = 9
    }
    prefix = pixels[i]
  }
  code(prefix)
  // The reader adds one more entry after the last code, which can make the end code wider.
  if (next < 4096 && next === 1 << width) width++
  code(257)
  if (bits > 0) byte(held & 255)
  out[blockAt] = size - blockAt - 1
  if (out[blockAt] !== 0) push(0)
  return out.slice(0, size)
}
