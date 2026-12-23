import type { KeyEvent, Transcript, VideoStyle } from '@shared/types'
import { type CaptionPage, captionPages } from './captions'
import { type Ctx, type Layer, fonts, layer } from './paint'

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n)
const HOLD = 1.5

/** Shortcuts shown as key caps */
export class KeyCaps {
  private keys: KeyEvent[]
  private ready = new Map<string, Layer>()

  constructor(keys: KeyEvent[], private S: number) {
    this.keys = keys.filter((k) => k.label.trim()).sort((a, b) => a.t - b.t)
  }

  draw(ctx: Ctx, t: number, cx: number, bottom: number): void {
    let i = this.keys.length - 1
    while (i >= 0 && this.keys[i].t > t) i--
    const key = this.keys[i]
    if (!key || t - key.t > HOLD) return
    const age = t - key.t
    // No new entrance when shortcuts follow each other
    const joined = i > 0 && key.t - this.keys[i - 1].t < HOLD - 0.2
    const enter = joined ? 1 : 1 - (1 - clamp01(age / 0.18)) ** 3
    const press = 1 - 0.05 * Math.sin(clamp01(age / 0.16) * Math.PI)
    const leave = clamp01((HOLD - age) / 0.25)
    const l = this.picture(key.label)
    const k = (0.9 + 0.1 * enter) * press
    const w = l.canvas.width * k
    const h = l.canvas.height * k
    ctx.globalAlpha = enter * leave
    ctx.drawImage(l.canvas, cx - w / 2, bottom - l.canvas.height / 2 - h / 2, w, h)
    ctx.globalAlpha = 1
  }

  private picture(label: string): Layer {
    const found = this.ready.get(label)
    if (found) return found
    const u = this.S * 0.058
    const font = `600 ${u * 0.44}px ${fonts}`
    const probe = layer(1, 1).ctx
    probe.font = font
    const caps = label.trim().split(/\s+/)
    const widths = caps.map((c) => Math.max(u, probe.measureText(c).width + u * 0.62))
    const gap = u * 0.14
    const pad = u * 0.5
    const total = widths.reduce((a, b) => a + b, 0) + gap * (caps.length - 1)
    const l = layer(total + pad * 2, u * 1.08 + pad * 2)
    const c = l.ctx
    c.font = font
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    let x = pad
    caps.forEach((text, i) => {
      const w = widths[i]
      const r = u * 0.24
      c.save()
      c.shadowColor = 'rgba(0,0,12,.45)'
      c.shadowBlur = u * 0.35
      c.shadowOffsetY = u * 0.1
      c.fillStyle = '#0c0d12'
      c.beginPath()
      c.roundRect(x, pad, w, u * 1.07, r)
      c.fill()
      c.restore()
      const face = c.createLinearGradient(0, pad, 0, pad + u)
      face.addColorStop(0, '#3b3e49')
      face.addColorStop(1, '#282a33')
      c.fillStyle = face
      c.beginPath()
      c.roundRect(x, pad, w, u, r)
      c.fill()
      c.strokeStyle = 'rgba(255,255,255,.16)'
      c.lineWidth = Math.max(1, u * 0.022)
      c.beginPath()
      c.roundRect(x + c.lineWidth / 2, pad + c.lineWidth / 2, w - c.lineWidth, u - c.lineWidth, r)
      c.stroke()
      c.fillStyle = '#fff'
      c.fillText(text, x + w / 2, pad + u * 0.53)
      x += w + gap
    })
    this.ready.set(label, l)
    return l
  }
}

export class Captions {
  private pages?: CaptionPage[]
  private font: string
  readonly size: number

  constructor(private transcript: Transcript, style: VideoStyle['captions'], S: number, private maxWidth: number) {
    this.size = S * 0.044 * Math.min(3, Math.max(0.3, style.size))
    this.font = `600 ${this.size}px ${fonts}`
  }

  /** edge: the line the box touches, its bottom or (for captions at the top) its top */
  draw(ctx: Ctx, t: number, cx: number, edge: number, top: boolean): void {
    ctx.font = this.font
    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'left'
    this.pages ??= captionPages(this.transcript, (s) => ctx.measureText(s).width, this.maxWidth)
    const { pages, size } = this
    let lo = 0
    let hi = pages.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pages[mid].start <= t) lo = mid + 1
      else hi = mid
    }
    const page = pages[lo - 1]
    if (!page || t >= page.end) return
    const before = pages[lo - 2]
    const enter = before && page.start - before.end < 0.05 ? 1 : clamp01((t - page.start) / 0.12)
    const next = pages[lo]
    const alpha = next && next.start - page.end < 0.05 ? enter : enter * clamp01((page.end - t) / 0.15)

    let widest = 0
    for (const l of page.lines) widest = Math.max(widest, l.width)
    // One endless word: smaller letters rather than cut off
    const k = Math.min(1, this.maxWidth / widest)
    const lineH = size * 1.36 * k
    const w = widest * k + size * 1.3
    const h = lineH * page.lines.length + size * 0.62
    const y = top ? edge : edge - h
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.fillStyle = 'rgba(14,15,21,.86)'
    ctx.beginPath()
    ctx.roundRect(cx - w / 2, y, w, h, size * 0.5)
    ctx.fill()
    ctx.fillStyle = '#fff'
    for (let i = 0; i < page.lines.length; i++) {
      const line = page.lines[i]
      ctx.save()
      ctx.translate(cx - (line.width * k) / 2, y + size * 0.31 + lineH * i + lineH * 0.5 + size * 0.36 * k)
      ctx.scale(k, k)
      ctx.direction = line.rtl ? 'rtl' : 'ltr'
      ctx.textAlign = 'left'
      for (const word of line.words) {
        // Words light up as they are said
        ctx.globalAlpha = alpha * (0.48 + 0.52 * clamp01((t - word.start + 0.05) / 0.1))
        ctx.fillText(word.text, word.x, 0)
      }
      ctx.restore()
    }
    ctx.restore()
  }
}
