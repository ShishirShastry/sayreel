import type { Rect, VideoProject } from '@shared/types'
import { gradients } from './gradients'

export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
export interface Layer {
  canvas: OffscreenCanvas
  ctx: OffscreenCanvasRenderingContext2D
}

export const fonts =
  "Inter, 'Segoe UI Variable Text', 'Segoe UI', -apple-system, BlinkMacSystemFont, system-ui, Ubuntu, Cantarell, 'Noto Sans', " +
  "'Hiragino Sans', 'PingFang SC', 'Yu Gothic UI', 'Microsoft YaHei UI', 'Malgun Gothic', 'Apple SD Gothic Neo', " +
  "'Noto Sans CJK JP', 'Noto Sans CJK SC', 'Noto Sans JP', 'Noto Sans SC', 'Noto Sans KR', IPAPGothic, 'Noto Sans Arabic', 'Noto Sans Hebrew', " +
  "'Nirmala UI', 'Kohinoor Devanagari', 'Noto Sans Devanagari', 'Leelawadee UI', Thonburi, 'Noto Sans Thai', 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif"

export function layer(width: number, height: number): Layer {
  const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.ceil(height)))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This computer could not draw the video.')
  return { canvas, ctx }
}

type Sized = { displayWidth?: number; displayHeight?: number; videoWidth?: number; videoHeight?: number; naturalWidth?: number; naturalHeight?: number; width?: number; height?: number }
export const widthOf = (image: CanvasImageSource): number => {
  const i = image as Sized
  return i.displayWidth ?? i.videoWidth ?? i.naturalWidth ?? (typeof i.width === 'number' ? i.width : 0)
}
export const heightOf = (image: CanvasImageSource): number => {
  const i = image as Sized
  return i.displayHeight ?? i.videoHeight ?? i.naturalHeight ?? (typeof i.height === 'number' ? i.height : 0)
}

/** Draws the middle of a picture so that it fills the space */
export function cover(ctx: Ctx, image: CanvasImageSource, x: number, y: number, w: number, h: number): void {
  const iw = widthOf(image)
  const ih = heightOf(image)
  if (!iw || !ih || w <= 0 || h <= 0) return
  const k = Math.min(iw / w, ih / h)
  ctx.drawImage(image, (iw - w * k) / 2, (ih - h * k) / 2, w * k, h * k, x, y, w, h)
}

function paintGradient(ctx: Ctx, id: string, W: number, H: number): void {
  const g = gradients.find((x) => x.id === id) ?? gradients[0]
  const a = (g.angle * Math.PI) / 180
  const len = (Math.abs(W * Math.sin(a)) + Math.abs(H * Math.cos(a))) / 2
  const dx = Math.sin(a) * len
  const dy = -Math.cos(a) * len
  const base = ctx.createLinearGradient(W / 2 - dx, H / 2 - dy, W / 2 + dx, H / 2 + dy)
  for (const [at, c] of g.stops) base.addColorStop(at, c)
  ctx.fillStyle = base
  ctx.fillRect(0, 0, W, H)
  for (const s of g.glows) {
    ctx.save()
    ctx.translate(s.x * W, s.y * H)
    ctx.scale(s.rx * W, s.ry * H)
    const r = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    const c = s.color.join(',')
    r.addColorStop(0, `rgba(${c},${s.alpha})`)
    r.addColorStop(0.45, `rgba(${c},${s.alpha * 0.45})`)
    r.addColorStop(1, `rgba(${c},0)`)
    ctx.fillStyle = r
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }
  dither(ctx, W, H)
}

/** A trace of fixed noise, so that soft colours don't show as bands after compression */
function dither(ctx: Ctx, W: number, H: number): void {
  const tile = layer(128, 128)
  const data = tile.ctx.createImageData(128, 128)
  let seed = 7
  for (let i = 0; i < data.data.length; i += 4) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    const v = (seed >> 16) & 1 ? 255 : 0
    data.data[i] = data.data[i + 1] = data.data[i + 2] = v
    data.data[i + 3] = (seed >> 18) & 3
  }
  tile.ctx.putImageData(data, 0, 0)
  const pattern = ctx.createPattern(tile.canvas, 'repeat')
  if (!pattern) return
  ctx.fillStyle = pattern
  ctx.fillRect(0, 0, W, H)
}

