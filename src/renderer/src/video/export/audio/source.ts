import { ALL_FORMATS, AudioSampleSink, Input, UrlSource, type AudioSample, type InputAudioTrack } from 'mediabunny'

/** Sound that can be read piece by piece. Positions are whole samples; 0 is the start of the recording. */
export interface Sound {
  readonly rate: number
  readonly channels: number
  /** Reading mostly moves forward. Small steps back come from memory; larger ones start again at the new place. */
  read(from: number, count: number): Promise<Float32Array[]>
  close(): void
}

/** Keeps a short window of what was made, so that readers can overlap without the whole recording in memory. */
export abstract class Windowed implements Sound {
  abstract readonly rate: number
  abstract readonly channels: number
  private pieces: { from: number; data: Float32Array[] }[] = []
  private start = 0
  protected end = 0
  private fresh = true
  /** Seconds kept behind the last read */
  protected keep = 0.5
  /** Seconds that may be skipped by making and dropping them, rather than by starting again */
  protected skip = 2

  /** Start again so that the next piece begins at `from`. */
  protected abstract restart(from: number): Promise<void> | void
  /** Make the next piece; it follows the last one directly. */
  protected abstract next(): Promise<Float32Array[]>
  abstract close(): void

  async read(from: number, count: number): Promise<Float32Array[]> {
    if (this.fresh || from < this.start || from > this.end + this.skip * this.rate) {
      this.pieces = []
      this.start = this.end = from
      this.fresh = false
      await this.restart(from)
    }
    while (this.end < from + count) {
      const data = await this.next()
      const length = data[0].length
      if (length) this.pieces.push({ from: this.end, data })
      this.end += length
    }
    const out = Array.from({ length: this.channels }, () => new Float32Array(count))
    for (const piece of this.pieces) {
      const length = piece.data[0].length
      const a = Math.max(from, piece.from)
      const b = Math.min(from + count, piece.from + length)
      if (a < b) for (let c = 0; c < this.channels; c++) out[c].set(piece.data[c].subarray(a - piece.from, b - piece.from), a - from)
    }
    const oldest = from - this.keep * this.rate
    while (this.pieces.length && this.pieces[0].from + this.pieces[0].data[0].length < oldest) {
      const gone = this.pieces.shift()!
      this.start = gone.from + gone.data[0].length
    }
    return out
  }
}

/** Opens a file of the project. Gives up after a few tries instead of waiting for ever. */
export function openMedia(url: string): Input {
  return new Input({
    formats: ALL_FORMATS,
    source: new UrlSource(url, { maxCacheSize: 32 << 20, getRetryDelay: (tries) => (tries < 3 ? 0.2 * (tries + 1) : null) })
  })
}

/** A sound file at its own rate, on the clock of the recording. Gaps in the file become silence. */
class FileSound extends Windowed {
  private iterator?: AsyncGenerator<AudioSample, void, unknown>
  private held?: AudioSample
  private done = false

  constructor(
    private readonly input: Input,
    private readonly track: InputAudioTrack,
    readonly rate: number,
    readonly channels: number,
    private readonly offset: number
  ) {
    super()
  }

  protected async restart(from: number): Promise<void> {
    this.held?.close()
    this.held = undefined
    await this.iterator?.return()
    this.done = false
    this.iterator = new AudioSampleSink(this.track).samples(Math.max(0, from / this.rate - this.offset))
  }

  protected async next(): Promise<Float32Array[]> {
    while (!this.done) {
      if (!this.held) {
        const step = await this.iterator!.next()
        if (step.done) {
          this.done = true
          break
        }
        this.held = step.value
      }
      const sample = this.held
      const at = Math.round((sample.timestamp + this.offset) * this.rate)
      const gap = at - this.end
      // Rounded times in the file wobble by a few milliseconds. That is no gap.
      if (gap > this.rate * 0.02) return this.silence(Math.min(gap, this.rate))
      this.held = undefined
      const skip = gap < -this.rate * 0.02 ? Math.min(-gap, sample.numberOfFrames) : 0
      const count = sample.numberOfFrames - skip
      if (count <= 0) {
        sample.close()
        continue
      }
      const out = this.copy(sample, skip, count)
      sample.close()
      return out
    }
    return this.silence(this.rate)
  }

