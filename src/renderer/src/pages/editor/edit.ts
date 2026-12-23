import type { TypingSpan, VideoClip } from '@shared/types'

/** Pure edits of clips and ranges. "out" is time in the finished video; everything else is recorded time. */
export interface Range {
  start: number
  end: number
}

export const MIN_CLIP = 0.1
const EPS = 1e-6
export const newId = (): string => crypto.randomUUID().slice(0, 8)
export const clamp = (v: number, min: number, max: number): number => Math.min(Math.max(v, min), Math.max(min, max))
export const lengthOf = (c: VideoClip): number => (c.end - c.start) / c.speed

export interface Placed {
  clip: VideoClip
  out: number
  length: number
}
export function place(clips: VideoClip[]): Placed[] {
  let out = 0
  return clips.map((clip) => {
    const p = { clip, out, length: lengthOf(clip) }
    out += p.length
    return p
  })
}
export const totalOf = (clips: VideoClip[]): number => clips.reduce((sum, c) => sum + lengthOf(c), 0)

/** Where a recorded moment is in the finished video. A moment that was cut gives the place of the cut. */
export function outAt(clips: VideoClip[], t: number): number {
  let out = 0
  for (const c of clips) {
    if (t < c.start) return out
    if (t <= c.end) return out + (t - c.start) / c.speed
    out += lengthOf(c)
  }
  return out
}

/** The recorded moment at a place in the finished video. At a cut, "end" gives the last moment before it. */
export function sourceAt(clips: VideoClip[], out: number, side: 'start' | 'end' = 'start'): number {
  const placed = place(clips)
  for (const [i, p] of placed.entries()) {
    const right = p.out + p.length
    if (out < right - EPS || (side === 'end' && out <= right + EPS) || i === placed.length - 1) {
      return clamp(p.clip.start + (out - p.out) * p.clip.speed, p.clip.start, p.clip.end)
    }
  }
  return 0
}

export function split(clips: VideoClip[], out: number): VideoClip[] {
  const p = place(clips).find((x) => out > x.out + EPS && out < x.out + x.length - EPS)
  if (!p) return clips
  const t = p.clip.start + (out - p.out) * p.clip.speed
  if (t - p.clip.start < MIN_CLIP || p.clip.end - t < MIN_CLIP) return clips
  return clips.flatMap((c) => (c === p.clip ? [{ ...c, end: t }, { ...c, id: newId(), start: t }] : [c]))
}

/** Clips stay in recorded order and never overlap. */
export function trim(clips: VideoClip[], id: string, edge: 'start' | 'end', t: number, duration: number): VideoClip[] {
  const i = clips.findIndex((c) => c.id === id)
  if (i < 0) return clips
  const c = clips[i]
  const value = edge === 'start'
    ? clamp(t, clips[i - 1]?.end ?? 0, c.end - MIN_CLIP)
    : clamp(t, c.start + MIN_CLIP, clips[i + 1]?.start ?? duration)
  return value === c[edge] ? clips : clips.map((x) => (x === c ? { ...c, [edge]: value } : x))
}

/** The last clip can't be removed: a video needs one. */
export const remove = (clips: VideoClip[], id: string): VideoClip[] => (clips.length > 1 ? clips.filter((c) => c.id !== id) : clips)

export const setSpeed = (clips: VideoClip[], id: string, speed: number): VideoClip[] =>
  clips.map((c) => (c.id === id ? { ...c, speed: clamp(speed, 0.5, 8) } : c))

export function mergeRanges(ranges: Range[], gap = 0): Range[] {
  const merged: Range[] = []
  for (const r of ranges.filter((x) => x.end > x.start).sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1)
    if (last && r.start <= last.end + gap) last.end = Math.max(last.end, r.end)
    else merged.push({ start: r.start, end: r.end })
  }
  return merged
}

/** Splits clips at the edges of the ranges. The callback decides what happens to the pieces inside. */
function inRanges(clips: VideoClip[], ranges: Range[], inside: (piece: VideoClip) => VideoClip | null): VideoClip[] {
  const cuts = mergeRanges(ranges)
  return clips.flatMap((clip) => {
    const pieces: VideoClip[] = []
    let at = clip.start
    const add = (end: number, isInside: boolean): void => {
      if (end - at < EPS) return
      const piece = { ...clip, id: pieces.length ? newId() : clip.id, start: at, end }
      const kept = isInside ? inside(piece) : piece
      if (kept) pieces.push(kept)
      at = end
    }
    for (const r of cuts) {
      if (r.end <= clip.start || r.start >= clip.end) continue
      add(Math.max(at, r.start), false)
      add(Math.min(clip.end, r.end), true)
    }
    add(clip.end, false)
    return pieces
  })
}

/** Cuts recorded ranges out. Slivers go too. If nothing would be left, nothing changes. */
export function cut(clips: VideoClip[], ranges: Range[]): VideoClip[] {
  if (!ranges.length) return clips
  const left = inRanges(clips, ranges, () => null).filter((c) => c.end - c.start >= 0.04)
  return left.length ? left : clips
}

