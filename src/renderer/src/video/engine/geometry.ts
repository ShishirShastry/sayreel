import type { Rect, VideoProject } from '@shared/types'
import { sourceAspect } from './size'

/** Fixed places in the finished picture, in its pixels. "Crop space" is 0..1 of the used part of the recording. */
export interface Geometry {
  W: number
  H: number
  /** Short side */
  S: number
  /** Where the recording sits when not zoomed */
  frame: Rect
  /** Size of the whole used recording at that scale; larger than the frame when only a part fits */
  iw: number
  ih: number
  split: { frame: Rect; iw: number; ih: number; camera: Rect }
  camera: { size: number; margin: number; left: boolean; top: boolean }
  radius: number
}

/** What of the recording is shown where */
export interface View {
  x: number
  y: number
  w: number
  h: number
  /** Shown part, crop space */
  u: number
  v: number
  uw: number
  vh: number
  /** Scale compared with the picture when not zoomed */
  zoom: number
}

const clamp = (n: number, lo: number, hi: number): number => (n < lo ? lo : n > hi ? hi : n)

/** Shape of the frame when the space available is much taller than the recording: a compromise that shows
 * less of the width but at a readable size. The view then follows the activity. */
function frameAspect(source: number, space: number, fill: boolean): number {
  if (source / space <= 1.35) return source
  return fill ? space : source ** 0.35 * space ** 0.65
}

export function geometry(project: VideoProject, W: number, H: number): Geometry {
  const { style } = project
  const S = Math.min(W, H)
  const source = sourceAspect(project)
  const pad = style.background.type === 'none' ? 0 : clamp(style.padding, 0, 0.4) * S
  const availW = W - 2 * pad
  const availH = H - 2 * pad
  const fa = frameAspect(source, availW / availH, pad === 0)
  const fw = Math.min(availW, availH * fa)
  const frame = place(W / 2, H / 2, fw, fw / fa)
  const ih = frame.height

  const gap = 0.035 * S
  const p = Math.max(pad, 0.045 * S)
  let win: Rect
  let cam: Rect
  if (W >= H) {
    const camAspect = 0.66
    const winAspect = Math.min(source, 2)
    const h = Math.min(H - 2 * p, (W - 2 * p - gap) / (winAspect + camAspect))
    const total = h * (winAspect + camAspect) + gap
    const x = (W - total) / 2
    win = { x, y: (H - h) / 2, width: h * winAspect, height: h }
    cam = { x: x + total - h * camAspect, y: win.y, width: h * camAspect, height: h }
  } else {
    const w = W - 2 * p
    const room = H - 2 * p - gap
    const winH = Math.max(w / Math.max(source, 0.2), Math.min(w / 1.15, room * 0.5))
    const wh = Math.min(winH, room * 0.6)
    const ch = Math.min(room - wh, w / 0.95)
    const y = (H - wh - ch - gap) / 2
    win = { x: p, y, width: w, height: wh }
    cam = { x: p, y: y + wh + gap, width: w, height: ch }
  }
  const sh = Math.max(win.height, win.width / source)
  return {
    W, H, S, frame, iw: ih * source, ih,
    split: { frame: win, iw: sh * source, ih: sh, camera: cam },
    camera: {
      size: clamp(style.camera.size, 0.05, 1) * S * 0.98,
      margin: Math.max(0.035 * S, Math.min(pad * 0.5, 0.05 * S)),
      left: style.camera.corner.endsWith('l'),
      top: style.camera.corner.startsWith('t')
    },
    radius: style.background.type === 'none' ? 0 : clamp(style.radius, 0, 0.5) * S
  }
}

function place(cx: number, cy: number, width: number, height: number): Rect {
  return { x: cx - width / 2, y: cy - height / 2, width, height }
}

/** size = 1/zoom, cx cy = centre of the camera in the picture, sx sy = centre of the shown part in crop space */
export function viewAt(g: Geometry, size: number, cx: number, cy: number, sx: number, sy: number, split: number, out: View): View {
  const z = 1 / size
  const f = g.frame
  let { iw, ih } = g
  let x = (f.x - cx) * z + g.W / 2
  let y = (f.y - cy) * z + g.H / 2
  let w = f.width * z
  let h = f.height * z
  let u = sx
  let v = sy
  if (split > 0) {
    const s = g.split
    const k = 1 - split
    // Side by side, the recording zooms inside its frame
    u = u * k + (sx + (cx - f.x - f.width / 2) / iw) * split
    v = v * k + (sy + (cy - f.y - f.height / 2) / ih) * split
    x = x * k + s.frame.x * split
    y = y * k + s.frame.y * split
    w = w * k + s.frame.width * split
    h = h * k + s.frame.height * split
    iw = iw * k + s.iw * split
    ih = ih * k + s.ih * split
  }
  out.uw = Math.min(1, w / (iw * z))
  out.vh = Math.min(1, h / (ih * z))
  out.u = clamp(u - out.uw / 2, 0, 1 - out.uw)
  out.v = clamp(v - out.vh / 2, 0, 1 - out.vh)
  out.x = x
  out.y = y
  out.w = w
  out.h = h
  out.zoom = (iw / g.iw) * z
  return out
}

export const newView = (): View => ({ x: 0, y: 0, w: 0, h: 0, u: 0, v: 0, uw: 1, vh: 1, zoom: 1 })
