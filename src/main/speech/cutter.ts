export const RATE = 16000
export const FRAME = 512

export interface Stretch {
  /** Position of the first sample since the start */
  start: number
  samples: Float32Array
  /** The part that belongs to this stretch, as positions since the start. The rest is only there to be heard along with it. */
  from: number
  to: number
  /** Which frames have speech */
  speech: boolean[]
}

export interface CutOptions {
  /** Speech goes on in the same stretch when the pause is shorter than this (seconds, on top of the detector's own) */
  hang: number
  /** The detector's own pause: it says that speech is over this many seconds after the last sound */
  pause: number
  /** A stretch this long ends at the next pause, however short */
  enough: number
  /** A stretch never gets longer: it is cut at the quietest place */
  longest: number
}

/** Sound kept before the detector notices speech. It notices soft starts ("the", "I") late. */
const LEAD = Math.ceil((0.8 * RATE) / FRAME)
/** Both sides of a cut inside speech get this much of the other side, so that no word is heard only in part. */
const OVERLAP = Math.ceil((1.2 * RATE) / FRAME)

/** Cuts endless audio into stretches of speech. Keeps only the stretch it is in. */
export class Cutter {
  private frames: Float32Array[] = []
  private marks: boolean[] = []
  /** Frames at the beginning that belong to the stretch before */
  private before = 0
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
    return this.open ? this.stretch(this.frames.length, this.frames.length) : null
  }

  flush(): void {
    if (this.rest.length) {
      const last = new Float32Array(FRAME)
      last.set(this.rest)
      this.rest = new Float32Array(0)
      this.frame(last)
    }
    if (this.open) this.close(this.frames.length, this.frames.length, this.frames.length)
  }

  private stretch(owned: number, heard: number): Stretch {
    return {
      start: this.first, samples: join(this.frames.slice(0, heard)), from: this.first + this.before * FRAME, to: this.first + owned * FRAME,
      speech: this.marks.slice(0, heard)
    }
  }

  private frame(frame: Float32Array): void {
    const speech = this.detect(frame)
    if (!this.frames.length) this.first = this.position
    this.frames.push(frame)
    this.marks.push(speech)
    this.position += FRAME
    if (!this.open) {
      if (speech) {
        this.open = true
        this.quiet = 0
      } else if (this.frames.length > LEAD) {
        this.frames.shift()
        this.marks.shift()
        this.before = Math.max(0, this.before - 1)
        this.first += FRAME
      }
      return
    }
    this.quiet = speech ? 0 : this.quiet + 1
    const seconds = (n: number): number => (n * FRAME) / RATE
    if (this.quiet && (seconds(this.quiet) >= this.options.hang || seconds(this.frames.length) >= this.options.enough)) {
      // The pause belongs to both: the end of this stretch and the start of the next one.
      const n = this.frames.length
      const silent = Math.max(1, Math.min(n - 1, n - this.quiet - Math.floor((this.options.pause * RATE) / FRAME) + 6))
      this.close(n, n, silent)
    } else if (seconds(this.frames.length) >= this.options.longest) {
      const n = this.frames.length
      const cut = this.quietest(Math.floor(n * 0.66), n - OVERLAP)
      this.close(cut, Math.min(n, cut + OVERLAP), cut - OVERLAP)
      this.open = true
    }
  }

  /** `keep`: the next stretch begins at this frame */
  private close(owned: number, heard: number, keep: number): void {
    const stretch = this.stretch(owned, heard)
    this.frames = this.frames.slice(keep)
    this.marks = this.marks.slice(keep)
    this.first += keep * FRAME
    // Where only silence is shared, words need no owner.
    this.before = heard > owned ? owned - keep : 0
    this.open = false
    this.quiet = 0
    this.onStretch(stretch)
  }

  /** The place with the quietest 100 ms between two frames */
  private quietest(from: number, to: number): number {
    const loud = this.frames.slice(from, to).map((f) => f.reduce((sum, x) => sum + x * x, 0))
    if (loud.length < 4) return to
    let best = to
    let least = Infinity
    for (let i = 0; i + 3 <= loud.length; i++) {
      const sum = loud[i] + loud[i + 1] + loud[i + 2]
      if (sum < least) [best, least] = [from + i + 2, sum]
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
