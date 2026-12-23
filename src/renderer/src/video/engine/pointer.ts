import type { VideoStyle } from '@shared/types'
import type { CursorPath } from './cursorpath'
import { type Ctx, type Layer, layer } from './paint'

/** The arrow, 1 high, with its point at 0,0: a folded dart with soft corners. */
const outline: [number, number][] = [[0, 0], [0.13, 0.93], [0.335, 0.645], [0.685, 0.6]]
let arrow: Path2D | undefined

function arrowPath(): Path2D {
  if (arrow) return arrow
  const p = new Path2D()
  const n = outline.length
  const round = [0.035, 0.06, 0.05, 0.06]
  for (let i = 0; i < n; i++) {
    const [ax, ay] = outline[(i + n - 1) % n]
    const [bx, by] = outline[i]
    const [cx, cy] = outline[(i + 1) % n]
    const la = Math.hypot(ax - bx, ay - by)
    const lc = Math.hypot(cx - bx, cy - by)
    const r = round[i] * 1.6
    const sx = bx + ((ax - bx) / la) * r
    const sy = by + ((ay - by) / la) * r
    if (i === 0) p.moveTo(sx, sy)
    else p.lineTo(sx, sy)
    p.quadraticCurveTo(bx, by, bx + ((cx - bx) / lc) * r, by + ((cy - by) / lc) * r)
  }
  p.closePath()
  arrow = p
  return p
}

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n)

/** 0..1: how far the button is down at t */
export function pressAt(presses: CursorPath['presses'], t: number): number {
  let most = 0
  for (let i = after(presses, t + 0.06) - 1; i >= 0 && i > after(presses, t + 0.06) - 4; i--) {
    const p = presses[i]
    const down = clamp01((t - p.t + 0.06) / 0.09)
    const up = 1 - clamp01((t - p.up) / 0.22)
    most = Math.max(most, down * down * (3 - 2 * down) * up * up * (3 - 2 * up))
  }
  return most
}

/** Number of presses at or before t */
function after(presses: CursorPath['presses'], t: number): number {
  let lo = 0
  let hi = presses.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (presses[mid].t <= t) lo = mid + 1
    else hi = mid
  }
  return lo
}

export class Pointer {
  private soft?: Layer
  private scratch?: Layer

  constructor(private style: VideoStyle['cursor']) {}

  /** xs, ys: where the point is during this frame; more than one when it moves fast */
  draw(ctx: Ctx, xs: Float32Array, ys: Float32Array, count: number, height: number, press: number, alpha: number): void {
    if (alpha <= 0.004 || height < 1) return
    const h = height * (1 - 0.14 * press)
    if (count <= 1) {
      ctx.globalAlpha = alpha
      this.shape(ctx, xs[0], ys[0], h, press)
      ctx.globalAlpha = 1
      return
    }
    // Average of all places, made on a small canvas so that see-through edges add up right
    let x0 = Infinity
    let y0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    for (let i = 0; i < count; i++) {
      x0 = Math.min(x0, xs[i])
      y0 = Math.min(y0, ys[i])
      x1 = Math.max(x1, xs[i])
      y1 = Math.max(y1, ys[i])
    }
    const pad = Math.ceil(h * 1.3)
    x0 = Math.floor(x0) - pad
    y0 = Math.floor(y0) - pad
    const w = Math.ceil(x1) + pad - x0
    const hh = Math.ceil(y1) + pad - y0
    if (!this.scratch || this.scratch.canvas.width < w || this.scratch.canvas.height < hh) {
      this.scratch = layer(Math.max(w, this.scratch?.canvas.width ?? 0), Math.max(hh, this.scratch?.canvas.height ?? 0))
    }
    const s = this.scratch.ctx
    s.globalCompositeOperation = 'source-over'
    s.clearRect(0, 0, w, hh)
    s.globalCompositeOperation = 'lighter'
    // One shape per place; the arrow is two layers, so each place is drawn from a ready picture
    const sprite = this.sprite(h, press)
    s.globalAlpha = 1 / count
    for (let i = 0; i < count; i++) s.drawImage(sprite.canvas, xs[i] - x0 - pad, ys[i] - y0 - pad)
    s.globalAlpha = 1
    ctx.globalAlpha = alpha
    ctx.drawImage(this.scratch.canvas, 0, 0, w, hh, x0, y0, w, hh)
    ctx.globalAlpha = 1
  }

