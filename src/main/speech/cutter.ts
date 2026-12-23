export const RATE = 16000
export const FRAME = 512

export interface Stretch {
  /** Position of the first sample since the start */
  start: number
  samples: Float32Array
}

export interface CutOptions {
  /** Speech goes on in the same stretch when the pause is shorter than this (seconds, on top of the detector's own) */
  hang: number
  /** A stretch this long ends at the next pause, however short */
  enough: number
  /** A stretch never gets longer: it is cut at the quietest place */
  longest: number
}

const LEAD = Math.ceil((0.4 * RATE) / FRAME)

/** Cuts endless audio into stretches of speech. Keeps only the stretch it is in. */
export class Cutter {
  private frames: Float32Array[] = []
  /** Position of frames[0] */
  private first = 0
  private position = 0
  private rest: Float32Array = new Float32Array(0)
  private open = false
  /** Frames since speech stopped, while waiting whether it goes on */
  private quiet = 0

  /** detect: takes FRAME samples, says whether there is speech now */
  constructor(private readonly detect: (frame: Float32Array) => boolean, private readonly options: CutOptions, private readonly onStretch: (s: Stretch) => void) {}

  get speaking(): boolean {
    return this.open
  }
  get seconds(): number {
    return this.open ? (this.frames.length * FRAME) / RATE : 0
  }

  push(pcm: Float32Array): void {
    let at = 0
    if (this.rest.length) {
      at = Math.min(FRAME - this.rest.length, pcm.length)
      this.rest = join([this.rest, pcm.subarray(0, at)])
      if (this.rest.length < FRAME) return
      this.frame(this.rest)
      this.rest = new Float32Array(0)
    }
    for (; at + FRAME <= pcm.length; at += FRAME) this.frame(pcm.slice(at, at + FRAME))
    this.rest = pcm.slice(at)
  }

  /** The stretch so far */
  current(): Stretch | null {
    return this.open ? { start: this.first, samples: join(this.frames) } : null
  }

  flush(): void {
    if (this.rest.length) {
      const last = new Float32Array(FRAME)
      last.set(this.rest)
      this.rest = new Float32Array(0)
      this.frame(last)
    }
    if (this.open) this.close(this.frames.length)
  }

  private frame(frame: Float32Array): void {
    const speech = this.detect(frame)
    if (!this.frames.length) this.first = this.position
    this.frames.push(frame)
    this.position += FRAME
    if (!this.open) {
      if (speech) {
        this.open = true
        this.quiet = 0
      } else if (this.frames.length > LEAD) {
        this.frames.shift()
        this.first += FRAME
      }
      return
    }
    this.quiet = speech ? 0 : this.quiet + 1
    const seconds = (n: number): number => (n * FRAME) / RATE
    if (this.quiet && (seconds(this.quiet) >= this.options.hang || seconds(this.frames.length) >= this.options.enough)) {
      this.close(this.frames.length)
    } else if (seconds(this.frames.length) >= this.options.longest) {
      this.close(this.quietest())
      this.open = true
    }
  }

  private close(count: number): void {
    const samples = join(this.frames.slice(0, count))
    const start = this.first
    this.frames = this.frames.slice(count)
    this.first += count * FRAME
    this.open = false
    this.quiet = 0
    this.onStretch({ start, samples })
  }

  /** Index after the quietest 100 ms of the last third */
  private quietest(): number {
    const loud = this.frames.map((f) => f.reduce((sum, x) => sum + x * x, 0))
    let best = this.frames.length
    let least = Infinity
    for (let i = Math.floor(loud.length * 0.66); i + 3 < loud.length; i++) {
      const sum = loud[i] + loud[i + 1] + loud[i + 2]
      if (sum < least) [best, least] = [i + 2, sum]
    }
    return best
  }
}

export function join(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
