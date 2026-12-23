import { closeSync, existsSync, fstatSync, openSync, readSync, renameSync, rmSync, writeSync } from 'node:fs'

export const RATE = 16000
const HEADER = 44

export function wavHeader(channels: number, dataBytes: number): Buffer {
  const h = Buffer.alloc(HEADER)
  const size = Math.min(dataBytes, 0xffffffff - 36)
  h.write('RIFF', 0, 'latin1')
  h.writeUInt32LE(size + 36, 4)
  h.write('WAVEfmt ', 8, 'latin1')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(channels, 22)
  h.writeUInt32LE(RATE, 24)
  h.writeUInt32LE(RATE * channels * 2, 28)
  h.writeUInt16LE(channels * 2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36, 'latin1')
  h.writeUInt32LE(size, 40)
  return h
}

export function toInt16(pcm: Float32Array): Buffer {
  const out = Buffer.allocUnsafe(pcm.length * 2)
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i]
    out.writeInt16LE(v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767) || 0, i * 2)
  }
  return out
}

/** 16-bit mono WAV written straight to disk, so that a crash loses nothing but the header's length. */
export class WavWriter {
  samples = 0
  private fd: number
  private headerAt = 0

  constructor(file: string) {
    this.fd = openSync(file, 'w')
    writeSync(this.fd, wavHeader(1, 0), 0, HEADER, 0)
  }

  write(pcm: Float32Array): void {
    const bytes = toInt16(pcm)
    writeSync(this.fd, bytes, 0, bytes.length, HEADER + this.samples * 2)
    this.samples += pcm.length
    if (this.samples - this.headerAt > RATE * 10) this.header()
  }

  private header(): void {
    this.headerAt = this.samples
    writeSync(this.fd, wavHeader(1, this.samples * 2), 0, HEADER, 0)
  }

  close(): void {
    if (this.fd < 0) return
    this.header()
    closeSync(this.fd)
    this.fd = -1
  }
}

/** Reads our own WAV files. The length comes from the file's size, so an unfinished header does no harm. */
export class WavReader {
  readonly channels: number
  readonly frames: number
  private fd: number

  constructor(file: string) {
    this.fd = openSync(file, 'r')
    const h = Buffer.alloc(HEADER)
    const got = readSync(this.fd, h, 0, HEADER, 0)
    if (got < HEADER || h.toString('latin1', 0, 4) !== 'RIFF' || h.readUInt32LE(24) !== RATE || h.readUInt16LE(34) !== 16) {
      closeSync(this.fd)
      throw new Error('This is not a recording made by the app.')
    }
    this.channels = h.readUInt16LE(22)
    this.frames = Math.max(0, Math.floor((fstatSync(this.fd).size - HEADER) / (2 * this.channels)))
  }

  /** Raw interleaved 16-bit samples */
  raw(start: number, count: number): Int16Array {
    const n = Math.max(0, Math.min(count, this.frames - start))
    const out = new Int16Array(n * this.channels)
    const got = readSync(this.fd, out, 0, out.byteLength, HEADER + start * this.channels * 2)
    return got === out.byteLength ? out : out.subarray(0, Math.floor(got / 2))
  }

  close(): void {
    closeSync(this.fd)
  }
}

const breathe = (): Promise<void> => new Promise((r) => setImmediate(r))

/** Joins two mono files into one with 2 channels: left = the person, right = everybody else. Returns seconds. */
export async function mixToStereo(left: string, right: string, out: string): Promise<number> {
  const readers = [left, right].map((f) => (existsSync(f) ? new WavReader(f) : null))
  const frames = Math.max(0, ...readers.map((r) => r?.frames ?? 0))
  const fd = openSync(`${out}.new`, 'w')
  try {
    writeSync(fd, wavHeader(2, frames * 4))
    const step = RATE * 30
    for (let at = 0; at < frames; at += step) {
      const n = Math.min(step, frames - at)
      const both = new Int16Array(n * 2)
      readers.forEach((r, side) => {
        const part = r?.raw(at, n)
        if (part) for (let i = 0; i < part.length; i++) both[i * 2 + side] = part[i]
      })
      writeSync(fd, both)
      await breathe()
    }
  } catch (error) {
    rmSync(`${out}.new`, { force: true })
    throw error
  } finally {
    closeSync(fd)
    readers.forEach((r) => r?.close())
  }
  renameSync(`${out}.new`, out)
  return frames / RATE
}

export async function readChannel(file: string, channel: number, start = 0, count = Infinity): Promise<{ pcm: Float32Array; peak: number }> {
  const reader = new WavReader(file)
  try {
    const n = Math.max(0, Math.min(count, reader.frames - start))
    const pcm = new Float32Array(n)
    let peak = 0
    for (let at = 0; at < n; at += RATE * 30) {
      const part = reader.raw(start + at, Math.min(RATE * 30, n - at))
      for (let i = channel, o = at; i < part.length; i += reader.channels, o++) {
        pcm[o] = part[i] / 32768
        peak = Math.max(peak, Math.abs(pcm[o]))
      }
      await breathe()
    }
    return { pcm, peak }
  } finally {
    reader.close()
  }
}

export function wavInfo(file: string): { channels: number; frames: number } {
  const r = new WavReader(file)
  r.close()
  return { channels: r.channels, frames: r.frames }
}