/** Three box blurs come close to a Gaussian blur with this deviation. Edges repeat. */
export function softenPicture(data: Uint8ClampedArray, width: number, height: number, sigma: number): void {
  const radius = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2))
  const line = new Float32Array(Math.max(width, height))
  const pass = (start: number, step: number, n: number): void => {
    for (let i = 0; i < n; i++) line[i] = data[start + i * step]
    let sum = line[0] * (radius + 1)
    for (let i = 1; i <= radius; i++) sum += line[Math.min(n - 1, i)]
    for (let i = 0; i < n; i++) {
      data[start + i * step] = sum / (2 * radius + 1)
      sum += line[Math.min(n - 1, i + radius + 1)] - line[Math.max(0, i - radius)]
    }
  }
  for (let round = 0; round < 3; round++) {
    for (let c = 0; c < 3; c++) {
      for (let y = 0; y < height; y++) pass(y * width * 4 + c, 4, width)
      for (let x = 0; x < width; x++) pass(x * 4 + c, width * 4, height)
    }
  }
}

export function background(project: VideoProject, W: number, H: number, image?: CanvasImageSource): OffscreenCanvas {
  const { canvas, ctx } = layer(W, H)
  const bg = project.style.background
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, W, H)
  if (bg.type === 'color') {
    ctx.fillStyle = bg.color
    ctx.fillRect(0, 0, W, H)
  } else if (bg.type === 'gradient') {
    paintGradient(ctx, bg.id, W, H)
  } else if (bg.type === 'image') {
    if (image && widthOf(image)) {
      // blur: 0..1, or pixels of a 1080 picture when larger
      const amount = Math.max(0, bg.blur <= 1 ? bg.blur * 48 : bg.blur) * (Math.min(W, H) / 1080)
      ctx.imageSmoothingQuality = 'high'
      if (amount >= 0.5) {
        const m = amount * 2.5
        if ('filter' in (ctx as object)) {
          ctx.filter = `blur(${amount}px)`
          cover(ctx, image, -m, -m, W + 2 * m, H + 2 * m)
          ctx.filter = 'none'
        } else {
          // WebKit has no filters here. The picture is blurred small, which looks the same and is quick.
          const k = Math.min(1, 4 / amount)
          const small = layer(Math.max(1, Math.round(W * k)), Math.max(1, Math.round(H * k)))
          cover(small.ctx, image, -m * k, -m * k, (W + 2 * m) * k, (H + 2 * m) * k)
          const picture = small.ctx.getImageData(0, 0, small.canvas.width, small.canvas.height)
          softenPicture(picture.data, picture.width, picture.height, amount * k)
          small.ctx.putImageData(picture, 0, 0)
          ctx.drawImage(small.canvas, 0, 0, W, H)
        }
      } else cover(ctx, image, 0, 0, W, H)
    } else {
      ctx.fillStyle = '#23252b'
      ctx.fillRect(0, 0, W, H)
    }
  }
  return canvas
}

export interface Shadow {
  canvas: OffscreenCanvas
  /** Space around the shape, as a part of its width and height */
  mx: number
  my: number
}

/** A soft shadow for a shape of this size, drawn once at half size */
export function shadow(w: number, h: number, radius: number, S: number, strength: number): Shadow {
  const k = 0.5
  const m = 0.15 * S
  const { canvas, ctx } = layer((w + 2 * m) * k, (h + 2 * m) * k)
  const away = canvas.width * 2
  ctx.fillStyle = '#000'
  const cast = (blur: number, drop: number, alpha: number, shrink: number): void => {
    ctx.shadowColor = `rgba(8,8,24,${alpha * strength})`
    ctx.shadowBlur = blur * S * k
    ctx.shadowOffsetX = away
    ctx.shadowOffsetY = drop * S * k
    ctx.beginPath()
    ctx.roundRect((m + shrink) * k - away, (m + shrink) * k, (w - 2 * shrink) * k, (h - 2 * shrink) * k, radius * k)
    ctx.fill()
  }
  cast(0.11, 0.035, 0.55, 0.012 * S)
  cast(0.035, 0.01, 0.3, 0)
  cast(0.005, 0.001, 0.35, 0)
  return { canvas, mx: m / w, my: m / h }
}

export function drawShadow(ctx: Ctx, s: Shadow, x: number, y: number, w: number, h: number, alpha: number): void {
  if (alpha <= 0.003) return
  ctx.globalAlpha = alpha
  ctx.drawImage(s.canvas, x - w * s.mx, y - h * s.my, w * (1 + 2 * s.mx), h * (1 + 2 * s.my))
  ctx.globalAlpha = 1
}

export function mix(a: Rect, b: Rect, k: number, out: Rect): void {
  out.x += (b.x - a.x) * k
  out.y += (b.y - a.y) * k
  out.width += (b.width - a.width) * k
  out.height += (b.height - a.height) * k
}
