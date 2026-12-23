import { toMono, type Sound } from './source'

/**
 * Plays part of a sound faster or slower without changing its pitch (WSOLA: overlapping pieces, each shifted a little
 * so that its waves line up with the piece before it).
 */
export class Stretch {
  readonly length: number
  private readonly half: number
  private readonly search: number
  private readonly window: Float32Array
  private piece = -1
  private tail: Float32Array[]
  /** What would follow the last piece if it simply went on */
  private follow: Float32Array | null = null
  private ready: Float32Array[]
  private done = 0

  /** Positions are in samples of the sound. */
  constructor(private readonly sound: Sound, private readonly start: number, end: number, private readonly speed: number, length?: number) {
    this.length = length ?? Math.round((end - start) / speed)
    this.half = Math.round(sound.rate * 0.02)
    this.search = Math.round(sound.rate * 0.012)
    this.window = new Float32Array(this.half * 2).map((_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / this.half))
    this.tail = this.empty(this.half)
    this.ready = this.empty(0)
  }

  /** The next samples, in order; silence after the end */
  async read(count: number): Promise<Float32Array[]> {
    if (this.speed === 1) {
      const from = this.start + this.done
      this.done += count
      return this.sound.read(from, count)
    }
    const out = this.empty(count)
    let filled = 0
    while (filled < count) {
      if (!this.ready[0].length) this.ready = await this.next()
      const take = Math.min(count - filled, this.ready[0].length)
      for (let c = 0; c < out.length; c++) out[c].set(this.ready[c].subarray(0, take), filled)
      this.ready = this.ready.map((r) => r.subarray(take))
      filled += take
    }
    return out
  }

  private empty(count: number): Float32Array[] {
    return Array.from({ length: this.sound.channels }, () => new Float32Array(count))
  }

  private async next(): Promise<Float32Array[]> {
    const { half, search, window } = this
    // The middle of each piece sits exactly where the clock says, so that sound and picture stay together.
    const place = (): number => Math.round(this.start + (this.piece + 1) * half * this.speed) - half
    if (this.piece === -1) this.add(await this.sound.read(place(), 2 * half), 0, window)
    this.piece++
    const at = place()
    const area = await this.sound.read(at - search, 2 * half + 2 * search)
    const shift = this.follow ? bestShift(this.follow, toMono(area), half, 2 * search) : search
    return this.add(area, shift, window)
  }

  private add(area: Float32Array[], shift: number, window: Float32Array): Float32Array[] {
    const { half } = this
    const out = this.empty(half)
    for (let c = 0; c < area.length; c++) {
      for (let i = 0; i < half; i++) {
        out[c][i] = this.tail[c][i] + area[c][shift + i] * window[i]
        this.tail[c][i] = area[c][shift + half + i] * window[half + i]
      }
    }
    this.follow = toMono(area.map((a) => a.slice(shift + half, shift + 2 * half)))
    return out
  }
}

/** The shift in 0..range at which `area` looks most like `wanted` */
export function bestShift(wanted: Float32Array, area: Float32Array, length: number, range: number): number {
  const score = (shift: number, step: number): number => {
    let same = 0
    let energy = 1e-9
    for (let i = 0; i < length; i += step) {
      const a = area[shift + i]
      same += a * wanted[i]
      energy += a * a
    }
    return same / Math.sqrt(energy)
  }
  // A rough look first, then every sample around the best place. No match (silence) keeps the middle.
  let best = range >> 1
  let top = score(best, 4) + 1e-9
  for (let shift = 0; shift <= range; shift += 4) {
    const s = score(shift, 4)
    if (s > top) {
      top = s
      best = shift
    }
  }
  const rough = best
  top = score(best, 1)
  for (let shift = Math.max(0, rough - 4); shift <= Math.min(range, rough + 4); shift++) {
    const s = score(shift, 1)
    if (s > top) {
      top = s
      best = shift
    }
  }
  return best
}
