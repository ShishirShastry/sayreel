import { Biquad, loudness, RealFft } from './dsp'
import { MemorySound, Windowed, type Sound } from './source'

/** What was learned about a microphone recording before cleaning it */
export interface MicProfile {
  /** Power of the steady noise in each frequency band */
  noise: Float32Array
  /** Gain before and after the compressor */
  before: number
  after: number
}

const frameSize = (rate: number): number => 2 ** Math.round(Math.log2(rate * 0.021))
const highPassHz = 80

/**
 * Lowers steady noise (fans, hum, hiss), removes rumble and evens out how loud the voice is.
 * Noise: a Wiener filter whose noise estimate follows the pauses between words (after Gerkmann and Hendriks, 2012,
 * and Ephraim and Malah, 1984).
 */
export class CleanSound extends Windowed {
  readonly channels = 1
  readonly rate: number
  private readonly size: number
  private readonly hop: number
  private readonly window: Float32Array
  private readonly fft: RealFft
  private readonly work: Float32Array
  private readonly re: Float32Array
  private readonly im: Float32Array
  private noise: Float32Array
  private presence: Float32Array
  private previous: Float32Array
  private tail: Float32Array
  private highPass: Biquad[] = []
  private envelope = 0
  private gain = 1
  private warmUp = 0

  constructor(private readonly from: Sound, private readonly profile: MicProfile) {
    super()
    this.rate = from.rate
    this.size = frameSize(this.rate)
    this.hop = this.size / 2
    this.fft = new RealFft(this.size)
    this.work = new Float32Array(this.size)
    this.window = new Float32Array(this.size).map((_, i) => Math.sin((Math.PI * (i + 0.5)) / this.size))
    const bands = this.hop + 1
    this.re = new Float32Array(bands)
    this.im = new Float32Array(bands)
    this.noise = new Float32Array(bands)
    this.presence = new Float32Array(bands)
    this.previous = new Float32Array(bands)
    this.tail = new Float32Array(this.hop)
  }

  protected restart(): void {
    this.noise = this.profile.noise.slice()
    this.presence.fill(0.5)
    this.previous.fill(0)
    this.tail.fill(0)
    this.highPass = [Biquad.highPass(this.rate, highPassHz, 0.54), Biquad.highPass(this.rate, highPassHz, 1.31)]
    this.envelope = 0
    this.gain = 1
    // Half a second ahead of the start lets the filters settle.
    this.warmUp = Math.ceil((0.5 * this.rate) / this.hop)
  }

  protected async next(): Promise<Float32Array[]> {
    const hops = 16
    if (this.warmUp) {
      const input = await this.from.read(this.end - (this.warmUp + 1) * this.hop, (this.warmUp + 2) * this.hop)
      // The last half frame is worked out again below with its right neighbour.
      for (let h = 0; h <= this.warmUp; h++) this.frame(input[0], h * this.hop, new Float32Array(this.hop))
      this.warmUp = 0
    }
    const [input] = await this.from.read(this.end, (hops + 1) * this.hop)
    const out = new Float32Array(hops * this.hop)
    for (let h = 0; h < hops; h++) this.frame(input, h * this.hop, out.subarray(h * this.hop, (h + 1) * this.hop))
    return [out]
  }

  /** Works on input[at, at + size) and finishes the first half of it. */
  private frame(input: Float32Array, at: number, out: Float32Array): void {
    const { size, hop, re, im, window, noise, presence, previous, tail, work } = this
    for (let i = 0; i < size; i++) work[i] = input[at + i] * window[i]
    this.fft.forward(work, re, im)
    const likely = 31.6 // speech that is there is assumed to be 15 dB over the noise
    for (let k = 0; k <= hop; k++) {
      const power = re[k] * re[k] + im[k] * im[k]
      const n = Math.max(noise[k], 1e-12)
      // Follow the noise only where speech is unlikely.
      let p = 1 / (1 + (1 + likely) * Math.exp((-Math.min(power / n, 80) * likely) / (1 + likely)))
      presence[k] = 0.9 * presence[k] + 0.1 * p
      if (presence[k] > 0.99) p = Math.min(p, 0.99)
      const estimate = 0.85 * n + 0.15 * (p * n + (1 - p) * power)
      noise[k] = estimate
      const after = Math.min(power / Math.max(estimate, 1e-12), 1e4)
      const before = Math.max(0.96 * (previous[k] / Math.max(estimate, 1e-12)) + 0.04 * Math.max(after - 1, 0), 0.003)
      const instant = Math.max(after - 1, 0) / (Math.max(after - 1, 0) + 1)
      // Clear speech opens at once, so that the first sound of a word is not swallowed.
      let gain = before / (1 + before)
      if (after > 12) gain = Math.max(gain, instant)
      previous[k] = gain * gain * power
      gain = 0.1 + 0.9 * gain // never fully silent: the room stays natural
      re[k] *= gain
      im[k] *= gain
    }
    this.fft.inverse(re, im, work)
    for (let i = 0; i < hop; i++) {
      out[i] = tail[i] + work[i] * window[i]
      tail[i] = work[hop + i] * window[hop + i]
    }
    for (const filter of this.highPass) filter.run(out)
    this.compress(out)
  }

