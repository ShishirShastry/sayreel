import { describe, expect, it } from 'vitest'
import { defaultAudio, defaultStyle } from '@shared/defaults'
import type { ClickEvent, CursorTrack, VideoClip, VideoProject, VideoStyle } from '@shared/types'
import { autoZooms, gradients, outputDuration, outputSize, toOutput, toSource } from '@/video/engine'
import { captionPages } from '@/video/engine/captions'
import { cursorPath } from '@/video/engine/cursorpath'
import { geometry, newView, viewAt } from '@/video/engine/geometry'
import { motion } from '@/video/engine/motion'

const clips: VideoClip[] = [
  { id: 'a', start: 1, end: 5, speed: 1 },
  { id: 'b', start: 8, end: 12, speed: 2 },
  { id: 'c', start: 12, end: 13, speed: 0.5 }
]
const press = (t: number, x: number, y: number): ClickEvent[] => [
  { t, x, y, button: 'left', type: 'down' },
  { t: t + 0.1, x, y, button: 'left', type: 'up' }
]
/** A shaky pointer that wanders over the whole screen */
function wander(duration: number, clicks: ClickEvent[] = []): CursorTrack {
  const samples = []
  for (let t = 0; t <= duration; t += 1 / 60) {
    samples.push({ t, x: 0.5 + 0.5 * Math.sin(t * 0.9) + 0.002 * Math.sin(t * 90), y: 0.5 + 0.48 * Math.cos(t * 1.3) })
  }
  return { samples, clicks, keys: [], typing: [] }
}
function project(style: Partial<VideoStyle> = {}, more: Partial<VideoProject> = {}): VideoProject {
  return {
    version: 1, id: 'p', title: 'Test', createdAt: '', duration: 30, screen: { file: 's', offset: 0, width: 2560, height: 1440 },
    crop: { x: 0, y: 0, width: 1, height: 1 }, clips: [], zooms: [], layouts: [], masks: [], style: { ...defaultStyle, ...style }, audio: defaultAudio, ...more
  }
}

describe('time', () => {
  it('maps both ways through cuts and speeds', () => {
    expect(outputDuration(clips)).toBeCloseTo(8)
    for (const out of [0, 1.5, 3.999, 4, 5.2, 6, 7.3, 8]) expect(toOutput(clips, toSource(clips, out)!.t)).toBeCloseTo(out, 5)
    expect(toSource(clips, 4)).toMatchObject({ clip: { id: 'b' }, t: 8 })
    expect(toOutput(clips, 12)).toBeCloseTo(6)
    expect(toOutput(clips, 5)).toBeCloseTo(4)
    expect(toOutput(clips, 6)).toBeNull()
    expect(toSource(clips, 9)).toBeNull()
    expect(toSource([], 0)).toBeNull()
  })
})

describe('size and backgrounds', () => {
  it('gives even sizes in the chosen shape', () => {
    expect(outputSize(project(), 1080)).toEqual({ width: 1920, height: 1080 })
    expect(outputSize(project({ aspect: '9:16' }), 1080)).toEqual({ width: 608, height: 1080 })
    const cropped = project({ aspect: 'source' }, { crop: { x: 0, y: 0, width: 0.5, height: 1 } })
    expect(outputSize(cropped, 721)).toEqual({ width: 642, height: 722 })
  })
  it('has the default background and no double ids', () => {
    expect(new Set(gradients.map((g) => g.id)).size).toBe(gradients.length)
    expect(gradients.some((g) => defaultStyle.background.type === 'gradient' && g.id === defaultStyle.background.id)).toBe(true)
  })
})

describe('automatic zoom', () => {
  it('joins near clicks and typing, and leaves out the start and end', () => {
    const track: CursorTrack = {
      ...wander(30), clicks: [press(0.3, 0.5, 0.5), press(5, 0.3, 0.3), press(7, 0.35, 0.32), press(20, 0.8, 0.2), press(29.8, 0.9, 0)].flat(),
      typing: [{ start: 7.5, end: 10 }]
    }
    const zooms = autoZooms(track, 30)
    expect(zooms).toHaveLength(2)
    expect(zooms[0].start).toBeLessThan(5)
    expect(zooms[0].end).toBeGreaterThan(10)
    for (const z of zooms) {
      expect(z.scale).toBeGreaterThanOrEqual(1.6)
      expect(z.scale).toBeLessThanOrEqual(2.2)
    }
  })
  it('does not zoom when clicks jump over the whole screen', () => {
    const clicks = [press(5, 0.05, 0.1), press(6, 0.95, 0.9), press(7, 0.05, 0.9), press(8, 0.95, 0.1)].flat()
    expect(autoZooms({ ...wander(30), clicks }, 30)).toEqual([])
  })
})

