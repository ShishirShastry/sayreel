import type { VideoClip } from '@shared/types'

const EPS = 1e-6
const rate = (clip: VideoClip): number => (clip.speed > 0 ? clip.speed : 1)
const length = (clip: VideoClip): number => Math.max(0, clip.end - clip.start) / rate(clip)

export function outputDuration(clips: VideoClip[]): number {
  let sum = 0
  for (const clip of clips) sum += length(clip)
  return sum
}

/** null before the start and after the end; the very end gives the end of the last clip */
export function toSource(clips: VideoClip[], output: number): { clip: VideoClip; t: number } | null {
  if (!(output >= -EPS)) return null
  let at = 0
  let last: VideoClip | null = null
  for (const clip of clips) {
    const len = length(clip)
    if (len <= 0) continue
    if (output < at + len - EPS) return { clip, t: clip.start + Math.max(0, output - at) * rate(clip) }
    at += len
    last = clip
  }
  return last && output <= at + EPS ? { clip: last, t: last.end } : null
}

/** null when that moment was cut */
export function toOutput(clips: VideoClip[], source: number): number | null {
  let at = 0
  let edge: number | null = null
  for (const clip of clips) {
    const len = length(clip)
    if (len <= 0) continue
    if (source >= clip.start - EPS && source < clip.end - EPS) return at + Math.max(0, source - clip.start) / rate(clip)
    at += len
    // The end of a clip counts only when no other clip continues from there
    if (edge === null && Math.abs(source - clip.end) <= EPS) edge = at
  }
  return edge
}
