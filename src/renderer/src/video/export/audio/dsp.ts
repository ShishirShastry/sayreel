/** Complex FFT for sizes that are powers of two */
export class Fft {
  private readonly cos: Float32Array
  private readonly sin: Float32Array
  private readonly order: Uint32Array

  constructor(readonly size: number) {
    this.cos = new Float32Array(size / 2)
    this.sin = new Float32Array(size / 2)
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size)
      this.sin[i] = Math.sin((2 * Math.PI * i) / size)
    }
    const bits = Math.log2(size)
    this.order = new Uint32Array(size)
    for (let i = 0; i < size; i++) for (let b = 0; b < bits; b++) if (i & (1 << b)) this.order[i] |= 1 << (bits - 1 - b)
  }

  run(re: Float32Array, im: Float32Array, inverse = false): void {
    const { size, order, cos, sin } = this
    for (let i = 0; i < size; i++) {
      const j = order[i]
      if (j > i) {
        const r = re[i]
        re[i] = re[j]
        re[j] = r
        const m = im[i]
        im[i] = im[j]
        im[j] = m
      }
    }
    const sign = inverse ? 1 : -1
    for (let half = 1; half < size; half *= 2) {
      const step = size / (2 * half)
      for (let block = 0; block < size; block += 2 * half) {
        for (let k = 0; k < half; k++) {
          const c = cos[k * step]
          const s = sign * sin[k * step]
          const a = block + k
          const b = a + half
          const r = re[b] * c - im[b] * s
          const m = re[b] * s + im[b] * c
          re[b] = re[a] - r
          im[b] = im[a] - m
          re[a] += r
          im[a] += m
        }
      }
    }
    if (inverse)
      for (let i = 0; i < size; i++) {
        re[i] /= size
        im[i] /= size
      }
  }
}

/** FFT of real numbers, half the work of the complex one. Bands run from 0 to size / 2. */
export class RealFft {
  private readonly half: Fft
  private readonly cos: Float32Array
  private readonly sin: Float32Array
  private readonly a: Float32Array
  private readonly b: Float32Array

  constructor(readonly size: number) {
    const n = size / 2
    this.half = new Fft(n)
    this.a = new Float32Array(n)
    this.b = new Float32Array(n)
    this.cos = new Float32Array(n + 1).map((_, k) => Math.cos((2 * Math.PI * k) / size))
    this.sin = new Float32Array(n + 1).map((_, k) => Math.sin((2 * Math.PI * k) / size))
  }

  forward(data: Float32Array, re: Float32Array, im: Float32Array): void {
    const { a, b, cos, sin } = this
    const n = this.size / 2
    for (let i = 0; i < n; i++) {
      a[i] = data[2 * i]
      b[i] = data[2 * i + 1]
    }
    this.half.run(a, b)
    for (let k = 0; k <= n; k++) {
      const i = k === n ? 0 : k
      const j = k === 0 ? 0 : n - k
      const er = (a[i] + a[j]) / 2
      const ei = (b[i] - b[j]) / 2
      const or = (b[i] + b[j]) / 2
      const oi = (a[j] - a[i]) / 2
      re[k] = er + or * cos[k] + oi * sin[k]
      im[k] = ei + oi * cos[k] - or * sin[k]
    }
  }

  inverse(re: Float32Array, im: Float32Array, data: Float32Array): void {
    const { a, b, cos, sin } = this
    const n = this.size / 2
    for (let k = 0; k < n; k++) {
      const j = n - k
      const er = (re[k] + re[j]) / 2
      const ei = (im[k] - im[j]) / 2
      const dr = (re[k] - re[j]) / 2
      const di = (im[k] + im[j]) / 2
      const or = dr * cos[k] - di * sin[k]
      const oi = di * cos[k] + dr * sin[k]
      a[k] = er - oi
      b[k] = ei + or
    }
    this.half.run(a, b, true)
    for (let i = 0; i < n; i++) {
      data[2 * i] = a[i]
      data[2 * i + 1] = b[i]
    }
  }
}

export class Biquad {
  private x1 = 0
  private x2 = 0
  private y1 = 0
  private y2 = 0
  constructor(private readonly b0: number, private readonly b1: number, private readonly b2: number, private readonly a1: number, private readonly a2: number) {}