  private compress(data: Float32Array): void {
    const { before, after } = this.profile
    const attack = Math.exp(-1 / (0.006 * this.rate))
    const release = Math.exp(-1 / (0.18 * this.rate))
    const step = 16 // the gain is worked out for every 16th sample and slides in between
    for (let at = 0; at < data.length; at += step) {
      for (let i = at; i < at + step; i++) {
        const x = data[i] * before
        const power = x * x
        this.envelope = power + (power > this.envelope ? attack : release) * (this.envelope - power)
      }
      const over = 10 * Math.log10(this.envelope + 1e-12) + 22 // dB over the threshold
      // 2.5:1 with a soft start of 10 dB
      const less = over <= -5 ? 0 : over >= 5 ? over * 0.6 : (0.6 * (over + 5) ** 2) / 20
      const gain = 10 ** (-less / 20)
      const slope = (gain - this.gain) / step
      for (let i = at; i < at + step; i++) data[i] *= (this.gain += slope) * before * after
      this.gain = gain
    }
  }

  close(): void {
    this.from.close()
  }
}

/** Listens to the recording, or to pieces spread over a long one, and returns how to clean it. */
export async function studyMic(mic: Sound, duration: number, target = -16): Promise<MicProfile | null> {
  const { rate } = mic
  const total = Math.floor(duration * rate)
  const piece = Math.min(total, Math.round(15 * rate))
  const pieces = Math.min(8, Math.ceil(total / Math.max(1, piece)))
  if (piece < rate * 0.05) return null
  const starts = Array.from({ length: pieces }, (_, i) => (pieces === 1 ? 0 : Math.round(((total - piece) * i) / (pieces - 1))))

  const size = frameSize(rate)
  const bands = size / 2 + 1
  const fft = new RealFft(size)
  const work = new Float32Array(size)
  const buckets = 64 // 2 dB each, from -80 dB
  const counts = new Uint32Array(bands * buckets)
  const re = new Float32Array(bands)
  const im = new Float32Array(bands)
  const parts: Float32Array[] = []
  let frames = 0
  for (const start of starts) {
    const [data] = await mic.read(start, piece)
    parts.push(data)
    for (let at = 0; at + size <= data.length; at += size) {
      let energy = 0
      for (let i = 0; i < size; i++) {
        work[i] = data[at + i] * Math.sin((Math.PI * (i + 0.5)) / size)
        energy += work[i] * work[i]
      }
      if (energy / size < 1e-11) continue // digital silence says nothing about the room
      frames++
      fft.forward(work, re, im)
      for (let k = 0; k < bands; k++) {
        const db = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-12)
        counts[k * buckets + Math.max(0, Math.min(buckets - 1, Math.floor((db + 80) / 2)))]++
      }
    }
  }
  if (!frames) return null
  const noise = new Float32Array(bands)
  for (let k = 0; k < bands; k++) {
    let seen = 0
    let b = 0
    while (b < buckets - 1 && (seen += counts[k * buckets + b]) < frames * 0.12) b++
    // The 12th percentile of noise lies about 9 dB under its mean (exponential distribution).
    noise[k] = 10 ** ((b * 2 - 79 + 9) / 10)
  }
  const measure = async (profile: MicProfile): Promise<number> => {
    const cleaned: Float32Array[] = []
    for (const part of parts) cleaned.push((await new CleanSound(new MemorySound([part], rate), profile).read(0, part.length))[0])
    return loudness(cleaned.map((c) => [c]), rate) + 3.01 // the voice comes out of both speakers
  }
  // First to a known level, so that the compressor works the same for quiet and loud microphones.
  const plain = await measure({ noise, before: 1e-3, after: 1e3 })
  if (plain < -65) return { noise, before: 1, after: 1 }
  const before = 10 ** (Math.max(-30, Math.min(36, -20 - plain)) / 20)
  const pressed = await measure({ noise, before, after: 1 })
  return { noise, before, after: 10 ** (Math.max(-12, Math.min(20, target - pressed)) / 20) }
}