  private stamp?: Layer
  private sprite(h: number, press: number): Layer {
    const pad = Math.ceil(h * 1.3)
    const size = pad * 2
    if (!this.stamp || this.stamp.canvas.width < size) this.stamp = layer(size, size)
    this.stamp.ctx.clearRect(0, 0, this.stamp.canvas.width, this.stamp.canvas.height)
    this.shape(this.stamp.ctx, pad, pad, h, press)
    return this.stamp
  }

  private shape(ctx: Ctx, x: number, y: number, h: number, press: number): void {
    if (this.style.style === 'touch') {
      const r = h * 0.62
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.fillStyle = `rgba(28,30,40,${0.3 + 0.2 * press})`
      ctx.fill()
      ctx.beginPath()
      ctx.arc(x, y, r * 0.9, 0, Math.PI * 2)
      ctx.lineWidth = r * 0.13
      ctx.strokeStyle = 'rgba(255,255,255,.95)'
      ctx.stroke()
      return
    }
    const dark = this.style.style === 'dark'
    const soft = this.softShadow()
    const u = h / 100
    ctx.drawImage(soft.canvas, x - 40 * u, y - 40 * u, soft.canvas.width * u, soft.canvas.height * u)
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(h, h)
    const path = arrowPath()
    ctx.lineJoin = 'round'
    ctx.lineWidth = 0.13
    ctx.strokeStyle = dark ? '#fff' : '#15161b'
    ctx.stroke(path)
    ctx.fillStyle = dark ? '#15161b' : '#fff'
    ctx.fill(path)
    ctx.restore()
  }

  private softShadow(): Layer {
    if (this.soft) return this.soft
    const l = layer(170, 200)
    l.ctx.shadowColor = 'rgba(0,0,10,.45)'
    l.ctx.shadowBlur = 16
    l.ctx.shadowOffsetX = 402
    l.ctx.shadowOffsetY = 7
    l.ctx.translate(40 - 400, 40)
    l.ctx.scale(100, 100)
    l.ctx.lineWidth = 0.1
    l.ctx.stroke(arrowPath())
    l.ctx.fill(arrowPath())
    this.soft = l
    return l
  }
}

export function clickEffects(
  ctx: Ctx, kind: 'ripple' | 'circle', presses: CursorPath['presses'], t: number, height: number, place: (x: number, y: number) => void, at: { x: number; y: number }
): void {
  const life = 0.6
  for (let i = after(presses, t) - 1; i >= 0; i--) {
    const p = presses[i]
    const held = kind === 'circle' ? Math.max(p.t, p.up - 0.1) : p.t
    if (t - p.t > 30) break
    const age = (t - held) / life
    if (age > 1) {
      if (kind === 'ripple') break
      continue
    }
    place(p.x, p.y)
    if (kind === 'ripple') {
      const out = 1 - (1 - age) ** 3
      const r = height * (0.25 + 1.35 * out)
      const a = (1 - age) ** 1.5
      ctx.beginPath()
      ctx.arc(at.x, at.y, r, 0, Math.PI * 2)
      ctx.fillStyle = `rgba(92,120,255,${0.2 * a})`
      ctx.fill()
      ctx.lineWidth = height * 0.15 * (1 - 0.7 * out)
      ctx.strokeStyle = `rgba(24,28,60,${0.22 * a})`
      ctx.stroke()
      ctx.lineWidth = height * 0.09 * (1 - 0.7 * out)
      ctx.strokeStyle = `rgba(255,255,255,${0.95 * a})`
      ctx.stroke()
    } else {
      const grow = 1 - (1 - clamp01((t - p.t) / 0.16)) ** 3
      const fade = 1 - clamp01(age)
      ctx.beginPath()
      ctx.arc(at.x, at.y, height * (0.5 + 0.5 * grow + 0.15 * (1 - fade)), 0, Math.PI * 2)
      ctx.fillStyle = `rgba(92,120,255,${0.3 * grow * fade})`
      ctx.fill()
      ctx.lineWidth = height * 0.05
      ctx.strokeStyle = `rgba(255,255,255,${0.7 * grow * fade})`
      ctx.stroke()
    }
  }
}
