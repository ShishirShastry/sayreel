import { describe, expect, it } from 'vitest'
import { toVideo } from '@/video/export/colours'
import { avcLevel, candidates, fitSize, hevcLevel } from '@/video/export/encoders'
import { GifEncoder, lzw, makePalette } from '@/video/export/gif'
import { exportShape } from '@/video/export/size'
import type { VideoProject } from '@shared/types'

/** A plain GIF reader, written separately from the encoder: returns the pictures as RGB and the times in 1/100 s. */
function readGif(file: Uint8Array): { width: number; height: number; frames: { rgb: Uint8Array; delay: number }[] } {
  const word = (at: number): number => file[at] | (file[at + 1] << 8)
  const width = word(6)
  const height = word(8)
  const global = file.subarray(13, 13 + 768)
  const screen = new Uint8Array(width * height * 3)
  const frames: { rgb: Uint8Array; delay: number }[] = []
  let at = 13 + 768
  let delay = 0
  let clear = -1
  const blocks = (): Uint8Array => {
    const parts: number[] = []
    while (file[at]) {
      parts.push(...file.subarray(at + 1, at + 1 + file[at]))
      at += file[at] + 1
    }
    at++
    return Uint8Array.from(parts)
  }
  while (file[at] !== 0x3b) {
    if (file[at] === 0x21) {
      const label = file[at + 1]
      at += 2
      const data = blocks()
      if (label === 0xf9) {
        delay = data[1] | (data[2] << 8)
        clear = data[0] & 1 ? data[3] : -1
      }
    } else {
      expect(file[at]).toBe(0x2c)
      const [x, y, w, h] = [word(at + 1), word(at + 3), word(at + 5), word(at + 7)]
      const local = file[at + 9] & 0x80
      at += 10
      const palette = local ? file.subarray(at, at + 768) : global
      if (local) at += 768
      expect(file[at++]).toBe(8)
      const pixels = readLzw(blocks())
      expect(pixels.length).toBe(w * h)
      pixels.forEach((c, i) => {
        if (c !== clear) screen.set(palette.subarray(c * 3, c * 3 + 3), ((y + Math.floor(i / w)) * width + x + (i % w)) * 3)
      })
      frames.push({ rgb: screen.slice(), delay })
    }
  }
  return { width, height, frames }
}

function readLzw(data: Uint8Array): number[] {
  const out: number[] = []
  let table: number[][] = []
  let width = 9
  let before: number[] | null = null
  const reset = (): void => {
    table = Array.from({ length: 258 }, (_, i) => [i])
    width = 9
    before = null
  }
  reset()
  for (let bit = 0; ; ) {
    let code = 0
    for (let i = 0; i < width; i++, bit++) code |= ((data[bit >> 3] >> (bit & 7)) & 1) << i
    if (code === 256) reset()
    else if (code === 257) return out
    else {
      const last: number[] | null = before
      const entry: number[] = table[code] ?? [...last!, last![0]]
      for (const v of entry) out.push(v)
      if (last && table.length < 4096) table.push([...last, entry[0]])
      if (table.length === 1 << width && width < 12) width++
      before = entry
    }
    if (bit > data.length * 8) throw new Error('The data ends too early')
  }
}

const blocksOf = (data: Uint8Array): Uint8Array => {
  const parts: number[] = []
  for (let at = 1; data[at]; at += data[at] + 1) parts.push(...data.subarray(at + 1, at + 1 + data[at]))
  return Uint8Array.from(parts)
}

describe('GIF', () => {
  it('packs pixels so that a separate reader gets them back, also past a full table', () => {
    let seed = 1
    const noise = Uint8Array.from({ length: 60_000 }, () => (seed = (seed * 16807) % 2147483647) & 255)
    const flat = new Uint8Array(100_000).fill(9)
    for (const pixels of [noise, flat, Uint8Array.of(3), noise.map((v) => v & 3)]) expect(Uint8Array.from(readLzw(blocksOf(lzw(pixels))))).toEqual(pixels)
  })

  it('keeps colours, time and pictures that do not change', () => {
    const [w, h] = [40, 30]
    const picture = (x0: number, colour: number[]): Uint8ClampedArray => {
      const out = new Uint8ClampedArray(w * h * 4).fill(255)
      for (let y = 5; y < 15; y++) for (let x = x0; x < x0 + 10; x++) out.set(colour, (y * w + x) * 4)
      return out
    }
    const gif = new GifEncoder(w, h, 4)
    const parts = [
      ...gif.add(picture(0, [200, 30, 40]), 0),
      ...gif.add(picture(0, [200, 30, 40]), 1 / 15),
      ...gif.add(picture(20, [10, 90, 220]), 2 / 15), // a new colour needs a new palette
      ...gif.finish(1)
    ]
    const read = readGif(Uint8Array.from(parts.flatMap((p) => [...p])))
    expect(read.frames.map((f) => f.delay)).toEqual([13, 87])
    const at = (f: number, x: number, y: number): number[] => [...read.frames[f].rgb.subarray((y * w + x) * 3, (y * w + x) * 3 + 3)]
    expect(at(0, 3, 8)).toEqual([200, 30, 40])
    expect(at(1, 3, 8)).toEqual([255, 255, 255])
    expect(at(1, 25, 8)).toEqual([10, 90, 220])
  })

  it('keeps small spots of colour in the palette', () => {
    const picture = new Uint8ClampedArray(200 * 200 * 4)
    for (let i = 0; i < 40_000; i++) picture.set([(i % 200) >> 1, i / 400, 120, 255], i * 4)
    for (let i = 0; i < 30; i++) picture.set([250, 20, 20, 255], i * 4)
    const palette = makePalette(picture)
    let near = Infinity
    for (let i = 0; i < 255; i++) near = Math.min(near, Math.hypot(palette[i * 3] - 250, palette[i * 3 + 1] - 20, palette[i * 3 + 2] - 20))
    expect(near).toBeLessThan(3)
  })
})

