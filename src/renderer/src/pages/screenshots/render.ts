import type { VideoProject } from '@shared/types'
import { background, drawShadow, fonts, layer, shadow, type Ctx } from '@/video/engine/paint'
import { boxOf, layoutOf, type Mark, type ShotEdit } from './edit'

/** Pixels of the original per unit of line width and text size */
export const unitOf = (m: Mark, scale: number): number => Math.max(1, scale) * [0.7, 1, 1.7][m.size - 1]
export const lineOf = (m: Mark, scale: number): number => 4 * unitOf(m, scale)
export const textSize = (m: Mark, scale: number): number => 22 * unitOf(m, scale)
export const stepRadius = (m: Mark, scale: number): number => 15 * unitOf(m, scale)
const bright = (hex: string): boolean => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return r * 0.299 + g * 0.587 + b * 0.114 > 165
}
/** Black or white, whichever is readable on the colour */
export const onColor = (hex: string): string => (bright(hex) ? '#1a1a1a' : '#ffffff')

export function textBox(m: Mark, scale: number): { width: number; height: number } {
  const ctx = layer(1, 1).ctx
  const size = textSize(m, scale)
  ctx.font = `600 ${size}px ${fonts}`
  const lines = (m.text ?? '').split('\n')
  return { width: Math.max(size, ...lines.map((l) => ctx.measureText(l).width)), height: lines.length * size * 1.25 }
}

/**
 * Replaces the pixels with the average colour of a few large, coarsely rounded cells, softly joined.
 * Only those averages are drawn, so nothing of the text under it is left to bring back.
 */
function blur(ctx: Ctx, m: Mark, k: number, ox: number, oy: number, scale: number): void {
  const b = boxOf(m.points)
  const [W, H] = [ctx.canvas.width, ctx.canvas.height]
  // Outwards to whole pixels, so that no edge of the hidden part shows through
  const left = Math.max(0, Math.floor((b.x - ox) * k))
  const top = Math.max(0, Math.floor((b.y - oy) * k))
  const w = Math.min(W, Math.ceil((b.x + b.width - ox) * k)) - left
  const h = Math.min(H, Math.ceil((b.y + b.height - oy) * k)) - top
  if (w < 1 || h < 1) return
  const cell = Math.max(14 * Math.max(1, scale), Math.min(b.width, b.height) / 3) * k
  const cols = Math.max(1, Math.min(w, Math.round(w / cell)))
  const rows = Math.max(1, Math.min(h, Math.round(h / cell)))
  const { data } = ctx.getImageData(left, top, w, h)
  const small = layer(cols, rows)
  const out = small.ctx.createImageData(cols, rows)
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const [x0, x1, y0, y1] = [Math.floor((c * w) / cols), Math.floor(((c + 1) * w) / cols), Math.floor((r * h) / rows), Math.floor(((r + 1) * h) / rows)]
    const sum = [0, 0, 0]
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let i = 0; i < 3; i++) sum[i] += data[(y * w + x) * 4 + i]
    const n = (x1 - x0) * (y1 - y0)
    for (let i = 0; i < 3; i++) out.data[(r * cols + c) * 4 + i] = Math.min(255, Math.round(sum[i] / n / 16) * 16)
    out.data[(r * cols + c) * 4 + 3] = 255
  }
  small.ctx.putImageData(out, 0, 0)
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.beginPath()
  ctx.rect(left, top, w, h)
  ctx.clip()
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  // First without smoothing: then even a soft edge has nothing of the original under it.
  ctx.fillStyle = `rgb(${[...out.data.slice(0, 3)].join(' ')})`
  ctx.fillRect(left, top, w, h)
  ctx.drawImage(small.canvas, left, top, w, h)
  ctx.restore()
}

