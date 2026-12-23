import { describe, expect, it } from 'vitest'
import { CleanSound, studyMic } from '@/video/export/audio/clean'
import { Limiter, loudness } from '@/video/export/audio/dsp'
import { clickSound, joined } from '@/video/export/audio/mixer'
import { MemorySound, Resampled } from '@/video/export/audio/source'
import { Stretch } from '@/video/export/audio/stretch'

const rate = 48_000
const make = (seconds: number, f: (t: number) => number, r = rate): Float32Array => new Float32Array(Math.round(seconds * r)).map((_, i) => f(i / r))
const tone = (hz: number, size = 0.3) => (t: number) => size * Math.sin(2 * Math.PI * hz * t)
const rms = (d: Float32Array): number => Math.sqrt(d.reduce((s, v) => s + v * v, 0) / d.length)
const strength = (d: Float32Array, hz: number, r = rate): number => {
  let a = 0
  let b = 0
  d.forEach((v, i) => {
    a += v * Math.cos((2 * Math.PI * hz * i) / r)
    b += v * Math.sin((2 * Math.PI * hz * i) / r)
  })
  return (2 * Math.hypot(a, b)) / d.length
}
/** Something like a voice: a buzz of 130 Hz in short syllables */
const voice = (t: number): number => {
  const syllable = Math.max(0, Math.sin(2 * Math.PI * 2.5 * t)) * (t % 3 < 2 ? 1 : 0)
  let v = 0
  for (let h = 1; h < 20; h++) v += Math.sin(2 * Math.PI * 130 * h * t) / h
  return v * syllable * 0.1
}
let seed = 1
const hiss = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1

describe('Speed without a change of pitch', () => {
  it.each([0.5, 1.25, 2, 4])('at %s times', async (speed) => {
    const sound = new MemorySound([make(8, tone(200))], rate)
    const stretch = new Stretch(sound, rate, 7 * rate, speed)
    expect(stretch.length).toBe(Math.round((6 * rate) / speed))
    const [out] = await stretch.read(stretch.length)
    expect(strength(out, 200)).toBeGreaterThan(0.27)
    expect(rms(out)).toBeCloseTo(0.3 / Math.SQRT2, 1)
  })

  it('keeps events at their time', async () => {
    const at = 3.2
    const sound = new MemorySound([make(6, (t) => (t >= at && t < at + 0.2 ? tone(500)(t) : 0))], rate)
    const [out] = await new Stretch(sound, rate, 5 * rate, 2).read(2 * rate)
    const first = out.findIndex((v) => Math.abs(v) > 0.05) / rate
    expect(Math.abs(first - (at - 1) / 2)).toBeLessThan(0.025)
  })
})

describe('Cleaning a microphone', () => {
  it('lowers hiss between words, keeps the voice and ends near -16 LUFS', async () => {
    const quiet = make(12, (t) => 0.25 * voice(t) + 0.003 * hiss())
    const mic = new MemorySound([quiet], rate)
    const profile = (await studyMic(mic, 12))!
    const [out] = await new CleanSound(mic, profile).read(0, quiet.length)
    expect(Math.abs(loudness([[out, out]], rate) + 16)).toBeLessThan(1)
    // Voice against pause, before and after
    const part = (d: Float32Array, a: number, b: number): number => rms(d.subarray(a * rate, b * rate))
    const ratio = (d: Float32Array): number => 20 * Math.log10(part(d, 6, 8) / part(d, 8.4, 8.9))
    expect(ratio(out) - ratio(quiet)).toBeGreaterThan(6)
    // In time: the same shape at the same place
    const start = (d: Float32Array): number => {
      const area = d.subarray(8.9 * rate, 9.3 * rate)
      const top = area.reduce((m, v) => Math.max(m, v), 0)
      return area.findIndex((v) => v > 0.3 * top)
    }
    expect(Math.abs(start(out) - start(quiet))).toBeLessThan(0.02 * rate)
  })

  it('gives the same sound whether it is read at once or after a jump', async () => {
    const mic = new MemorySound([make(10, (t) => voice(t) + 0.003 * hiss())], rate)
    const profile = (await studyMic(mic, 10))!
    const [whole] = await new CleanSound(mic, profile).read(0, 8 * rate)
    const [jump] = await new CleanSound(mic, profile).read(6 * rate, rate)
    const error = jump.map((v, i) => v - whole[6 * rate + i])
    expect(rms(error)).toBeLessThan(rms(jump) * 0.15)
  })

  it('leaves silence alone', async () => {
    expect(await studyMic(new MemorySound([new Float32Array(rate * 3)], rate), 3)).toBeNull()
  })
})

describe('Building blocks', () => {
  it('measures loudness as the standard says', () => {
    // EBU Tech 3341: a 1 kHz tone at -23 dBFS on both sides is -23 LUFS.
    const d = make(5, tone(1000, 10 ** (-23 / 20)))
    expect(loudness([[d, d]], rate)).toBeCloseTo(-23, 1)
    const low = make(5, tone(1000, 10 ** (-23 / 20)), 44_100)
    expect(loudness([[low, low]], 44_100)).toBeCloseTo(-23, 1)
  })

  it('changes the sample rate without extra tones', async () => {
    const source = new MemorySound([make(3, (t) => tone(1000)(t) + tone(15_000)(t))], rate)
    const [out] = await new Resampled(source, 16_000).read(16_000, 16_000)
    expect(strength(out, 1000, 16_000)).toBeCloseTo(0.3, 2)
    expect(strength(out, 1000 /* 15 kHz would fold to here */, 16_000)).toBeLessThan(0.31)
    const [up] = await new Resampled(new MemorySound([make(3, tone(1000), 44_100)], 44_100), rate).read(rate, rate)
    const want = make(3, tone(1000)).subarray(rate, 2 * rate)
    expect(rms(up.map((v, i) => v - want[i]))).toBeLessThan(0.002)
  })

  it('holds peaks under the ceiling without breaking the wave', () => {
    const limiter = new Limiter(rate, 1)
    const d = make(1, (t) => tone(300, t > 0.5 ? 1.8 : 0.5)(t))
    const quiet = d.slice()
    limiter.run([d])
    expect(d.reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeLessThanOrEqual(0.8901)
    for (let i = 0; i < 0.4 * rate; i += 97) expect(d[i + limiter.delay]).toBeCloseTo(quiet[i], 5)
    let steps = 0
    for (let i = 1; i < d.length; i++) steps = Math.max(steps, Math.abs(d[i] - d[i - 1]))
    expect(steps).toBeLessThan(0.08)
  })

  it('joins clips that simply go on', () => {
    const clip = (start: number, end: number, speed = 1) => ({ id: `${start}`, start, end, speed })
    expect(joined([clip(0, 1), clip(1, 2), clip(3, 4), clip(4, 5, 2)])).toHaveLength(3)
  })

  it('makes a click that starts and ends in silence', () => {
    const c = clickSound(rate)
    expect(Math.abs(c[0])).toBeLessThan(0.02)
    expect(Math.abs(c[c.length - 1])).toBeLessThan(0.01)
    expect(Math.max(...c)).toBeGreaterThan(0.1)
  })
})
