import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as Press, type ReactNode, type Ref } from 'react'
import type { CameraLayout } from '@shared/types'
import { time } from '@/ui'
import * as A from './actions'
import * as E from './edit'
import { cancelStep, edit, get, set, useEditor, useProject } from './store'

export interface TimelineView {
  zoom(step: -1 | 0 | 1): void
}
const PAD = 12
const MAX_SCALE = 600
type RangeType = 'zoom' | 'layout' | 'mask'
export const layoutNames: Record<CameraLayout, string> = { overlay: 'In the corner', fullscreen: 'Camera only', split: 'Side by side', hidden: 'No camera' }

interface Drag {
  x: number
  scroll: number
  moved: boolean
  apply(dx: number, free: boolean): void
}

export function Timeline({ view }: { view: Ref<TimelineView> }) {
  const p = useProject()
  const { cursor, peaks, selection, proposal, player } = useEditor()
  const scroller = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const ruler = useRef<HTMLCanvasElement>(null)
  const wave = useRef<HTMLCanvasElement>(null)
  const guide = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [width, setWidth] = useState(600)
  /** Pixels per second; null = everything fits */
  const [chosen, setChosen] = useState<number | null>(null)
  const anchor = useRef<{ time: number; x: number } | null>(null)

  const placed = useMemo(() => E.place(p.clips), [p.clips])
  const total = E.totalOf(p.clips)
  const fit = Math.max(0.05, (width - 2 * PAD) / Math.max(total, 0.1))
  const scale = chosen === null ? fit : E.clamp(chosen, Math.min(fit, MAX_SCALE), MAX_SCALE)
  const x = (out: number): number => PAD + out * scale

  useLayoutEffect(() => {
    const el = scroller.current!
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    setWidth(el.clientWidth)
    return () => observer.disconnect()
  }, [])

  const zoomTo = useCallback((next: number | null, at?: number) => {
    const el = scroller.current!
    // Keep what is under the pointer, or else the playhead, in place.
    const px = at ?? E.clamp(PAD + (player?.time ?? 0) * scale - el.scrollLeft, 0, el.clientWidth)
    anchor.current = { time: (px + el.scrollLeft - PAD) / scale, x: px }
    setChosen(next !== null && next <= fit * 1.02 ? null : next)
  }, [scale, fit, player])
  useLayoutEffect(() => {
    const a = anchor.current
    if (a) scroller.current!.scrollLeft = PAD + a.time * scale - a.x
    anchor.current = null
  }, [scale])
  useImperativeHandle(view, () => ({ zoom: (step) => zoomTo(step === 0 ? null : scale * (step > 0 ? 1.5 : 1 / 1.5)) }), [zoomTo, scale])

  useEffect(() => {
    const el = scroller.current!
    const wheel = (e: WheelEvent): void => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        zoomTo(scale * Math.exp(-E.clamp(e.deltaY, -60, 60) * 0.01), e.clientX - el.getBoundingClientRect().left)
      } else if (!e.deltaX && e.deltaY && el.scrollWidth > el.clientWidth) {
        e.preventDefault()
        el.scrollLeft += e.deltaY
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [zoomTo, scale])

  // ---------- playhead, without React ----------
  useEffect(() => player?.onTime((t) => {
    const el = scroller.current
    if (!head.current || !el) return
    const at = PAD + t * scale
    head.current.style.transform = `translateX(${at}px)`
    if (player.rate && !drag.current && (at > el.scrollLeft + el.clientWidth - 30 || at < el.scrollLeft)) el.scrollLeft = at - 60
  }), [player, scale])

  // ---------- ruler and waveform, only the visible part ----------
  const paint = useCallback(() => {
    const el = scroller.current
    if (!el || !ruler.current || !wave.current) return
    const css = getComputedStyle(el)
    const color = (name: string): string => css.getPropertyValue(name).trim()
    const start = el.scrollLeft
    const prepare = (canvas: HTMLCanvasElement, height: number): CanvasRenderingContext2D => {
      const dpr = devicePixelRatio
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      const ctx = canvas.getContext('2d')!
      ctx.scale(dpr, dpr)
      return ctx
    }
    const r = prepare(ruler.current, 22)
    const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]
    const step = steps.find((s) => s * scale >= 64) ?? 7200
    r.font = `11px ${css.fontFamily}`
    r.textBaseline = 'middle'
    for (let i = Math.max(0, Math.floor((start - PAD) / scale / step)); ; i++) {
      const t = i * step
      const px = PAD + t * scale - start
      if (px > width || t > total + step) break
      r.fillStyle = color('--line-strong')
      r.fillRect(Math.round(px), 14, 1, 8)
      for (let k = 1; k < 5; k++) r.fillRect(Math.round(px + (k * step * scale) / 5), 19, 1, 3)
      r.fillStyle = color('--ink-3')
      r.fillText(step < 1 ? `${time(t)}.${Math.round((t % 1) * 10) % 10}` : time(t), px + 4, 10)
    }
    r.fillStyle = color('--accent')
    for (const c of cursor.clicks) {
      if (c.type !== 'down' || E.isCut(p.clips, c.t)) continue
      const px = PAD + E.outAt(p.clips, c.t) * scale - start
      if (px > -3 && px < width) r.fillRect(px - 1, 19, 2, 3)
    }
    const w = prepare(wave.current, 44)
    if (!peaks) return
    w.fillStyle = color('--ink-3')
    w.globalAlpha = 0.6
    for (const c of placed) {
      const [from, to] = [PAD + c.out * scale - start + 3, PAD + (c.out + c.length) * scale - start - 3]
      const perPx = c.clip.speed / scale
      for (let px = Math.max(0, Math.ceil(from / 3) * 3); px < Math.min(width, to); px += 3) {
        const t = c.clip.start + (px - from + 3) * perPx
        let peak = 0
        const last = Math.min(peaks.length, Math.ceil((t + 3 * perPx) * 100))
        const skip = Math.max(1, Math.floor((last - t * 100) / 40))
        for (let i = Math.max(0, Math.floor(t * 100)); i < last; i += skip) peak = Math.max(peak, peaks[i])
        const h = Math.max(1, Math.sqrt(peak) * 20)
        w.fillRect(px, 40 - h, 2, h)
      }
    }
  }, [width, scale, total, placed, peaks, cursor, p.clips])
  useEffect(() => {
    paint()
    const el = scroller.current!
    let frame = 0
    const later = (): void => { cancelAnimationFrame(frame); frame = requestAnimationFrame(paint) }
    el.addEventListener('scroll', later)
    const theme = new MutationObserver(later)
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => { cancelAnimationFrame(frame); el.removeEventListener('scroll', later); theme.disconnect() }
  }, [paint])

  // ---------- dragging ----------
  const outOf = (clientX: number): number => (clientX - scroller.current!.getBoundingClientRect().left + scroller.current!.scrollLeft - PAD) / scale
  const showGuide = (out: number | null): void => {
    guide.current!.style.display = out === null ? 'none' : 'block'
    if (out !== null) guide.current!.style.transform = `translateX(${x(out)}px)`
  }
  const snapped = (out: number, free: boolean, points: number[]): number => {
    const to = free ? out : E.snap(out, points, 7 / scale)
    showGuide(to !== out ? to : null)
    return to
  }
  const begin = (e: Press, apply: Drag['apply']): void => {
    drag.current = { x: e.clientX, scroll: scroller.current!.scrollLeft, moved: false, apply }
    e.currentTarget.closest('.tl-scroll')!.setPointerCapture(e.pointerId)
  }
  const move = (e: Press): void => {
    const d = drag.current
    if (!d) return
    // A drag that was cancelled with Escape is over.
    if (d.moved && e.buttons === 0) return end()
    const dx = e.clientX - d.x + scroller.current!.scrollLeft - d.scroll
    if (!d.moved && Math.abs(dx) < 3) return
    d.moved = true
    d.apply(dx, e.altKey)
  }
  const end = (): void => {
    drag.current = null
    showGuide(null)
  }
  useEffect(() => {
    const escape = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !drag.current) return
      e.preventDefault()
      if (get().history?.key) cancelStep()
      drag.current = null
      guide.current!.style.display = 'none'
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [])

  const edgesExcept = (id: string): number[] => [
    player?.time ?? 0,
    ...placed.flatMap((c) => [c.out, c.out + c.length]),
    ...[...p.zooms, ...p.layouts, ...p.masks].filter((r) => r.id !== id).flatMap((r) => [E.outAt(p.clips, r.start), E.outAt(p.clips, r.end)])
  ]

  const scrub = (e: Press): void => {
    if (e.button !== 0) return
    const points = edgesExcept('').slice(1)
    const to = (clientX: number, free: boolean): void => player?.seek(free ? outOf(clientX) : E.snap(outOf(clientX), points, 4 / scale))
    player?.pause()
    to(e.clientX, e.altKey)
    begin(e, (dx, free) => to(e.clientX + dx, free))
    drag.current!.moved = true
  }

  const pressClip = (e: Press, id: string): void => {
    if (e.button !== 0) return
    const side = (e.target as HTMLElement).dataset.edge as 'start' | 'end' | undefined
    A.select({ type: 'clip', id })
    if (!side) {
      player?.seek(outOf(e.clientX))
      return
    }
    player?.pause()
    const base = p.clips
    const own = placed.find((c) => c.clip.id === id)!
    const points = edgesExcept('')
    const key = `trim ${E.newId()}`
    begin(e, (dx, free) => {
      const edgeOut = own.out + (side === 'end' ? own.length : 0)
      const out = snapped(edgeOut + dx / scale, free, points)
      const t = (side === 'end' ? own.clip.end : own.clip.start) + (out - edgeOut) * own.clip.speed
      const clips = E.trim(base, id, side, t, p.duration)
      edit({ clips }, key)
      // Show the picture at the new edge.
      const now = E.place(clips).find((c) => c.clip.id === id)!
      get().player?.seek(side === 'end' ? now.out + now.length - 0.02 : now.out)
    })
  }

  const pressRange = (e: Press, type: RangeType, item: E.Range & { id: string }): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    A.select({ type, id: item.id })
    const side = (e.target as HTMLElement).dataset.edge as 'start' | 'end' | undefined
    const list = type === 'zoom' ? p.zooms : type === 'layout' ? p.layouts : p.masks
    const room = E.roomFor<E.Range & { id: string }>(list, item, p.duration)
    const [from, to] = [E.outAt(p.clips, item.start), E.outAt(p.clips, item.end)]
    const points = edgesExcept(item.id)
    const key = `range ${E.newId()}`
    const update = (range: E.Range): void => edit((now) => {
      const change = <T extends { id: string }>(items: T[]): T[] => items.map((r) => (r.id === item.id ? { ...r, ...range, ...(type === 'zoom' ? { auto: false } : {}) } : r))
      return { ...now, zooms: change(now.zooms), layouts: change(now.layouts), masks: change(now.masks) }
    }, key)
    begin(e, (dx, free) => {
      const d = dx / scale
      if (side === 'start') update({ start: E.clamp(E.sourceAt(p.clips, snapped(from + d, free, points)), room.start, item.end - 0.3), end: item.end })
      else if (side === 'end') update({ start: item.start, end: E.clamp(E.sourceAt(p.clips, snapped(to + d, free, points), 'end'), item.start + 0.3, room.end) })
      else {
        const left = snapped(from + d, free, points)
        let shift = left - from
        if (shift === d) shift = snapped(to + d, free, points) - to
        const length = item.end - item.start
        const start = E.clamp(E.sourceAt(p.clips, Math.max(0, from + shift)), room.start, room.end - length)
        update({ start, end: start + length })
      }
    })
  }

  const blocks = (type: RangeType, items: (E.Range & { id: string })[], label: (item: never) => string) => items.map((item) => {
    const [from, to] = [E.outAt(p.clips, item.start), E.outAt(p.clips, item.end)]
    if (to - from < 0.01) return null
    const on = selection?.type === type && selection.id === item.id
    return (
      <div key={item.id} role="button" tabIndex={0} aria-pressed={on} aria-label={`${label(item as never)}, ${time(from)} to ${time(to)}`} className={`tl-range ${type}`}
        style={{ left: x(from), width: Math.max(6, (to - from) * scale - 1) }}
        onPointerDown={(e) => pressRange(e, type, item)}
        onKeyDown={(e) => { if (e.key === 'Enter') A.select({ type, id: item.id }) }}>
        <i data-edge="start" /><span>{label(item as never)}</span><i data-edge="end" />
      </div>
    )
  })
  const track = (type: RangeType, hint: string, empty: boolean, children: ReactNode) => (
    <div className="tl-track" onPointerDown={(e) => {
      if (e.button !== 0 || e.target !== e.currentTarget) return
      const at = E.clamp(outOf(e.clientX), 0, total)
      if (outOf(e.clientX) <= total) A.addRange(type, at)
    }} title={hint}>
      {empty && <span className="tl-hint">{hint}</span>}
      {children}
    </div>
  )

  return (
    <div className="tl">
      <div className="tl-names" aria-hidden="true">
        <span className="ruler" /><span className="clips">Video</span><span>Zoom</span>{p.camera && <span>Camera</span>}<span>Mask</span>
      </div>
      <div ref={scroller} className="tl-scroll" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
        <div className="tl-content" style={{ width: Math.max(width, x(total) + PAD) }}>
          <div className="tl-ruler" onPointerDown={scrub}><canvas ref={ruler} style={{ width, height: 22 }} /></div>
          <div className="tl-clips" onPointerDown={(e) => { if (e.target === e.currentTarget) { A.select(null); scrub(e) } }}>
            {placed.map((c) => <Clip key={c.clip.id} id={c.clip.id} left={x(c.out)} width={c.length * scale} speed={c.clip.speed} length={c.length}
              selected={selection?.type === 'clip' && selection.id === c.clip.id} press={pressClip} />)}
            {proposal?.items.map((item) => {
              const [from, to] = [E.outAt(p.clips, item.start), E.outAt(p.clips, item.end)]
              return <button type="button" key={item.id} title={item.label} aria-label={item.label} aria-pressed={!proposal.kept.has(item.id)} className="tl-cut"
                style={{ left: x(from), width: Math.max(3, (to - from) * scale) }} onClick={() => {
                  const kept = new Set(proposal.kept)
                  if (!kept.delete(item.id)) kept.add(item.id)
                  set({ proposal: { ...proposal, kept } })
                }} />
            })}
            <canvas ref={wave} className="tl-wave" style={{ width, height: 44 }} />
          </div>
          {track('zoom', 'Click to add a zoom', !p.zooms.length, blocks('zoom', p.zooms, (z: { scale: number }) => `${z.scale.toFixed(1)}×`))}
          {p.camera && track('layout', 'Click to change how the camera shows', !p.layouts.length, blocks('layout', p.layouts, (l: { layout: CameraLayout }) => layoutNames[l.layout]))}
          {track('mask', 'Click to blur or highlight a part', !p.masks.length, blocks('mask', p.masks, (m: { kind: string }) => (m.kind === 'blur' ? 'Blur' : 'Highlight')))}
          <div ref={guide} className="tl-guide" />
          <div ref={head} className="tl-head"><i onPointerDown={scrub} /></div>
        </div>
      </div>
    </div>
  )
}

const speedText = (s: number): string => `${Number(s.toFixed(2))}×`
function Clip({ id, left, width, speed, length, selected, press }: { id: string; left: number; width: number; speed: number; length: number; selected: boolean; press: (e: Press, id: string) => void }) {
  return (
    <div role="button" tabIndex={0} aria-pressed={selected} aria-label={`Clip of ${length.toFixed(1)} seconds${speed === 1 ? '' : `, ${speedText(speed)} speed`}`} className={`tl-clip ${speed === 1 ? '' : 'fast'}`}
      style={{ left, width: Math.max(2, width - 1) }} onPointerDown={(e) => press(e, id)} onKeyDown={(e) => { if (e.key === 'Enter') A.select({ type: 'clip', id }) }}>
      <i data-edge="start" />
      {width > 46 && <span>{speed === 1 ? `${length.toFixed(1)} s` : `${speedText(speed)}  ${length.toFixed(1)} s`}</span>}
      <i data-edge="end" />
    </div>
  )
}
