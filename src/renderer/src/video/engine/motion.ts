import type { CameraLayout, CursorTrack, VideoProject, ZoomRange } from '@shared/types'
import { type CursorPath, cursorPath } from './cursorpath'
import { type Geometry, newView, viewAt } from './geometry'

/** Everything that moves, worked out once for the whole recording, so that any moment can be drawn on its own. */
export interface Motion {
  rate: number
  n: number
  size: Float32Array
  cx: Float32Array
  cy: Float32Array
  sx: Float32Array
  sy: Float32Array
  full: Float32Array
  split: Float32Array
  hidden: Float32Array
  /** 0 = chosen corner, 1 = moved to the other side */
  aside: Float32Array
  cursor: CursorPath
}

const zoomTime = { slow: 1.6, medium: 1.1, fast: 0.7 }
const clamp = (n: number, lo: number, hi: number): number => (n < lo ? lo : n > hi ? hi : n)

/** Three equal real poles. Starts and ends softly, cannot overshoot, and because the answer is always an
 * average of earlier targets, a camera whose targets are all inside the screen stays inside too. */
function ease(a: Float32Array, seconds: number, rate: number): void {
  const k = 1 - Math.exp(-7.5 / seconds / rate)
  let p = a[0]
  let q = p
  let r = p
  for (let i = 0; i < a.length; i++) {
    p += (a[i] - p) * k
    q += (p - q) * k
    r += (q - r) * k
    a[i] = r
  }
}

export function shrinkFor(size: number): number {
  return 1 - 0.3 * clamp((1 / size - 1) / 0.6, 0, 1)
}

export function motion(project: VideoProject, track: CursorTrack, g: Geometry): Motion {
  const { style, crop } = project
  const duration = Math.max(0.1, project.duration)
  const rate = duration > 900 ? 60 : 120
  const n = Math.ceil(duration * rate) + 2
  const make = (): Float32Array => new Float32Array(n)
  const m: Motion = {
    rate, n, size: make(), cx: make(), cy: make(), sx: make(), sy: make(), full: make(), split: make(), hidden: make(), aside: make(),
    cursor: cursorPath(track, style.cursor.smoothing, style.cursor.hideWhenIdle, n, rate)
  }
  const T = zoomTime[style.zoomSpeed] ?? zoomTime.medium
  camera(project, g, m, T)
  for (const a of [m.size, m.cx, m.cy, m.sx, m.sy]) ease(a, T, rate)

  if (project.camera && style.camera.visible) {
    const ranges = [...project.layouts].sort((a, b) => a.start - b.start)
    const channel: Partial<Record<CameraLayout, Float32Array>> = { fullscreen: m.full, split: m.split, hidden: m.hidden }
    for (const r of ranges) {
      const from = clamp(Math.round(r.start * rate), 0, n)
      const to = clamp(Math.round(r.end * rate), 0, n)
      for (const a of [m.full, m.split, m.hidden]) a.fill(0, from, to)
      channel[r.layout]?.fill(1, from, to)
    }
    for (const a of [m.full, m.split, m.hidden]) ease(a, 0.8, rate)
    aside(crop, g, m, style.camera.shrinkOnZoom)
    ease(m.aside, 0.8, rate)
  }
  return m
}