function drawMark(ctx: Ctx, m: Mark, step: number, scale: number): void {
  const width = lineOf(m, scale)
  const [a, b] = [m.points[0], m.points[1] ?? m.points[0]]
  ctx.strokeStyle = ctx.fillStyle = m.color
  ctx.lineWidth = width
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.beginPath()
  if (m.kind === 'line') {
    ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke()
  } else if (m.kind === 'arrow') {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    const head = Math.min(width * 5, length * 0.6)
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
    const at = (back: number, side: number): [number, number] => [b[0] - Math.cos(angle) * back - Math.sin(angle) * side, b[1] - Math.sin(angle) * back + Math.cos(angle) * side]
    ctx.moveTo(...a); ctx.lineTo(...at(head * 0.8, 0)); ctx.stroke()
    ctx.lineWidth = width * 0.6
    ctx.beginPath()
    ctx.moveTo(...at(width * 0.3, 0)); ctx.lineTo(...at(head, head * 0.5)); ctx.lineTo(...at(head * 0.8, 0)); ctx.lineTo(...at(head, -head * 0.5)); ctx.closePath()
    ctx.fill(); ctx.stroke()
  } else if (m.kind === 'box') {
    const r = boxOf(m.points)
    ctx.roundRect(r.x, r.y, r.width, r.height, Math.min(width * 1.5, r.width / 2, r.height / 2)); ctx.stroke()
  } else if (m.kind === 'highlight') {
    const r = boxOf(m.points)
    ctx.globalCompositeOperation = 'multiply'
    ctx.globalAlpha = 0.45
    ctx.fillRect(r.x, r.y, r.width, r.height)
    // Multiplying alone can't be seen on a dark picture.
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 0.16
    ctx.fillRect(r.x, r.y, r.width, r.height)
    ctx.globalAlpha = 1
  } else if (m.kind === 'pen') {
    ctx.moveTo(...a)
    if (m.points.length < 3) ctx.lineTo(b[0] + 0.01, b[1])
    for (let i = 1; i < m.points.length - 1; i++) {
      const [p, q] = [m.points[i], m.points[i + 1]]
      ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2)
    }
    if (m.points.length >= 3) ctx.lineTo(...m.points.at(-1)!)
    ctx.stroke()
  } else if (m.kind === 'step') {
    const r = stepRadius(m, scale)
    ctx.arc(a[0], a[1], r, 0, Math.PI * 2); ctx.fill()
    ctx.strokeStyle = ctx.fillStyle = onColor(m.color)
    ctx.lineWidth = r * 0.13
    ctx.stroke()
    ctx.font = `650 ${r * (step > 9 ? 0.95 : 1.15)}px ${fonts}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    const t = ctx.measureText(String(step))
    ctx.fillText(String(step), a[0], a[1] + (t.actualBoundingBoxAscent - t.actualBoundingBoxDescent) / 2)
  } else if (m.kind === 'text') {
    const size = textSize(m, scale)
    ctx.font = `600 ${size}px ${fonts}`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    // A thin edge keeps it readable on any picture.
    ctx.strokeStyle = onColor(m.color)
    ctx.lineWidth = size * 0.16
    ;(m.text ?? '').split('\n').forEach((l, i) => {
      const y = a[1] + (i + 0.5) * size * 1.25
      ctx.strokeText(l, a[0], y)
      ctx.fillText(l, a[0], y)
    })
  }
}

export interface RenderOptions {
  /** Pixels of the screen per point, for line widths */
  scale: number
  /** Size of the result; 1 = full */
  k?: number
  /** This text is being typed and shown by the page */
  without?: string | null
}

/** The finished picture. The editor, the copy and the saved file all come from here. */
export function render(image: ImageBitmap, edit: ShotEdit, { scale, k = 1, without }: RenderOptions): OffscreenCanvas {
  const at = layoutOf(edit, image.width, image.height)
  const { crop } = at
  const shot = layer(Math.round(crop.width * k), Math.round(crop.height * k))
  const ctx = shot.ctx
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, shot.canvas.width, shot.canvas.height)
  let step = 0
  for (const m of edit.marks) {
    if (m.kind === 'step') step++
    if (m.id === without) continue
    if (m.kind === 'blur') blur(ctx, m, k, crop.x, crop.y, scale)
    else {
      ctx.save()
      ctx.setTransform(k, 0, 0, k, -crop.x * k, -crop.y * k)
      drawMark(ctx, m, step, scale)
      ctx.restore()
    }
  }
  const { look } = edit
  if (!look.background) return shot.canvas
  const [W, H] = [Math.round(at.width * k), Math.round(at.height * k)]
  const canvas = background({ style: { background: { type: 'gradient', id: look.background } } } as VideoProject, W, H)
  const out = canvas.getContext('2d')!
  const [x, y, w, h] = [Math.round(at.x * k), Math.round(at.y * k), shot.canvas.width, shot.canvas.height]
  const S = Math.min(w, h)
  if (look.shadow > 0) drawShadow(out, shadow(w, h, look.radius * S, S, look.shadow), x, y, w, h, 1)
  out.save()
  out.beginPath()
  out.roundRect(x, y, w, h, look.radius * S)
  out.clip()
  out.drawImage(shot.canvas, x, y)
  out.restore()
  return canvas
}

export async function encode(canvas: OffscreenCanvas, format: 'png' | 'jpg' | 'webp'): Promise<Uint8Array> {
  let from = canvas
  if (format === 'jpg') {
    // JPEG has no see-through parts; they would turn black.
    const flat = layer(canvas.width, canvas.height)
    flat.ctx.fillStyle = '#ffffff'
    flat.ctx.fillRect(0, 0, canvas.width, canvas.height)
    flat.ctx.drawImage(canvas, 0, 0)
    from = flat.canvas
  }
  const type = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }[format]
  const blob = await from.convertToBlob({ type, quality: 0.94 })
  if (blob.type !== type) throw new Error('This computer could not write that kind of picture.')
  return new Uint8Array(await blob.arrayBuffer())
}

export const decode = (png: Uint8Array): Promise<ImageBitmap> => createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }))
export async function thumbnail(image: ImageBitmap, edit: ShotEdit, scale: number): Promise<Uint8Array> {
  const { width, height } = layoutOf(edit, image.width, image.height)
  return encode(render(image, edit, { scale, k: Math.min(1, 640 / width, 640 / height) }), 'jpg')
}
