import type { CursorTrack, Rect, VideoProject } from '@shared/types'
import { type View, geometry, newView, viewAt } from './geometry'
import type { Compositor, FrameInput } from './index'
import { Captions, KeyCaps } from './labels'
import { Covers, drawHighlights } from './masks'
import { type Motion, motion, shrinkFor } from './motion'
import { type Ctx, type Layer, type Shadow, background, cover, drawShadow, heightOf, layer, mix, shadow, widthOf } from './paint'
import { Pointer, clickEffects, pressAt } from './pointer'

const clamp = (n: number, lo: number, hi: number): number => (n < lo ? lo : n > hi ? hi : n)
/** Longest exposure, seconds, at full motion blur */
const SHUTTER = 0.03
const MAX_COPIES = 8
const MAX_BLUR = 8

export function createCompositor(project: VideoProject, cursor: CursorTrack, size: { width: number; height: number }): Compositor {
  const { style, crop } = project
  const { width: W, height: H } = size
  const g = geometry(project, W, H)
  const { S } = g
  const m: Motion = motion(project, cursor, g)
  const shutter = clamp(style.motionBlur, 0, 1) * SHUTTER
  const plain = style.background.type === 'none'

  let maxZoom = 1
  for (const s of m.size) maxZoom = Math.max(maxZoom, 1 / s)
  const covers = new Covers(project, Math.ceil((g.iw * maxZoom) / crop.width))
  const pointer = new Pointer(style.cursor)
  const caps = style.keys.visible ? new KeyCaps(cursor.keys, S) : null
  const hasCamera = !!project.camera && style.camera.visible
  const cameraSize = g.camera.size
  const cameraRadius = style.camera.shape === 'circle' ? 0.5 : style.camera.shape === 'rounded' ? 0.2 : 0.045

  // Captions keep clear of the camera picture: centred in wide videos, in the space beside it in others
  const wide = W > H * 1.2
  const captionsTop = style.captions.position === 'top'
  const beside = hasCamera && g.camera.top === captionsTop ? cameraSize + g.camera.margin : 0
  const captionShift = wide || !beside ? 0 : (g.camera.left ? beside : -beside) / 2
  const room = wide ? Math.min(W * 0.72, W - 2 * (beside + g.camera.margin)) : (W - beside) * 0.9
  const captions = style.captions.visible && project.transcript?.segments.length
    ? new Captions(project.transcript, style.captions, S, Math.max(W * 0.4, room) - S * 0.06)
    : null
  const captionInset = S * 0.05

  // Made on first use, then kept
  let back: OffscreenCanvas | undefined
  let backImage: CanvasImageSource | undefined
  let frameShadow: Shadow | undefined
  let overlayShadow: Shadow | undefined
  let splitShadow: Shadow | undefined
  let still: Layer | undefined
  let stillOf = { time: NaN, x0: 0, y0: 0, x1: 0, y1: 0 }
  let nook: Layer | undefined

  const view = newView()
  const probe = newView()
  /** Where the recording is at each moment of the exposure */
  const passes = Array.from({ length: MAX_BLUR }, newView)
  const xs = new Float32Array(MAX_COPIES)
  const ys = new Float32Array(MAX_COPIES)
  const spot = { x: 0, y: 0 }
  const box: Rect = { x: 0, y: 0, width: 0, height: 0 }
  const home: Rect = { x: 0, y: 0, width: 0, height: 0 }
  const whole: Rect = { x: 0, y: 0, width: W, height: H }

  const at = (a: Float32Array, t: number): number => {
    const i = clamp(t * m.rate, 0, m.n - 1)
    const k = Math.min(m.n - 2, Math.floor(i))
    return a[k] + (a[k + 1] - a[k]) * (i - k)
  }
  const lookAt = (t: number, out: View): View =>
    viewAt(g, at(m.size, t), at(m.cx, t), at(m.cy, t), at(m.sx, t), at(m.sy, t), hasCamera ? at(m.split, t) : 0, out)
  /** Place of a point of the recording (0..1) in the finished picture */
  const place = (v: View, x: number, y: number): void => {
    spot.x = v.x + (((x - crop.x) / crop.width - v.u) / v.uw) * v.w
    spot.y = v.y + (((y - crop.y) / crop.height - v.v) / v.vh) * v.h
  }
  const placeInView = (x: number, y: number): void => place(view, x, y)

  /** Which part of the recording shows, in its own pixels, and where it goes. Only the part inside the picture. */
  function parts(image: CanvasImageSource, v: View): [number, number, number, number, number, number, number, number] | null {
    const x0 = Math.max(0, v.x)
    const y0 = Math.max(0, v.y)
    const x1 = Math.min(W, v.x + v.w)
    const y1 = Math.min(H, v.y + v.h)
    if (x1 <= x0 || y1 <= y0) return null
    const iw = widthOf(image)
    const ih = heightOf(image)
    const ku = v.uw / v.w
    const kv = v.vh / v.h
    return [
      (crop.x + (v.u + (x0 - v.x) * ku) * crop.width) * iw,
      (crop.y + (v.v + (y0 - v.y) * kv) * crop.height) * ih,
      (x1 - x0) * ku * crop.width * iw,
      (y1 - y0) * kv * crop.height * ih,
      x0, y0, x1 - x0, y1 - y0
    ]
  }

  /** A video picture is turned into plain colours each time it is drawn. Once is enough for all passes of a blur. */
  function converted(image: CanvasImageSource, copies: number): CanvasImageSource {
    const iw = widthOf(image)
    const ih = heightOf(image)
    let [x0, y0, x1, y1] = [iw, ih, 0, 0]
    for (let i = 0; i < copies; i++) {
      const p = parts(image, passes[i])
      if (!p) continue
      x0 = Math.min(x0, p[0])
      y0 = Math.min(y0, p[1])
      x1 = Math.max(x1, p[0] + p[2])
      y1 = Math.max(y1, p[1] + p[3])
    }
    x0 = Math.max(0, Math.floor(x0) - 2)
    y0 = Math.max(0, Math.floor(y0) - 2)
    x1 = Math.min(iw, Math.ceil(x1) + 2)
    y1 = Math.min(ih, Math.ceil(y1) + 2)
    if (x1 <= x0 || y1 <= y0) return image
    // The same recorded picture is often shown more than once
    const time = typeof VideoFrame !== 'undefined' && image instanceof VideoFrame ? image.timestamp : NaN
    if (still && time === stillOf.time && x0 >= stillOf.x0 && y0 >= stillOf.y0 && x1 <= stillOf.x1 && y1 <= stillOf.y1) return still.canvas
    stillOf = { time, x0, y0, x1, y1 }
    if (still?.canvas.width !== iw || still.canvas.height !== ih) still = layer(iw, ih)
    still.ctx.drawImage(image, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0)
    return still.canvas
  }

  /** The average of all passes */
  function drawPasses(ctx: Ctx, image: CanvasImageSource | null, copies: number, radius: number): void {
    for (let i = 0; i < copies; i++) {
      const v = passes[i]
      if (radius > 0) {
        ctx.save()
        ctx.beginPath()
        ctx.roundRect(v.x, v.y, v.w, v.h, radius)
        ctx.clip()
      }
      ctx.globalAlpha = 1 / (i + 1)
      if (!image) {
        ctx.fillStyle = '#17181d'
        ctx.fillRect(v.x, v.y, v.w, v.h)
      } else {
        const p = parts(image, v)
        if (p) ctx.drawImage(image, ...p)
      }
      if (radius > 0) ctx.restore()
    }
    ctx.globalAlpha = 1
  }

  function drawBase(ctx: Ctx): void {
    ctx.drawImage(back!, 0, 0)
    if (frameShadow) drawShadow(ctx, frameShadow, view.x, view.y, view.w, view.h, 1)
  }

  function drawWindow(ctx: Ctx, t: number, input: FrameInput, split: number): void {
    lookAt(t, view)
    const radius = g.radius * (view.zoom * (1 - split) + split)
    // Are the rounded corners and the background out of sight?
    const inset = radius * 0.3
    const fills = view.x <= -inset && view.y <= -inset && view.x + view.w >= W + inset && view.y + view.h >= H + inset

    let copies = 1
    let open = shutter
    if (shutter > 0) {
      const a = lookAt(t - shutter / 2, probe)
      const ax = a.x - (a.u / a.uw) * a.w
      const ay = a.y - (a.v / a.vh) * a.h
      const aw = a.w / a.uw
      const ah = a.h / a.vh
      const b = lookAt(t + shutter / 2, probe)
      const bx = b.x - (b.u / b.uw) * b.w
      const by = b.y - (b.v / b.vh) * b.h
      // Movement of the corners of the picture
      const kw = b.w / b.uw / aw
      const kh = b.h / b.vh / ah
      const move = Math.max(
        Math.hypot(bx - ax * kw, by - ay * kh),
        Math.hypot(bx + (W - ax) * kw - W, by + (H - ay) * kh - H)
      )
      // Slow movement stays sharp; from there the blur grows gradually
      const smear = (move - 3 * (S / 1080)) / move
      if (smear > 0 && move * smear > 0.5) {
        open = shutter * smear
        copies = clamp(Math.ceil((move * smear) / 2), 2, MAX_BLUR)
      }
    }

    // Sharp in the middle of the exposure when nothing moves; otherwise an average of the places it passes
    if (copies === 1) Object.assign(passes[0], view)
    else for (let i = 0; i < copies; i++) lookAt(t + (i / (copies - 1) - 0.5) * open, passes[i])

    if (!fills || copies > 1) {
      if (!back || (style.background.type === 'image' && input.image && backImage !== input.image)) {
        back = background(project, W, H, input.image)
        backImage = input.image
      }
      if (!plain && style.shadow > 0) frameShadow ??= shadow(g.frame.width, g.frame.height, g.radius, S, clamp(style.shadow, 0, 1))
      ctx.save()
      if (frameShadow) {
        // The shadow is not drawn where the recording covers it
        let [x0, y0, x1, y1] = [0, 0, W, H]
        for (let i = 0; i < copies; i++) {
          const v = passes[i]
          x0 = Math.max(x0, Math.ceil(v.x) + 1)
          y0 = Math.max(y0, Math.ceil(v.y) + 1)
          x1 = Math.min(x1, Math.floor(v.x + v.w) - 1)
          y1 = Math.min(y1, Math.floor(v.y + v.h) - 1)
        }
        ctx.beginPath()
        ctx.rect(0, 0, W, H)
        if (x1 > x0 && y1 > y0) ctx.rect(x0, y0, x1 - x0, y1 - y0)
        ctx.clip('evenodd')
      }
      drawBase(ctx)
      ctx.restore()
    }

    let image = input.screen && widthOf(input.screen) ? covers.apply(input.screen, t) : null
    let quality: ImageSmoothingQuality = 'low'
    if (image) {
      const scale = (view.w / view.uw / crop.width) / widthOf(image)
      quality = scale < 0.5 ? 'medium' : scale > 1.6 && copies === 1 ? 'high' : 'low'
      if (image === input.screen && (copies > 1 || (!fills && radius > 0.3))) image = converted(image, copies)
    }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = quality
    drawPasses(ctx, image, copies, 0)
    if (!fills && radius > 0.3) roundCorners(ctx, image, copies, radius, quality)
    ctx.imageSmoothingQuality = 'medium'

    drawHighlights(ctx, project, t, view, radius)
    if (!fills && !plain && radius > 0.3) {
      ctx.beginPath()
      ctx.roundRect(view.x + 0.5, view.y + 0.5, view.w - 1, view.h - 1, radius)
      ctx.lineWidth = Math.max(1, S / 1080)
      ctx.strokeStyle = 'rgba(255,255,255,.13)'
      ctx.stroke()
    }
  }

  /** Cutting the whole picture to a round shape is slow. Only the four corners are drawn that way, on a small canvas. */
  function roundCorners(ctx: Ctx, image: CanvasImageSource | null, copies: number, radius: number, quality: ImageSmoothingQuality): void {
    for (const right of [0, 1]) {
      for (const low of [0, 1]) {
        let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
        for (let i = 0; i < copies; i++) {
          const v = passes[i]
          const r = Math.min(radius, v.w / 2, v.h / 2)
          const x = right ? v.x + v.w - r : v.x
          const y = low ? v.y + v.h - r : v.y
          x0 = Math.min(x0, x)
          y0 = Math.min(y0, y)
          x1 = Math.max(x1, x + r)
          y1 = Math.max(y1, y + r)
        }
        x0 = Math.max(0, Math.floor(x0) - 2)
        y0 = Math.max(0, Math.floor(y0) - 2)
        x1 = Math.min(W, Math.ceil(x1) + 2)
        y1 = Math.min(H, Math.ceil(y1) + 2)
        const w = x1 - x0
        const h = y1 - y0
        if (w <= 0 || h <= 0) continue
        if (!nook || nook.canvas.width < w || nook.canvas.height < h) nook = layer(Math.max(w, nook?.canvas.width ?? 0), Math.max(h, nook?.canvas.height ?? 0))
        const c = nook.ctx
        c.save()
        c.clearRect(0, 0, w, h)
        c.beginPath()
        c.rect(0, 0, w, h)
        c.clip()
        c.translate(-x0, -y0)
        c.imageSmoothingQuality = 'medium'
        drawBase(c)
        c.imageSmoothingQuality = quality
        drawPasses(c, image, copies, radius)
        c.restore()
        ctx.drawImage(nook.canvas, 0, 0, w, h, x0, y0, w, h)
      }
    }
  }

  function drawPointer(ctx: Ctx, t: number): void {
    const path = m.cursor
    if (!style.cursor.visible || path.empty) return
    const unit = 0.024 * Math.min(g.frame.width, g.frame.height) * clamp(style.cursor.size, 0.2, 8) * view.zoom
    ctx.save()
    // Outside the recording there is no pointer, and marks don't spill over the background
    ctx.beginPath()
    ctx.rect(view.x - unit * 0.3, view.y - unit * 0.3, view.w + unit * 0.9, view.h + unit * 1.1)
    ctx.clip()
    if (style.cursor.clickEffect !== 'none') clickEffects(ctx, style.cursor.clickEffect, path.presses, t, unit, placeInView, spot)
    const x = at(path.x, t)
    const y = at(path.y, t)
    const inside = x > -0.002 && x < 1.002 && y > -0.002 && y < 1.002
    const alpha = inside ? at(path.alpha, t) : 0
    if (alpha > 0) {
      let copies = 1
      if (shutter > 0) {
        const span = shutter * 0.75
        let far = 0
        for (let i = 0; i < MAX_COPIES; i++) {
          const s = t + (i / (MAX_COPIES - 1) - 0.5) * span
          place(lookAt(s, probe), at(path.x, s), at(path.y, s))
          xs[i] = spot.x
          ys[i] = spot.y
          if (i) far += Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1])
        }
        if (far > unit * 0.12) copies = MAX_COPIES
      }
      if (copies === 1) {
        placeInView(x, y)
        xs[0] = spot.x
        ys[0] = spot.y
      }
      pointer.draw(ctx, xs, ys, copies, unit, pressAt(path.presses, t), alpha)
    }
    ctx.restore()
  }

  function drawCamera(ctx: Ctx, t: number, image: CanvasImageSource, full: number, split: number): void {
    const hidden = at(m.hidden, t)
    if (hidden > 0.995) return
    const c = g.camera
    const s = cameraSize * (style.camera.shrinkOnZoom ? shrinkFor(at(m.size, t)) : 1)
    const side = at(m.aside, t)
    const near = c.margin
    const far = W - c.margin - s
    home.width = home.height = s
    home.x = c.left ? near + (far - near) * side : far + (near - far) * side
    home.y = c.top ? c.margin : H - c.margin - s
    Object.assign(box, home)
    mix(home, g.split.camera, split, box)
    mix(home, whole, full, box)
    const small = 1 - 0.3 * hidden
    box.x += (box.width * (1 - small)) / 2
    box.y += (box.height * (1 - small)) / 2
    box.width *= small
    box.height *= small
    const radius = Math.max(0, cameraRadius * box.width * (1 - split - full) + g.radius * split)
    const alpha = (1 - hidden) ** 2

    if (style.shadow > 0 && !plain) {
      const k = clamp(style.shadow, 0, 1)
      overlayShadow ??= shadow(cameraSize, cameraSize, cameraRadius * cameraSize, S * 0.6, k)
      drawShadow(ctx, overlayShadow, box.x, box.y, box.width, box.height, alpha * (1 - split) * (1 - full))
      if (split > 0.003) {
        splitShadow ??= shadow(g.split.camera.width, g.split.camera.height, g.radius, S, k)
        drawShadow(ctx, splitShadow, box.x, box.y, box.width, box.height, alpha * split * (1 - full))
      }
    }
    ctx.save()
    ctx.globalAlpha = alpha
    if (full < 0.999) {
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, box.width, box.height, Math.min(radius, box.width / 2, box.height / 2))
      ctx.clip()
    }
    if (style.camera.mirror) {
      ctx.translate(2 * box.x + box.width, 0)
      ctx.scale(-1, 1)
    }
    cover(ctx, image, box.x, box.y, box.width, box.height)
    ctx.restore()
  }

  return {
    draw(ctx, t, input) {
      ctx.save()
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      const camera = hasCamera && input.camera && widthOf(input.camera) ? input.camera : null
      const full = camera ? at(m.full, t) : 0
      const split = hasCamera ? at(m.split, t) : 0
      if (full < 0.999) {
        drawWindow(ctx, t, input, split)
        drawPointer(ctx, t)
      }
      if (camera) drawCamera(ctx, t, camera, full, split)

      let bottom = H - S * 0.05
      if (captions) {
        const edge = captionsTop ? captionInset : H - captionInset
        const overlay = camera ? (1 - full) * (1 - split) * (1 - at(m.hidden, t)) : 0
        captions.draw(ctx, t, W / 2 + captionShift * overlay * (1 - 2 * at(m.aside, t)), edge, captionsTop)
        if (!captionsTop) bottom = edge - captions.size * 3.7
      }
      caps?.draw(ctx, t, W / 2, bottom)
      ctx.restore()
    }
  }
}