describe('Video', () => {
  it('picks the H.264 level for the size and speed', () => {
    expect(avcLevel({ width: 1920, height: 1080, fps: 30 }, 6e6)).toBe(0x28)
    expect(avcLevel({ width: 1920, height: 1080, fps: 60 }, 9e6)).toBe(0x2a)
    expect(avcLevel({ width: 3840, height: 2160, fps: 30 }, 2e7)).toBe(0x33)
    expect(avcLevel({ width: 3840, height: 2160, fps: 60 }, 3e7)).toBe(0x34)
    expect(avcLevel({ width: 5120, height: 2160, fps: 30 }, 3e7)).toBeNull()
  })

  it('offers each kind of file only what belongs in it', () => {
    const shape = { width: 3840, height: 2160, fps: 60 }
    const kinds = (format: 'mp4' | 'hevc' | 'webm' | 'mov'): string => [...new Set(candidates(shape, 3e7, format).map((c) => c.codec))].sort().join(' ')
    expect([kinds('mp4'), kinds('hevc'), kinds('webm'), kinds('mov')]).toEqual(['av1 avc vp9', 'hevc', 'av1 vp9', 'avc hevc'])
    expect(candidates(shape, 3e7, 'mp4')[0].string).toBe('avc1.640034')
    expect([hevcLevel({ ...shape, fps: 30 }), hevcLevel(shape), hevcLevel({ width: 1920, height: 1080, fps: 30 })]).toEqual([150, 153, 120])
  })

  it('shrinks very wide videos to what encoders accept and leaves others alone', () => {
    expect(fitSize({ width: 3840, height: 2160 }, 60)).toEqual({ width: 3840, height: 2160 })
    const wide = fitSize({ width: 7680, height: 2160 }, 60)
    expect(wide.width).toBeLessThanOrEqual(4096)
    expect(wide.width % 2 + wide.height % 2).toBe(0)
    expect(wide.width / wide.height).toBeCloseTo(7680 / 2160, 1)
  })

  it('takes the chosen size as the short side', () => {
    const project = (aspect: string, width = 1920, height = 1080): VideoProject =>
      ({ screen: { width, height }, crop: { x: 0, y: 0, width: 1, height: 1 }, style: { aspect } }) as VideoProject
    const mp4 = { format: 'mp4', height: 1080, fps: 60, quality: 'good' } as const
    const shape = (p: VideoProject, change = {}): string => Object.values(exportShape(p, { ...mp4, ...change })).join(' ')
    expect(shape(project('16:9'))).toBe('1920 1080 60')
    expect(shape(project('9:16'))).toBe('1080 1920 60')
    expect(shape(project('9:16'), { height: 2160 })).toBe('2160 3840 60')
    expect(shape(project('4:5'))).toBe('1080 1350 60')
    expect(shape(project('source', 1170, 2532))).toBe('1080 2338 60')
    expect(shape(project('9:16'), { format: 'gif', height: 720 })).toBe('540 960 24')
  })

  it('turns colours into BT.709 video colours', () => {
    const rgba = new Uint8Array(4 * 4)
    const out = new Uint8Array(6)
    const one = (r: number, g: number, b: number): number[] => {
      for (let i = 0; i < 4; i++) rgba.set([r, g, b, 255], i * 4)
      toVideo(rgba, 2, 2, out)
      return [out[0], out[4], out[5]]
    }
    expect(one(255, 255, 255)).toEqual([235, 128, 128])
    expect(one(0, 0, 0)).toEqual([16, 128, 128])
    expect(one(255, 0, 0)).toEqual([63, 102, 240])
    // The path for mixed pixels gives the same as the one for flat areas.
    rgba.set([254, 0, 0, 255])
    toVideo(rgba, 2, 2, out)
    expect([out[1], out[4], out[5]]).toEqual([63, 102, 240])
  })

  it('gives the same picture when it only works on the lines that changed', () => {
    const [w, h] = [8, 8]
    const one = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 37) & 255)
    const two = one.slice()
    two.set([9, 200, 30], (5 * w + 3) * 4)
    const whole = new Uint8Array((w * h * 3) / 2)
    const partly = new Uint8Array((w * h * 3) / 2)
    toVideo(two, w, h, whole)
    toVideo(one, w, h, partly)
    expect(partly).not.toEqual(whole)
    toVideo(two, w, h, partly, one)
    expect(partly).toEqual(whole)
  })
})
