import type { AspectRatio, Rect } from '@shared/types'

export type MarkKind = 'arrow' | 'line' | 'box' | 'pen' | 'text' | 'step' | 'highlight' | 'blur'
/** Points are pixels of the original. Arrow and line: start and end. Box, highlight, blur: two corners. Text: its top left. Step: its middle. */
export interface Mark {
  id: string
  kind: MarkKind
  points: [number, number][]
  color: string
  /** 1, 2 or 3 */
  size: number
  text?: string
}
export interface Look {
  /** A gradient's id, or null for the plain picture */
  background: string | null
  padding: number
  radius: number
  shadow: number
  aspect: AspectRatio
}
export interface ShotEdit { crop: Rect | null; marks: Mark[]; look: Look }

export const noEdit: ShotEdit = { crop: null, marks: [], look: { background: null, padding: 0.08, radius: 0.025, shadow: 0.6, aspect: 'source' } }
export const isPlain = (e: ShotEdit): boolean => !e.crop && !e.marks.length && !e.look.background

/** What was stored may come from an older version, so nothing is taken for granted. */
export function readEdit(raw: unknown): ShotEdit {
  if (typeof raw !== 'object' || !raw) return noEdit
  const r = raw as Partial<ShotEdit>
  return { crop: r.crop ?? null, marks: Array.isArray(r.marks) ? r.marks : [], look: { ...noEdit.look, ...r.look } }
}

export const boxOf = (points: [number, number][]): Rect => {
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])]
  const [x, y] = [Math.min(...xs), Math.min(...ys)]
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** Whole pixels, never empty, never outside the picture */
export function cropOf(e: ShotEdit, width: number, height: number): Rect {
  if (!e.crop) return { x: 0, y: 0, width, height }
  const x = Math.max(0, Math.min(width - 1, Math.round(e.crop.x)))
  const y = Math.max(0, Math.min(height - 1, Math.round(e.crop.y)))
  return { x, y, width: Math.max(1, Math.min(width - x, Math.round(e.crop.width))), height: Math.max(1, Math.min(height - y, Math.round(e.crop.height))) }
}

/** Size of the finished picture, and where the screenshot lies in it */
export function layoutOf(e: ShotEdit, width: number, height: number): { width: number; height: number; crop: Rect; x: number; y: number } {
  const crop = cropOf(e, width, height)
  if (!e.look.background) return { width: crop.width, height: crop.height, crop, x: 0, y: 0 }
  const pad = Math.round(Math.min(crop.width, crop.height) * e.look.padding)
  let [w, h] = [crop.width + 2 * pad, crop.height + 2 * pad]
  if (e.look.aspect !== 'source') {
    const [a, b] = e.look.aspect.split(':').map(Number)
    if (w / h < a / b) w = Math.round((h * a) / b)
    else h = Math.round((w * b) / a)
  }
  return { width: w, height: h, crop, x: Math.round((w - crop.width) / 2), y: Math.round((h - crop.height) / 2) }
}

export interface History { past: ShotEdit[]; now: ShotEdit; future: ShotEdit[]; key: string | null }
export const startHistory = (now: ShotEdit): History => ({ past: [], now, future: [], key: null })
/** Changes with the same key are one step */
export function change(h: History, now: ShotEdit, key: string | null = null): History {
  if (now === h.now) return h
  return key && key === h.key ? { ...h, now } : { past: [...h.past, h.now].slice(-200), now, future: [], key }
}
export const endStep = (h: History): History => (h.key ? { ...h, key: null } : h)
export function undo(h: History): History {
  const now = h.past.at(-1)
  return now ? { past: h.past.slice(0, -1), now, future: [h.now, ...h.future], key: null } : h
}
export function redo(h: History): History {
  const [now, ...future] = h.future
  return now ? { past: [...h.past, h.now], now, future, key: null } : h
}