function camera(project: VideoProject, g: Geometry, m: Motion, T: number): void {
  const { crop } = project
  const { W, H, frame: f, iw, ih } = g
  const { rate, n, cursor } = m
  const zooms = project.zooms.filter((z) => z.end > z.start).sort((a, b) => a.start - b.start)
  const midX = f.x + f.width / 2
  const midY = f.y + f.height / 2
  const baseW = Math.min(1, f.width / iw)
  const baseH = Math.min(1, f.height / ih)
  // When only a part fits, the picture is already enlarged, so a zoom needs less
  const gain = 0.35 + 0.65 * Math.min(baseW, baseH)
  const cropX = (x: number): number => (x - crop.x) / crop.width
  const cropY = (y: number): number => (y - crop.y) / crop.height
  const ahead = Math.round(T * 0.3 * rate)

  let current: ZoomRange | undefined
  let next = 0
  let fx = 0.5
  let fy = 0.5
  if (!cursor.empty) {
    fx = cropX(cursor.x[0])
    fy = cropY(cursor.y[0])
  }
  for (let i = 0; i < n; i++) {
    const t = i / rate
    while (next < zooms.length && zooms[next].start <= t) {
      current = zooms[next++]
      if (current.mode === 'follow' && !cursor.empty) {
        // Aim at the first click straight away
        const { start, end } = current
        const click = cursor.presses.find((p) => p.t >= start - 0.2 && p.t < Math.min(end, start + 2.5))
        const k = Math.min(n - 1, Math.round((start + T * 0.5) * rate))
        fx = cropX(click ? click.x : cursor.x[k])
        fy = cropY(click ? click.y : cursor.y[k])
      }
    }
    if (current && t >= current.end) current = undefined
    const Z = current ? 1 + (Math.max(1, current.scale) - 1) * gain : 1
    const vw = Math.min(f.width, W / Z) / iw
    const vh = Math.min(f.height, H / Z) / ih
    if (current?.mode === 'fixed') {
      fx = cropX(current.x)
      fy = cropY(current.y)
    } else if (!cursor.empty) {
      // The camera rests while the pointer is in the middle part of the view
      const k = Math.min(n - 1, i + ahead)
      const px = clamp(cropX(cursor.x[k]), 0, 1)
      const py = clamp(cropY(cursor.y[k]), 0, 1)
      const dx = vw * 0.24
      const dy = vh * 0.22
      fx = clamp(fx, px - dx, px + dx)
      fy = clamp(fy, py - dy, py + dy)
    }
    fx = clamp(fx, Math.min(0.5, vw / 2), Math.max(0.5, 1 - vw / 2))
    fy = clamp(fy, Math.min(0.5, vh / 2), Math.max(0.5, 1 - vh / 2))
    const sx = clamp(fx, baseW / 2, 1 - baseW / 2)
    const sy = clamp(fy, baseH / 2, 1 - baseH / 2)
    const rx = Math.max(0, (f.width - W / Z) / 2)
    const ry = Math.max(0, (f.height - H / Z) / 2)
    m.size[i] = 1 / Z
    m.sx[i] = sx
    m.sy[i] = sy
    m.cx[i] = clamp(midX + (fx - sx) * iw, midX - rx, midX + rx)
    m.cy[i] = clamp(midY + (fy - sy) * ih, midY - ry, midY + ry)
  }
}

/** The camera picture steps to the other side while the pointer would be under it. */
function aside(crop: VideoProject['crop'], g: Geometry, m: Motion, shrink: boolean): void {
  const { n, rate, cursor } = m
  if (cursor.empty) return
  const c = g.camera
  const view = newView()
  const under = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (cursor.alpha[i] < 0.05 || m.full[i] + m.hidden[i] + m.split[i] > 0.5) continue
    viewAt(g, m.size[i], m.cx[i], m.cy[i], m.sx[i], m.sy[i], m.split[i], view)
    const x = view.x + (((cursor.x[i] - crop.x) / crop.width - view.u) / view.uw) * view.w
    const y = view.y + (((cursor.y[i] - crop.y) / crop.height - view.v) / view.vh) * view.h
    const reach = c.margin + c.size * (shrink ? shrinkFor(m.size[i]) : 1) + 0.03 * g.S
    if ((c.left ? x < reach : x > g.W - reach) && (c.top ? y < reach : y > g.H - reach)) under[i] = 1
  }
  // Short passes are ignored, near ones are joined
  const join = 1.3 * rate
  const runs: [number, number][] = []
  for (let i = 0; i < n; i++) {
    if (!under[i]) continue
    let end = i
    while (end + 1 < n && under[end + 1]) end++
    const last = runs.at(-1)
    if (last && i - last[1] < join) last[1] = end
    else runs.push([i, end])
    i = end
  }
  for (const [from, to] of runs) {
    const clicked = cursor.presses.some((p) => p.t * rate >= from && p.t * rate <= to)
    if (to - from < 0.3 * rate && !clicked) continue
    m.aside.fill(1, Math.max(0, from - Math.round(0.45 * rate)), Math.min(n, to + Math.round(0.2 * rate)))
  }
}