describe('movement', () => {
  it('smooths the pointer but hits every click', () => {
    const clicks = [press(5.013, 0.2, 0.7), press(5.3, 0.25, 0.7), press(12.4, 0.9, 0.1)].flat()
    const path = cursorPath({ ...wander(20), clicks }, 1, true, 2402, 120)
    const at = (a: Float32Array, t: number): number => {
      const k = Math.floor(t * 120)
      return a[k] + (a[k + 1] - a[k]) * (t * 120 - k)
    }
    for (const c of clicks) {
      expect(Math.abs(at(path.x, c.t) - c.x)).toBeLessThan(0.002)
      expect(Math.abs(at(path.y, c.t) - c.y)).toBeLessThan(0.002)
    }
  })

  it.each(['16:9', '9:16', '1:1'] as const)('keeps the camera inside the screen, without jumps (%s)', (aspect) => {
    const zoom = { mode: 'follow' as const, x: 0.5, y: 0.5, auto: false }
    const p = project({ aspect, zoomSpeed: 'fast' }, {
      zooms: [{ id: '1', start: 3, end: 12, scale: 2.2, ...zoom }, { id: '2', start: 12, end: 20, scale: 1.6, ...zoom, mode: 'fixed', x: 1, y: 0 }]
    })
    const { width, height } = outputSize(p, 1080)
    const g = geometry(p, width, height)
    const m = motion(p, wander(30), g)
    const v = newView()
    let px = 0
    let speed = 0
    for (let i = 0; i < m.n; i++) {
      const half = (width / 2) * m.size[i]
      expect(m.cx[i] - half).toBeGreaterThan(-0.05)
      expect(m.cx[i] + half).toBeLessThan(width + 0.05)
      viewAt(g, m.size[i], m.cx[i], m.cy[i], m.sx[i], m.sy[i], 0, v)
      expect(v.w / v.uw / (v.h / v.vh)).toBeCloseTo(16 / 9, 2) // never stretched
      const t = i / m.rate
      if ((t > 6 && t < 12) || (t > 15 && t < 20)) {
        // Fully zoomed: no background beside the recording
        expect(v.x).toBeLessThan(0.05 + Math.max(0, (width - v.w) / 2))
        expect(v.x + v.w).toBeGreaterThan(width - 0.05 - Math.max(0, (width - v.w) / 2))
      }
      const s = m.cx[i] - px
      if (i > 1) expect(Math.abs(s - speed)).toBeLessThan(width * 0.001)
      px = m.cx[i]
      speed = s
    }
    expect(1 / m.size[m.n - 1]).toBeCloseTo(1, 3)
  })

  it('moves the camera picture away from the pointer', () => {
    const track: CursorTrack = { samples: [{ t: 0, x: 0.3, y: 0.3 }, { t: 9.5, x: 0.3, y: 0.3 }, { t: 10, x: 0.95, y: 0.95 }, { t: 13, x: 0.94, y: 0.95 }, { t: 14, x: 0.3, y: 0.3 }], clicks: [], keys: [], typing: [] }
    const p = project({}, { camera: { file: 'c', offset: 0 } })
    const m = motion(p, track, geometry(p, 1920, 1080))
    expect(m.aside[8 * m.rate]).toBeLessThan(0.01)
    expect(m.aside[Math.round(10.8 * m.rate)]).toBeGreaterThan(0.95)
    expect(m.aside[17 * m.rate]).toBeLessThan(0.01)
  })
})

describe('captions', () => {
  const measure = (s: string): number => [...s].length * 10
  const pages = (text: string, words?: { text: string; start: number; end: number }[]) =>
    captionPages({ segments: [{ id: '1', start: 2, end: 12, text, words }] }, measure, 200)
  const shown = (list: ReturnType<typeof pages>): string => list.flatMap((p) => p.lines.flatMap((l) => l.words.map((w) => w.text))).join('')

  it('wraps into two lines at most and loses nothing', () => {
    const text = 'We moved the ferns to the window because the light there is far better in the winter, and they like it.'
    const list = pages(text)
    expect(shown(list)).toBe(text.replaceAll(' ', ''))
    for (const p of list) {
      expect(p.lines.length).toBeLessThanOrEqual(2)
      for (const l of p.lines) expect(l.width).toBeLessThanOrEqual(200)
    }
    expect(list[0].start).toBe(2)
  })
  it('wraps text without spaces and sets right-to-left lines from the right', () => {
    const text = '今日は新しい注文の画面を紹介します。とても簡単に使えます。'
    const list = pages(text)
    expect(shown(list)).toBe(text)
    for (const p of list) for (const l of p.lines) expect(l.width).toBeLessThanOrEqual(200)
    const [line] = pages('مرحبا بكم')[0].lines
    expect(line.rtl).toBe(true)
    expect(line.words[0].x).toBeGreaterThan(line.words[1].x)
  })
  it('uses the edited text when it no longer matches the word times', () => {
    expect(shown(pages('Hello Mira', [{ text: 'Hello', start: 2, end: 3 }, { text: 'Myra', start: 3, end: 4 }]))).toBe('HelloMira')
  })
})
