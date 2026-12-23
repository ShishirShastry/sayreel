import type { Rect } from '@shared/types'

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
export interface Size { width: number; height: number }
export const smallest = 48

const clamp = (v: number, low: number, high: number): number => Math.min(high, Math.max(low, v))

export const moveRect = (r: Rect, dx: number, dy: number, area: Size): Rect =>
  ({ ...r, x: clamp(r.x + dx, 0, area.width - r.width), y: clamp(r.y + dy, 0, area.height - r.height) })

/** Pulls an edge or corner. The other side stays where it is; ratio (width / height) is kept when given. */
export function resizeRect(r: Rect, handle: Handle, dx: number, dy: number, area: Size, ratio: number | null): Rect {
  const west = handle.includes('w')
  const north = handle.includes('n')
  const sideways = west || handle.includes('e')
  const upright = north || handle.includes('s')
  // The fixed point, and the room there is from it
  const fx = west ? r.x + r.width : r.x
  const fy = north ? r.y + r.height : r.y
  const roomX = west ? fx : area.width - fx
  const roomY = north ? fy : area.height - fy
  let width = sideways ? clamp(r.width + (west ? -dx : dx), smallest, roomX) : r.width
  let height = upright ? clamp(r.height + (north ? -dy : dy), smallest, roomY) : r.height
  if (ratio) {
    if (!sideways || (upright && width / height < ratio)) width = height * ratio
    else height = width / ratio
    const shrink = Math.min(1, roomX / width, roomY / height)
    width *= shrink
    height *= shrink
  }
  return { x: west ? fx - width : fx, y: north ? fy - height : fy, width, height }
}

/** A new rectangle pulled open between two points */
export function drawRect(ax: number, ay: number, bx: number, by: number, area: Size, ratio: number | null): Rect {
  const handle = `${by < ay ? 'n' : 's'}${bx < ax ? 'w' : 'e'}` as Handle
  return resizeRect({ x: ax, y: ay, width: 0, height: 0 }, handle, bx - ax, by - ay, area, ratio)
}

/** Same middle, new shape, as large as the old one where it fits */
export function shapeRect(r: Rect, ratio: number, area: Size): Rect {
  let width = Math.sqrt(r.width * r.height * ratio)
  let height = width / ratio
  const shrink = Math.min(1, area.width / width, area.height / height)
  width *= shrink
  height *= shrink
  return moveRect({ x: r.x + (r.width - width) / 2, y: r.y + (r.height - height) / 2, width, height }, 0, 0, area)
}
