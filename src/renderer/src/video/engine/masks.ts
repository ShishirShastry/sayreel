import type { MaskRange, VideoProject } from '@shared/types'
import type { View } from './geometry'
import { type Ctx, type Layer, heightOf, layer, widthOf } from './paint'

/** The picture shown at t can be from a moment before or after, so covers start early and end late. */
const SLACK = 0.08

/** Hides parts of the recording. The covered pixels are averaged to a few large cells in a copy of the picture,
 * and only that copy is used from then on, so nothing of the original can shine through. */
export class Covers {
  private copy?: Layer
  private mid?: Layer
  private small?: Layer
  private masks: MaskRange[]

  constructor(project: VideoProject, private maxWidth: number) {
    this.masks = project.masks.filter((m) => m.kind === 'blur' && m.rect.width > 0 && m.rect.height > 0)
  }

  apply(image: CanvasImageSource, t: number): CanvasImageSource {
    let any = false
    for (const m of this.masks) any ||= t >= m.start - SLACK && t <= m.end + SLACK
    const iw = widthOf(image)
    const ih = heightOf(image)
    if (!any || !iw || !ih) return image
    const k = Math.min(1, this.maxWidth / iw)
    const W = Math.round(iw * k)
    const H = Math.round(ih * k)
    if (this.copy?.canvas.width !== W || this.copy.canvas.height !== H) this.copy = layer(W, H)
    this.mid ??= layer(512, 512)
    this.small ??= layer(64, 64)
    const out = this.copy.ctx
    const mid = this.mid
    const small = this.small
    out.globalCompositeOperation = 'copy'
    out.imageSmoothingQuality = 'medium'
    out.drawImage(image, 0, 0, W, H)
    out.globalCompositeOperation = 'source-over'
    mid.ctx.globalCompositeOperation = small.ctx.globalCompositeOperation = 'copy'
    mid.ctx.imageSmoothingQuality = small.ctx.imageSmoothingQuality = 'medium'
    for (const m of this.masks) {
      if (t < m.start - SLACK || t > m.end + SLACK) continue
      const x0 = Math.max(0, Math.floor((m.rect.x - 0.002) * W))
      const y0 = Math.max(0, Math.floor((m.rect.y - 0.002) * H))
      const x1 = Math.min(W, Math.ceil((m.rect.x + m.rect.width + 0.002) * W))
      const y1 = Math.min(H, Math.ceil((m.rect.y + m.rect.height + 0.002) * H))
      const w = x1 - x0
      const h = y1 - y0
      if (w <= 0 || h <= 0) continue
      // A cell is taller than a line of normal text, and larger still for large areas
      const cell = Math.max(0.034 * Math.min(W, H), Math.min(w, h) / 7)
      const nx = Math.min(64, Math.max(2, Math.round(w / cell)))
      const ny = Math.min(64, Math.max(2, Math.round(h / cell)))
      const mw = Math.min(512, nx * 8, w)
      const mh = Math.min(512, ny * 8, h)
      mid.ctx.drawImage(image, x0 / k, y0 / k, w / k, h / k, 0, 0, mw, mh)
      small.ctx.drawImage(mid.canvas, 0, 0, mw, mh, 0, 0, nx, ny)
      // Back up in two steps, which gives soft cells instead of hard squares
      mid.ctx.drawImage(small.canvas, 0, 0, nx, ny, 0, 0, nx * 8, ny * 8)
      out.drawImage(mid.canvas, 0, 0, nx * 8, ny * 8, x0, y0, w, h)
    }
    return this.copy.canvas
  }
}

/** Dims everything in the recording except the highlighted parts */
export function drawHighlights(ctx: Ctx, project: VideoProject, t: number, view: View, radius: number): void {
  let level = 0
  for (const m of project.masks) level = Math.max(level, m.kind === 'highlight' ? strength(m, t) : 0)
  if (level <= 0) return
  const { crop } = project
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(view.x, view.y, view.w, view.h, radius)
  ctx.clip()
  for (const m of project.masks) {
    if (m.kind !== 'highlight' || strength(m, t) <= 0) continue
    const x = view.x + (((m.rect.x - crop.x) / crop.width - view.u) / view.uw) * view.w
    const y = view.y + (((m.rect.y - crop.y) / crop.height - view.v) / view.vh) * view.h
    const w = (m.rect.width / crop.width / view.uw) * view.w
    const h = (m.rect.height / crop.height / view.vh) * view.h
    ctx.beginPath()
    ctx.rect(view.x - 2, view.y - 2, view.w + 4, view.h + 4)
    ctx.roundRect(x, y, w, h, Math.min(w, h, view.h * 0.09) * 0.2)
    ctx.clip('evenodd')
  }
  ctx.fillStyle = `rgba(8,9,16,${0.58 * level})`
  ctx.fillRect(view.x - 1, view.y - 1, view.w + 2, view.h + 2)
  ctx.restore()
}

function strength(m: MaskRange, t: number): number {
  const k = Math.min(1, Math.max(0, Math.min((t - m.start) / 0.3, (m.end - t) / 0.3)))
  return k * k * (3 - 2 * k)
}
