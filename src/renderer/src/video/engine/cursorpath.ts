import type { ClickEvent, CursorSample, CursorTrack } from '@shared/types'

export interface CursorPath {
  /** 0..1 of the recording, one value per step */
  x: Float32Array
  y: Float32Array
  /** 0..1 */
  alpha: Float32Array
  /** Button presses in order, with the time of release */
  presses: { t: number; up: number; x: number; y: number }[]
  empty: boolean
}

const smoother = (x: number): number => x * x * x * (x * (x * 6 - 15) + 10)

/** Three passes of a moving average: very close to a Gaussian, and never late because it looks both ways. */
function blur(a: Float32Array<ArrayBuffer>, radius: number): void {
  if (radius < 1) return
  const n = a.length
  let src: Float32Array<ArrayBuffer> = a
  let dst = new Float32Array(n)
  const at = (arr: Float32Array, i: number): number => arr[i < 0 ? 0 : i >= n ? n - 1 : i]
  for (let pass = 0; pass < 3; pass++) {
    let sum = 0
    for (let i = -radius; i <= radius; i++) sum += at(src, i)
    for (let i = 0; i < n; i++) {
      dst[i] = sum / (2 * radius + 1)
      sum += at(src, i + radius + 1) - at(src, i - radius)
    }
    const swap = src
    src = dst
    dst = swap
  }
  if (src !== a) a.set(src)
}

function resample(samples: CursorSample[], n: number, rate: number, x: Float32Array, y: Float32Array): void {
  let j = 0
  for (let i = 0; i < n; i++) {
    const t = i / rate
    while (j + 1 < samples.length && samples[j + 1].t <= t) j++
    const a = samples[j]
    const b = samples[j + 1]
    let f = 0
    if (b && t > a.t) {
      // A pause in the samples means the mouse stood still, not that it drifted
      const from = Math.max(a.t, b.t - 0.06)
      f = t <= from ? 0 : (t - from) / (b.t - from)
    }
    x[i] = b ? a.x + (b.x - a.x) * f : a.x
    y[i] = b ? a.y + (b.y - a.y) * f : a.y
  }
}

export function pressesOf(clicks: ClickEvent[]): CursorPath['presses'] {
  const sorted = [...clicks].sort((a, b) => a.t - b.t)
  return sorted
    .map((c, i) => {
      if (c.type !== 'down') return null
      const up = sorted.slice(i + 1, i + 12).find((o) => o.type === 'up' && o.button === c.button)
      return { t: c.t, up: Math.max(up ? up.t : c.t + 0.1, c.t + 0.09), x: c.x, y: c.y }
    })
    .filter((p) => p !== null)
}

export function cursorPath(track: CursorTrack, smoothing: number, hideWhenIdle: boolean, n: number, rate: number): CursorPath {
  const x = new Float32Array(n)
  const y = new Float32Array(n)
  const alpha = new Float32Array(n).fill(1)
  const presses = pressesOf(track.clicks)
  // Clicks are exact positions too, also when the movement was not recorded
  const samples: CursorSample[] = [...track.samples, ...track.clicks].sort((a, b) => a.t - b.t)
  if (!samples.length) return { x, y, alpha: alpha.fill(0), presses, empty: true }
  resample(samples, n, rate, x, y)

  if (hideWhenIdle) fadeWhenIdle(x, y, alpha, presses, rate)

  const radius = Math.round(Math.min(1, Math.max(0, smoothing)) * 0.11 * rate)
  if (radius >= 1) {
    blur(x, radius)
    blur(y, radius)
    // Bend the smooth path back so that it goes exactly through each press and release
    const anchors = track.clicks.filter((c) => c.t >= 0 && c.t * rate <= n - 1).sort((a, b) => a.t - b.t)
    const reach = 0.45
    const fixes = anchors.map((c) => {
      const i = c.t * rate
      const k = Math.min(n - 2, Math.floor(i))
      const f = i - k
      return { t: c.t, dx: c.x - (x[k] + (x[k + 1] - x[k]) * f), dy: c.y - (y[k] + (y[k + 1] - y[k]) * f) }
    })
    fixes.forEach((c, a) => {
      const before = Math.min(reach, a > 0 ? c.t - fixes[a - 1].t : reach)
      const after = Math.min(reach, a + 1 < fixes.length ? fixes[a + 1].t - c.t : reach)
      const last = Math.min(n - 1, Math.floor((c.t + after) * rate))
      for (let i = Math.max(0, Math.ceil((c.t - before) * rate)); i <= last; i++) {
        const d = i / rate - c.t
        const w = smoother(Math.max(0, 1 - Math.abs(d) / Math.max(1e-6, d < 0 ? before : after)))
        x[i] += c.dx * w
        y[i] += c.dy * w
      }
    })
  }
  return { x, y, alpha, presses, empty: false }
}

const IDLE = 1.8
const FADE_OUT = 0.4
const FADE_IN = 0.2

function fadeWhenIdle(x: Float32Array, y: Float32Array, alpha: Float32Array, presses: CursorPath['presses'], rate: number): void {
  const n = x.length
  const active = new Uint8Array(n)
  let ax = x[0]
  let ay = y[0]
  active[0] = 1
  for (let i = 1; i < n; i++) {
    if (Math.abs(x[i] - ax) + Math.abs(y[i] - ay) > 0.002) {
      active[i] = 1
      ax = x[i]
      ay = y[i]
    }
  }
  for (const p of presses) {
    for (let i = Math.max(0, Math.floor(p.t * rate)); i <= Math.min(n - 1, p.up * rate); i++) active[i] = 1
  }
  let since = 0
  for (let i = 0; i < n; i++) {
    since = active[i] ? 0 : since + 1 / rate
    alpha[i] = 1 - Math.min(1, Math.max(0, (since - IDLE) / FADE_OUT))
  }
  // Back just before it moves again
  let until = Infinity
  for (let i = n - 1; i >= 0; i--) {
    until = active[i] ? 0 : until + 1 / rate
    alpha[i] = Math.max(alpha[i], 1 - Math.min(1, until / FADE_IN))
  }
}
