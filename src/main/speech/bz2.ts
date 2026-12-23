/**
 * bzip2 in plain TypeScript, so that model archives open on every system without outside tools.
 * Blocks in a bzip2 file do not depend on each other. A block belongs to the byte range its first byte is in,
 * so several processes can each take a range of the file.
 */
import type { FileHandle } from 'node:fs/promises'

const BLOCK_HI = 0x314159
const BLOCK_LO = 0x265359
const END_HI = 0x177245
const END_LO = 0x385090
/** More than the largest possible compressed block */
const OVERLAP = 2_000_000
const MAX_BLOCK = 900_000

const crcTable = new Int32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i << 24
  for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1
  crcTable[i] = c
}

const damaged = (why: string): Error => new Error(`The archive is damaged (${why}).`)

class Block {
  private buf: Uint8Array = new Uint8Array(0)
  private at = 0
  private hold = 0
  private count = 0
  private readonly tt = new Uint32Array(MAX_BLOCK)
  private readonly selectors = new Uint8Array(32768)
  private readonly lengths = new Uint8Array(258)
  // For each of the six tables: a 10-bit shortcut (symbol << 5 | length), then the usual limit/base/perm for longer codes
  private readonly fast = Array.from({ length: 6 }, () => new Uint16Array(1024))
  private readonly limit = Array.from({ length: 6 }, () => new Int32Array(22))
  private readonly base = Array.from({ length: 6 }, () => new Int32Array(22))
  private readonly perm = Array.from({ length: 6 }, () => new Uint16Array(258))
  private out = new Uint8Array(MAX_BLOCK * 2)

  seek(buf: Uint8Array, bit: number): void {
    this.buf = buf
    this.at = bit >>> 3
    this.hold = 0
    this.count = 0
    if (bit & 7) this.bits(bit & 7)
  }
  get position(): number {
    return this.at * 8 - this.count
  }

  /** Up to 24 bits */
  bits(n: number): number {
    while (this.count < n) {
      this.hold = (this.hold << 8) | (this.buf[this.at++] ?? 0)
      this.count += 8
    }
    this.count -= n
    return (this.hold >>> this.count) & ((1 << n) - 1)
  }

  /** Decodes the block after its 48-bit mark. Returns the bytes, valid until the next call, and the stored checksum. */
  decode(): { data: Uint8Array; crc: number } {
    const want = ((this.bits(16) << 16) | this.bits(16)) >>> 0
    if (this.bits(1)) throw damaged('unsupported block')
    const origin = this.bits(24)

    const used = this.bits(16)
    const symbols = new Uint8Array(256)
    let kinds = 0
    for (let i = 0; i < 16; i++) {
      if (!(used & (0x8000 >> i))) continue
      const row = this.bits(16)
      for (let j = 0; j < 16; j++) if (row & (0x8000 >> j)) symbols[kinds++] = i * 16 + j
    }
    const tables = this.bits(3)
    const selectorCount = this.bits(15)
    if (!kinds || tables < 2 || tables > 6 || !selectorCount) throw damaged('block header')
    const order = [0, 1, 2, 3, 4, 5]
    for (let i = 0; i < selectorCount; i++) {
      let j = 0
      while (this.bits(1)) if (++j >= tables) throw damaged('selector')
      const [t] = order.splice(j, 1)
      order.unshift(t)
      this.selectors[i] = t
    }
    const size = kinds + 2
    for (let t = 0; t < tables; t++) {
      let length = this.bits(5)
      for (let i = 0; i < size; i++) {
        for (;;) {
          if (length < 1 || length > 20) throw damaged('code length')
          if (!this.bits(1)) break
          length += this.bits(1) ? -1 : 1
        }
        this.lengths[i] = length
      }
      this.build(t, size)
    }

    // Huffman, move-to-front and zero runs
    const tt = this.tt
    const counts = new Int32Array(256)
    const buf = this.buf
    let { at, hold, count } = this
    const end = kinds + 1
    let n = 0
    let run = 0
    let runBit = 1
    let group = 0
    let left = 0
    let fast = this.fast[0]
    let table = 0
    for (;;) {
      if (left === 0) {
        if (group >= selectorCount) throw damaged('selectors end')
        table = this.selectors[group++]
        fast = this.fast[table]
        left = 50
      }
      left--
      while (count < 20) {
        // hold keeps at most 27 useful bits
        hold = (hold << 8) | buf[at++]
        count += 8
      }
      let symbol = fast[(hold >>> (count - 10)) & 1023]
      if (symbol) {
        count -= symbol & 31
        symbol >>= 5
      } else {
        const limit = this.limit[table]
        let length = 11
        let code = (hold >>> (count - 11)) & 2047
        while (length <= 20 && code > limit[length]) {
          length++
          code = (hold >>> (count - length)) & ((1 << length) - 1)
        }
        if (length > 20) throw damaged('code')
        count -= length
        symbol = this.perm[table][code - this.base[table][length]]
      }
      if (symbol <= 1) {
        run += runBit << symbol
        runBit <<= 1
        if (run > MAX_BLOCK) throw damaged('run')
        continue
      }
      if (run) {
        const byte = symbols[0]
        if (n + run > MAX_BLOCK) throw damaged('block size')
        counts[byte] += run
        tt.fill(byte, n, n + run)
        n += run
        run = 0
        runBit = 1
      }
      if (symbol === end) break
      if (n >= MAX_BLOCK) throw damaged('block size')
      const place = symbol - 1
      const byte = symbols[place]
      if (place < 16) for (let i = place; i > 0; i--) symbols[i] = symbols[i - 1]
      else symbols.copyWithin(1, 0, place)
      symbols[0] = byte
      counts[byte]++
      tt[n++] = byte
    }
    if (at > buf.length) throw damaged('it ends too early')
    this.at = at
    this.hold = hold
    this.count = count
    if (origin >= n) throw damaged('origin')

    // Undo the sorting
    let sum = 0
    for (let i = 0; i < 256; i++) {
      const c = counts[i]
      counts[i] = sum
      sum += c
    }
    for (let i = 0; i < n; i++) tt[counts[tt[i] & 255]++] |= i << 8

    // Undo the first run-length step: four equal bytes are followed by a repeat count
    let out = this.out
    let size2 = 0
    let crc = -1
    let place = tt[origin] >>> 8
    let last = -1
    let same = 0
    for (let i = 0; i < n; i++) {
      const entry = tt[place]
      place = entry >>> 8
      const byte = entry & 255
      if (size2 + 256 > out.length) {
        const bigger = new Uint8Array(out.length * 2)
        bigger.set(out)
        this.out = out = bigger
      }
      if (same === 4) {
        for (let k = 0; k < byte; k++) {
          out[size2++] = last
          crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ last]
        }
        same = 0
        last = -1
        continue
      }
      same = byte === last ? same + 1 : 1
      last = byte
      out[size2++] = byte
      crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ byte]
    }
    if (~crc >>> 0 !== want) throw damaged('checksum')
    return { data: out.subarray(0, size2), crc: want }
  }

  private build(t: number, size: number): void {
    const lengths = this.lengths
    const fast = this.fast[t].fill(0)
    const limit = this.limit[t].fill(-1)
    const base = this.base[t].fill(0)
    const perm = this.perm[t]
    let code = 0
    let index = 0
    for (let length = 1; length <= 20; length++) {
      base[length] = code - index
      for (let s = 0; s < size; s++) {
        if (lengths[s] !== length) continue
        if (length <= 10) fast.fill((s << 5) | length, code << (10 - length), (code + 1) << (10 - length))
        perm[index++] = s
        code++
      }
      if (code > 1 << length) throw damaged('codes')
      limit[length] = code - 1
      code <<= 1
    }
  }
}