/** Brings a cut range back at normal speed */
export function restore(clips: VideoClip[], range: Range): VideoClip[] {
  let missing: Range[] = [range]
  for (const c of clips) {
    missing = missing.flatMap((r) =>
      c.end <= r.start || c.start >= r.end
        ? [r]
        : [{ start: r.start, end: c.start }, { start: c.end, end: r.end }].filter((x) => x.end - x.start > EPS))
  }
  let result = clips
  for (const r of missing) {
    const before = result.find((c) => Math.abs(c.end - r.start) < 0.05)
    const after = result.find((c) => Math.abs(c.start - r.end) < 0.05)
    if (before && after && before.speed === after.speed) {
      result = result.filter((c) => c !== after).map((c) => (c === before ? { ...before, end: after.end } : c))
    } else if (before) result = result.map((c) => (c === before ? { ...c, end: r.end } : c))
    else if (after) result = result.map((c) => (c === after ? { ...c, start: r.start } : c))
    else result = [...result, { id: newId(), start: r.start, end: r.end, speed: 1 }].sort((a, b) => a.start - b.start)
  }
  return result
}

export const isCut = (clips: VideoClip[], t: number): boolean => !clips.some((c) => t >= c.start && t <= c.end)

/** Typing long enough to be worth speeding up. Short stops in between belong to it. */
export const typingRanges = (typing: TypingSpan[]): Range[] => mergeRanges(typing, 0.6).filter((r) => r.end - r.start >= 1)

/** Clips that already are as fast keep their speed. */
export const speedUp = (clips: VideoClip[], ranges: Range[], speed = 3): VideoClip[] =>
  inRanges(clips, ranges, (piece) => ({ ...piece, speed: Math.max(piece.speed, speed) }))

/** How much shorter the finished video gets when these are cut */
export const savedBy = (clips: VideoClip[], ranges: Range[]): number => totalOf(clips) - totalOf(cut(clips, ranges))

/** Quiet stretches in 16 kHz sound. The limit follows the noise of the room. */
export function findSilences(pcm: Float32Array, minLength = 0.8, keep = 0.15, rate = 16000): Range[] {
  const step = Math.round(rate * 0.02)
  const levels = new Float32Array(Math.floor(pcm.length / step))
  for (let i = 0; i < levels.length; i++) {
    let sum = 0
    for (let j = i * step; j < (i + 1) * step; j++) sum += pcm[j] * pcm[j]
    levels[i] = Math.sqrt(sum / step)
  }
  if (!levels.length) return []
  const sorted = Float32Array.from(levels).sort()
  const quiet = sorted[Math.floor(sorted.length * 0.1)]
  const loud = sorted[Math.floor(sorted.length * 0.95)]
  // No speech at all: there is nothing to cut around.
  if (loud < 0.003) return []
  const limit = Math.min(Math.max(quiet * 3, loud * 0.06, 0.0015), loud * 0.35)
  const ranges: Range[] = []
  let from = -1
  for (let i = 0; i <= levels.length; i++) {
    const silent = i < levels.length && levels[i] < limit
    if (silent && from < 0) from = i
    if (!silent && from >= 0) {
      const r = { start: (from * step) / rate, end: (i * step) / rate }
      if (r.end - r.start >= minLength) {
        const kept = { start: r.start === 0 ? 0 : r.start + keep, end: i === levels.length ? r.end : r.end - keep }
        if (kept.end - kept.start > 0.1) ranges.push(kept)
      }
      from = -1
    }
  }
  return ranges
}

/** Loudest value in each hundredth of a second, for the waveform */
export function peaksOf(pcm: Float32Array, perSecond = 100, rate = 16000): Float32Array {
  const step = rate / perSecond
  const peaks = new Float32Array(Math.ceil(pcm.length / step))
  let top = 0.05
  for (let i = 0; i < peaks.length; i++) {
    let max = 0
    for (let j = Math.floor(i * step); j < Math.min(pcm.length, (i + 1) * step); j++) max = Math.max(max, Math.abs(pcm[j]))
    peaks[i] = max
    top = Math.max(top, max)
  }
  return peaks.map((p) => p / top)
}

/** Free space around a range on its own track */
export function roomFor<T extends Range & { id: string }>(list: T[], item: Range & { id?: string }, duration: number): Range {
  const mid = (item.start + item.end) / 2
  let [start, end] = [0, duration]
  for (const r of list) {
    if (r.id === item.id) continue
    if ((r.start + r.end) / 2 <= mid) start = Math.max(start, r.end)
    else end = Math.min(end, r.start)
  }
  return { start, end }
}

/** Places a new range of a wanted length at a recorded moment, or null when there is no room. */
export function fitNew(list: (Range & { id: string })[], at: number, length: number, duration: number): Range | null {
  if (list.some((r) => at >= r.start && at < r.end)) return null
  const room = roomFor(list, { start: at, end: at }, duration)
  const end = Math.min(room.end, at + length)
  const start = Math.max(room.start, Math.min(at, end - length))
  return end - start >= 0.3 ? { start, end } : null
}

/** The nearest candidate within reach, or the value itself */
export function snap(value: number, candidates: number[], reach: number): number {
  let best = value
  let distance = reach
  for (const c of candidates) {
    const d = Math.abs(c - value)
    if (d < distance) [best, distance] = [c, d]
  }
  return best
}
