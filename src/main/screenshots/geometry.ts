import type { Rect } from '@shared/types'

export interface Placed { id: string; name: string; bounds: Rect }

/** A part of the display (0..1) in whole pixels of its picture, never empty and never outside */
export function toPixels(area: Rect, width: number, height: number): Rect {
  const x = Math.min(width - 1, Math.max(0, Math.round(area.x * width)))
  const y = Math.min(height - 1, Math.max(0, Math.round(area.y * height)))
  const right = Math.min(width, Math.max(x + 1, Math.round((area.x + area.width) * width)))
  const bottom = Math.min(height, Math.max(y + 1, Math.round((area.y + area.height) * height)))
  return { x, y, width: right - x, height: bottom - y }
}

/** A rectangle of screen points as a part (0..1) of the display it is on. Displays may have different scaling, points don't. */
export const partOf = (r: Rect, display: Rect): Rect => ({
  x: (r.x - display.x) / display.width, y: (r.y - display.y) / display.height, width: r.width / display.width, height: r.height / display.height
})

const overlaps = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
const inside = (a: Rect, b: Rect): boolean => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.width <= b.x + b.width + 0.5 && a.y + a.height <= b.y + b.height + 0.5

/** Nothing lies over the window and it is wholly on this screen, so the frozen picture has all of it. `front` is front to back. */
export function wholeInPicture(id: string, front: Placed[], display: Rect): boolean {
  const at = front.findIndex((w) => w.id === id)
  return at >= 0 && inside(front[at].bounds, display) && !front.slice(0, at).some((w) => overlaps(w.bounds, front[at].bounds))
}

// The arrow, in points from its tip
const arrow: [number, number][] = [[0, 0], [0, 17], [4, 13.2], [6.7, 19.4], [9.5, 18.2], [6.8, 12.2], [12.2, 12.2]]
function within(px: number, py: number): boolean {
  let hit = false
  for (let i = 0, j = arrow.length - 1; i < arrow.length; j = i++) {
    const [[xi, yi], [xj, yj]] = [arrow[i], arrow[j]]
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}
function nearEdge(px: number, py: number, reach: number): boolean {
  return arrow.some(([ax, ay], i) => {
    const [bx, by] = arrow[(i + 1) % arrow.length]
    const [dx, dy] = [bx - ax, by - ay]
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return Math.hypot(px - ax - t * dx, py - ay - t * dy) <= reach
  })
}

/** Puts a black arrow with a white edge into a picture of four bytes per pixel. The system leaves the pointer out of screen pictures. */
export function drawPointer(pixels: Uint8Array, width: number, height: number, x: number, y: number, scale: number): void {
  const [left, top] = [Math.round(x), Math.round(y)]
  for (let row = Math.max(0, top - Math.ceil(2 * scale)); row < Math.min(height, top + 22 * scale); row++) {
    for (let col = Math.max(0, left - Math.ceil(2 * scale)); col < Math.min(width, left + 15 * scale); col++) {
      let [edge, fill] = [0, 0]
      for (let s = 0; s < 9; s++) {
        const px = (col - left + ((s % 3) + 0.5) / 3) / scale
        const py = (row - top + (Math.floor(s / 3) + 0.5) / 3) / scale
        if (within(px, py)) fill++
        else if (nearEdge(px, py, 1.2)) edge++
      }
      if (!fill && !edge) continue
      const at = (row * width + col) * 4
      for (let c = 0; c < 3; c++) pixels[at + c] = Math.round((pixels[at + c] * (9 - fill - edge) + 255 * edge + 20 * fill) / 9)
      pixels[at + 3] = 255
    }
  }
}

export const fileName = (when: Date): string => {
  const two = (n: number): string => String(n).padStart(2, '0')
  return `Screenshot ${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())} at ${two(when.getHours())}.${two(when.getMinutes())}.${two(when.getSeconds())}`
}