/** Bit position of the next block (or end) mark whose first byte is at `from` or later and before `to`; -1 = none */
function findMark(buf: Uint8Array, from: number, to: number): number {
  let a = 0 // the 48 bits before the current position, as two halves
  let b = 0
  for (let i = from; i < Math.min(buf.length, to + 6); i++) {
    const byte = buf[i]
    for (let k = 7; k >= 0; k--) {
      a = ((a << 1) | (b >>> 23)) & 0xffffff
      b = ((b << 1) | ((byte >>> k) & 1)) & 0xffffff
      if ((b === BLOCK_LO && a === BLOCK_HI) || (b === END_LO && a === END_HI)) {
        const bit = i * 8 + (7 - k) + 1 - 48
        if (bit >= from * 8 && bit < to * 8) return bit
      }
    }
  }
  return -1
}

export interface RangeResult {
  /** Checksum of each block, in order */
  crcs: number[]
  /** Checksum at the end of the stream, when it is in this range */
  end?: number
}

/** Decodes every block that starts in [from, to) of a bzip2 file and gives the bytes to `write` in order. */
export async function decodeRange(
  file: FileHandle, from: number, to: number, write: (data: Uint8Array) => Promise<unknown>, onProgress?: (bytesRead: number) => void
): Promise<RangeResult> {
  const { size } = await file.stat()
  const stop = Math.min(to, size)
  const block = new Block()
  const window = Buffer.alloc(8_000_000 + OVERLAP)
  const result: RangeResult = { crcs: [] }
  let start = -1
  let buf: Uint8Array = window
  const load = async (position: number): Promise<void> => {
    let n = 0
    while (n < window.length) {
      const { bytesRead } = await file.read(window, n, window.length - n, position + n)
      if (!bytesRead) break
      n += bytesRead
    }
    start = position
    buf = window.subarray(0, n)
  }
  await load(from)
  if (from === 0 && !/^BZh[1-9]$/.test(Buffer.from(buf.subarray(0, 4)).toString('latin1'))) throw damaged('not a bzip2 file')

  // The first mark of the range
  let bit = findMark(buf, 0, Math.min(stop - from, buf.length))
  while (bit < 0 && start + buf.length < stop) {
    await load(start + buf.length - 6)
    bit = findMark(buf, 0, Math.min(stop - start, buf.length))
  }
  if (bit < 0) return result

  while (start + Math.floor(bit / 8) < stop) {
    if (bit / 8 > buf.length - OVERLAP && start + buf.length < size) {
      const byte = Math.floor(bit / 8)
      await load(start + byte)
      bit &= 7
    }
    block.seek(buf, bit)
    const hi = block.bits(24)
    const lo = block.bits(24)
    if (hi === BLOCK_HI && lo === BLOCK_LO) {
      const { data, crc } = block.decode()
      result.crcs.push(crc)
      await write(data)
      bit = block.position
      onProgress?.(start + Math.floor(bit / 8) - from)
    } else if (hi === END_HI && lo === END_LO) {
      result.end = ((block.bits(16) << 16) | block.bits(16)) >>> 0
      return result
    } else throw damaged('a block is missing')
  }
  return result
}

/** Checks that the ranges together hold every block of the file. */
export function checkRanges(ranges: RangeResult[]): void {
  let all = 0
  for (const r of ranges) for (const crc of r.crcs) all = (((all << 1) | (all >>> 31)) ^ crc) >>> 0
  const end = ranges.findLast((r) => r.end !== undefined)?.end
  if (end === undefined) throw damaged('it ends too early')
  if (end !== all) throw damaged('checksum')
}