  private copy(sample: AudioSample, frameOffset: number, frameCount: number): Float32Array[] {
    const planes = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
      const plane = new Float32Array(frameCount)
      sample.copyTo(plane, { planeIndex, format: 'f32-planar', frameOffset, frameCount })
      return plane
    })
    if (this.channels === 1) return [toMono(planes)]
    // Surround: the first two are left and right; the middle one carries most voices.
    if (planes.length > 2) for (let i = 0; i < frameCount; i++) for (const c of [0, 1]) planes[c][i] = 0.7 * planes[c][i] + 0.5 * planes[2][i]
    return [planes[0], planes[1] ?? planes[0]]
  }

  private silence(count: number): Float32Array[] {
    return Array.from({ length: this.channels }, () => new Float32Array(count))
  }

  close(): void {
    this.held?.close()
    this.held = undefined
    void this.iterator?.return()
    this.input.dispose()
  }
}

export function toMono(planes: Float32Array[]): Float32Array {
  if (planes.length === 1) return planes[0]
  const out = new Float32Array(planes[0].length)
  for (const plane of planes) for (let i = 0; i < out.length; i++) out[i] += plane[i] / planes.length
  return out
}

/** Changes the sample rate with a windowed sinc filter. */
export class Resampled extends Windowed {
  readonly channels: number
  private readonly half: number
  private readonly table: Float32Array
  private static readonly phases = 256

  constructor(private readonly from: Sound, readonly rate: number) {
    super()
    this.channels = from.channels
    const cut = Math.min(1, rate / from.rate) * 0.95
    this.half = Math.ceil(12 / cut)
    const width = this.half * 2
    const phases = Resampled.phases
    this.table = new Float32Array((phases + 1) * width)
    for (let p = 0; p <= phases; p++) {
      let sum = 0
      for (let k = 0; k < width; k++) {
        const x = k - this.half + 1 - p / phases
        const window = Math.abs(x) >= this.half ? 0 : 0.42 + 0.5 * Math.cos((Math.PI * x) / this.half) + 0.08 * Math.cos((2 * Math.PI * x) / this.half)
        const v = (x === 0 ? cut : Math.sin(Math.PI * cut * x) / (Math.PI * x)) * window
        this.table[p * width + k] = v
        sum += v
      }
      for (let k = 0; k < width; k++) this.table[p * width + k] /= sum
    }
  }

  protected restart(): void {}

  protected async next(): Promise<Float32Array[]> {
    const count = Math.round(this.rate / 10)
    const step = this.from.rate / this.rate
    const width = this.half * 2
    const first = Math.floor(this.end * step) - this.half + 1
    const last = Math.floor((this.end + count - 1) * step) + this.half
    const input = await this.from.read(first, last - first + 1)
    return input.map((data) => {
      const out = new Float32Array(count)
      for (let i = 0; i < count; i++) {
        const at = (this.end + i) * step
        const whole = Math.floor(at)
        const row = Math.round((at - whole) * Resampled.phases) * width
        const base = whole - this.half + 1 - first
        let sum = 0
        for (let k = 0; k < width; k++) sum += data[base + k] * this.table[row + k]
        out[i] = sum
      }
      return out
    })
  }

  close(): void {
    this.from.close()
  }
}

/** null when the file has no sound in it */
export async function openSound(url: string, offset: number, rate: number, channels?: 1 | 2): Promise<{ sound: Sound; duration: number } | null> {
  const input = openMedia(url)
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track) {
      input.dispose()
      return null
    }
    if (!(await track.canDecode())) throw new Error(`This computer cannot play sound of the type ${await track.getCodec()}`)
    const own = await track.getSampleRate()
    const file = new FileSound(input, track, own, channels ?? ((await track.getNumberOfChannels()) > 1 ? 2 : 1), offset)
    const duration = await track.computeDuration()
    return { sound: own === rate ? file : new Resampled(file, rate), duration }
  } catch (error) {
    input.dispose()
    throw new Error(`The sound file “${decodeURIComponent(url.split('/').pop() ?? '')}” could not be read. ${error instanceof Error ? error.message : ''}`.trim(), { cause: error })
  }
}

/** Sound that is already in memory */
export class MemorySound implements Sound {
  constructor(private readonly data: Float32Array[], readonly rate: number) {}
  get channels(): number {
    return this.data.length
  }
  read(from: number, count: number): Promise<Float32Array[]> {
    return Promise.resolve(
      this.data.map((d) => {
        const out = new Float32Array(count)
        const a = Math.max(0, from)
        const b = Math.min(d.length, from + count)
        if (a < b) out.set(d.subarray(a, b), a - from)
        return out
      })
    )
  }
  close(): void {}
}
