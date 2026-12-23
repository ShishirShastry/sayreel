import type { CursorTrack, ZoomRange } from '@shared/types'

interface Activity {
  start: number
  end: number
  x: number
  y: number
}
interface Group {
  start: number
  end: number
  x0: number
  x1: number
  y0: number
  y1: number
  travel: number
  last: Activity
}

const LEAD = 0.9 // the zoom is mostly in when the click happens
const HOLD = 1.6
const EDGE = 0.8 // clicks this near to the start or end belong to starting and stopping the recording
const GAP = 4
const MIN_LENGTH = 1.2

const spread = (g: Group): number => Math.max(g.x1 - g.x0, g.y1 - g.y0)
const round = (n: number, step: number): number => Math.round(n / step) / Math.round(1 / step)

/** Suggested zooms: one for each stretch of clicking, and typing after a click. */
export function autoZooms(cursor: CursorTrack, duration: number): ZoomRange[] {
  const inside = (t: number): boolean => t >= EDGE && t <= duration - EDGE
  const clicks = cursor.clicks
    .filter((c) => c.type === 'down' && c.x >= 0 && c.x <= 1 && c.y >= 0 && c.y <= 1)
    .sort((a, b) => a.t - b.t)
  const list: Activity[] = clicks.filter((c) => inside(c.t)).map((c) => ({ start: c.t, end: c.t, x: c.x, y: c.y }))
  for (const span of cursor.typing) {
    // Typing happens where the person clicked last
    const at = clicks.findLast((c) => c.t <= span.start + 0.3)
    const end = Math.min(span.end, duration - EDGE)
    if (at && inside(span.start) && end > span.start) list.push({ start: span.start, end, x: at.x, y: at.y })
  }
  list.sort((a, b) => a.start - b.start)

  const groups: Group[] = []
  for (const a of list) {
    const g = groups.at(-1)
    if (g && a.start - g.end <= GAP) {
      g.travel += Math.hypot(a.x - g.last.x, a.y - g.last.y)
      g.end = Math.max(g.end, a.end)
      g.x0 = Math.min(g.x0, a.x)
      g.x1 = Math.max(g.x1, a.x)
      g.y0 = Math.min(g.y0, a.y)
      g.y1 = Math.max(g.y1, a.y)
      g.last = a
    } else groups.push({ start: a.start, end: a.end, x0: a.x, x1: a.x, y0: a.y, y1: a.y, travel: 0, last: a })
  }

  const zooms: ZoomRange[] = []
  for (const g of groups) {
    const wide = spread(g)
    // Jumping about the whole screen: a close view would only swing from side to side
    if (wide > 0.7 && g.travel / Math.max(1, g.end - g.start) > 0.3) continue
    const start = Math.max(0.4, g.start - LEAD)
    const end = Math.min(duration - 0.6, g.end + HOLD)
    if (end - start < MIN_LENGTH) continue
    const scale = 2.2 - 0.6 * Math.min(1, Math.max(0, (wide - 0.08) / 0.5))
    zooms.push({
      id: `auto-${Math.round(g.start * 1000)}`,
      start: round(start, 0.001),
      end: round(end, 0.001),
      scale: round(scale, 0.05),
      mode: 'follow',
      x: (g.x0 + g.x1) / 2,
      y: (g.y0 + g.y1) / 2,
      auto: true
    })
  }
  return zooms
}