  static highPass(rate: number, hz: number, q: number): Biquad {
    const w = (2 * Math.PI * hz) / rate
    const alpha = Math.sin(w) / (2 * q)
    const c = Math.cos(w)
    const a0 = 1 + alpha
    return new Biquad((1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, (-2 * c) / a0, (1 - alpha) / a0)
  }

  /** The two filters of ITU-R BS.1770, worked out for any sample rate */
  static kWeighting(rate: number): Biquad[] {
    const k = Math.tan((Math.PI * 1681.974450955533) / rate)
    const q = 0.7071752369554196
    const vh = 10 ** (3.999843853973347 / 20)
    const vb = vh ** 0.4996667741545416
    const a0 = 1 + k / q + k * k
    const shelf = new Biquad((vh + (vb * k) / q + k * k) / a0, (2 * (k * k - vh)) / a0, (vh - (vb * k) / q + k * k) / a0, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0)
    const k2 = Math.tan((Math.PI * 38.13547087602444) / rate)
    const q2 = 0.5003270373238773
    const d = 1 + k2 / q2 + k2 * k2
    return [shelf, new Biquad(1, -2, 1, (2 * (k2 * k2 - 1)) / d, (1 - k2 / q2 + k2 * k2) / d)]
  }

  run(data: Float32Array): void {
    let { x1, x2, y1, y2 } = this
    const { b0, b1, b2, a1, a2 } = this
    for (let i = 0; i < data.length; i++) {
      const x = data[i]
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
      x2 = x1
      x1 = x
      y2 = y1
      y1 = y
      data[i] = y
    }
    // Tiny leftovers slow the processor down.
    this.x1 = x1
    this.x2 = x2
    this.y1 = Math.abs(y1) < 1e-20 ? 0 : y1
    this.y2 = Math.abs(y2) < 1e-20 ? 0 : y2
  }
}

/** Integrated loudness in LUFS (ITU-R BS.1770-4, with both gates) of several pieces heard as one */
export function loudness(pieces: Float32Array[][], rate: number): number {
  const block = Math.round(rate * 0.4)
  const step = Math.round(rate * 0.1)
  const powers: number[] = []
  for (const piece of pieces) {
    const steps = Math.floor(piece[0].length / step)
    const energy = new Float64Array(steps)
    for (const channel of piece) {
      const data = channel.slice()
      for (const filter of Biquad.kWeighting(rate)) filter.run(data)
      for (let s = 0; s < steps; s++) for (let i = s * step; i < (s + 1) * step; i++) energy[s] += data[i] * data[i]
    }
    for (let s = 0; s + 4 <= steps; s++) powers.push((energy[s] + energy[s + 1] + energy[s + 2] + energy[s + 3]) / block)
  }
  const level = (p: number): number => -0.691 + 10 * Math.log10(p + 1e-20)
  const mean = (list: number[]): number => list.reduce((a, b) => a + b, 0) / list.length
  const loud = powers.filter((p) => level(p) > -70)
  if (!loud.length) return -Infinity
  const gate = level(mean(loud)) - 10
  return level(mean(loud.filter((p) => level(p) > gate)))
}

/** Keeps peaks under the ceiling. The gain moves before the peak arrives, so nothing is clipped. */
export class Limiter {
  readonly delay: number
  private readonly lines: Float32Array[]
  /** Smallest gain asked for by the samples now inside the delay line (a monotonic queue) */
  private readonly queue: { at: number; gain: number }[] = []
  private readonly recent: Float64Array
  private sum: number
  private held = 1
  private at = 0

  constructor(rate: number, channels: number, private readonly ceiling = 0.89) {
    this.delay = Math.round(rate * 0.005)
    this.lines = Array.from({ length: channels }, () => new Float32Array(this.delay))
    this.recent = new Float64Array(this.delay).fill(1)
    this.sum = this.delay
    this.release = 1 - Math.exp(-1 / (0.12 * rate))
  }
  private readonly release: number

  /** Works in place; the result is `delay` samples late. */
  run(data: Float32Array[]): void {
    const { delay, queue, recent, ceiling } = this
    for (let i = 0; i < data[0].length; i++) {
      let peak = 0
      for (const channel of data) peak = Math.max(peak, Math.abs(channel[i]))
      const wanted = peak > ceiling ? ceiling / peak : 1
      if (wanted === 1 && this.held === 1 && !queue.length) {
        // Nothing to hold back, which is nearly always
        const slot = this.at % delay
        this.sum += 1 - recent[slot]
        recent[slot] = 1
        this.pass(data, i, slot, Math.min(1, this.sum / delay))
        continue
      }
      while (queue.length && queue[queue.length - 1].gain >= wanted) queue.pop()
      queue.push({ at: this.at, gain: wanted })
      if (queue[0].at < this.at - delay) queue.shift()
      const lowest = queue[0].gain
      this.held = lowest < this.held ? lowest : this.held + (lowest - this.held) * this.release
      if (this.held > 0.99999) this.held = 1
      if (queue.length === 1 && lowest === 1 && this.held === 1) queue.pop()
      const slot = this.at % delay
      this.sum += this.held - recent[slot]
      recent[slot] = this.held
      this.pass(data, i, slot, Math.min(1, this.sum / delay))
    }
  }

  private pass(data: Float32Array[], i: number, slot: number, gain: number): void {
    const { lines, ceiling } = this
    for (let c = 0; c < data.length; c++) {
      const old = lines[c][slot]
      lines[c][slot] = data[c][i]
      data[c][i] = Math.max(-ceiling, Math.min(ceiling, old * gain))
    }
    this.at++
  }
}
