import { useEffect, useMemo, useRef, useState } from 'react'
import type { FrozenScreen, Rect, ShotKind } from '@shared/types'
import { invoke } from '@/lib/api'
import { moveRect, resizeRect } from '@/pages/recorder/region-math'
import { Button, Icon, Segmented } from '@/ui'
import './shot-picker.css'

const kinds = [['area', 'Area'], ['window', 'Window'], ['screen', 'Screen']] as const

/** Shows the frozen picture of one screen, to choose a part of it, a window or all of it. */
export default function Window() {
  const { displayId, sx, sy } = useMemo(() => {
    const q = new URLSearchParams(location.search)
    return { displayId: q.get('display') ?? '', sx: Number(q.get('x')) || 0, sy: Number(q.get('y')) || 0 }
  }, [])
  const [screen, setScreen] = useState<FrozenScreen | null>(null)
  const [kind, setKind] = useState<ShotKind>('area')
  const [rect, setRect] = useState<Rect | null>(null)
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    void invoke('screenshots:frozen', displayId).then((s) => {
      const c = canvas.current!
      c.width = s.width
      c.height = s.height
      const frame = new VideoFrame(new Uint8Array(s.pixels), { format: 'BGRX', codedWidth: s.width, codedHeight: s.height, timestamp: 0 })
      c.getContext('2d')!.drawImage(frame, 0, 0)
      frame.close()
      setKind(s.kind)
      setScreen(s)
    }).catch(() => invoke('screenshots:picked', null))
  }, [displayId])

  const cancel = (): void => void invoke('screenshots:picked', null)
  // The system may have moved this window, for example below the menu bar.
  const [dx, dy] = [window.screenX - sx, window.screenY - sy]
  const area = screen?.display.bounds ?? { width: innerWidth, height: innerHeight }
  const takeArea = (r: Rect): void => void invoke('screenshots:picked', {
    displayId, area: { x: (r.x + dx) / area.width, y: (r.y + dy) / area.height, width: r.width / area.width, height: r.height / area.height }
  })
  const under = kind === 'window' && pointer && screen
    ? screen.windows.find(({ bounds: b }) => pointer.x + sx + dx >= b.x && pointer.x + sx + dx < b.x + b.width && pointer.y + sy + dy >= b.y && pointer.y + sy + dy < b.y + b.height) : undefined
  const takeWindow = (windowId: string): void => void invoke('screenshots:picked', { displayId, windowId })

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') return cancel()
      if (e.target instanceof HTMLButtonElement && (e.key === 'Enter' || e.key === ' ')) return
      if (e.key === 'Enter') {
        if (kind === 'screen') void invoke('screenshots:picked', { displayId })
        else if (kind === 'area' && rect) takeArea(rect)
        else if (under) takeWindow(under.id)
        return
      }
      const step = e.shiftKey ? 20 : 1
      const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key]
      if (!by || kind !== 'area' || start.current) return
      e.preventDefault()
      const { width, height } = area
      // Without a mouse, the first arrow key brings a rectangle in the middle.
      setRect((r) => !r ? { x: width / 4, y: height / 4, width: width / 2, height: height / 2 } : e.altKey ? resizeRect(r, 'se', by[0], by[1], area, null) : moveRect(r, by[0], by[1], area))
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  const between = (a: { x: number; y: number }, x: number, y: number): Rect => {
    const [bx, by] = [Math.max(0, Math.min(innerWidth, x)), Math.max(0, Math.min(innerHeight, y))]
    return { x: Math.min(a.x, bx), y: Math.min(a.y, by), width: Math.abs(bx - a.x), height: Math.abs(by - a.y) }
  }
  const px = (n: number): number => Math.round(n * (screen?.display.scale ?? 1))
  const shown = kind === 'area' ? rect : under ? { x: under.bounds.x - sx - dx, y: under.bounds.y - sy - dy, width: under.bounds.width, height: under.bounds.height } : null
  const listed = kind === 'window' && !!screen && !screen.windows.length
  return (
    <div className={kind === 'area' ? 'pick' : 'pick point'}
      onPointerDown={(e) => {
        if (e.button === 2) return cancel()
        if (e.button !== 0 || kind !== 'area') return
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { x: e.clientX, y: e.clientY }
        setRect(null)
      }}
      onPointerMove={(e) => {
        setPointer({ x: e.clientX, y: e.clientY })
        if (start.current) setRect(between(start.current, e.clientX, e.clientY))
      }}
      onPointerLeave={() => setPointer(null)}
      onPointerUp={(e) => {
        const from = start.current
        start.current = null
        if (!from) return
        const r = between(from, e.clientX, e.clientY)
        // A click is not an area; it was likely a slip.
        if (r.width >= 3 && r.height >= 3) takeArea(r)
        else setRect(null)
      }}
      onClick={() => {
        if (kind === 'screen') void invoke('screenshots:picked', { displayId })
        else if (kind === 'window' && under) takeWindow(under.id)
      }}>
      <canvas ref={canvas} style={{ left: -dx, top: -dy, width: area.width, height: area.height }} />
      {screen && <>
        {shown ? <div className="pick-box" style={{ left: shown.x, top: shown.y, width: shown.width, height: shown.height }} />
          : kind === 'screen' ? (pointer || screen.kind === 'screen') && <div className="pick-box all" style={{ inset: 0 }} /> : <div className="pick-shade" />}
        {kind === 'area' && rect && <div className="pick-label" style={{ left: Math.min(rect.x, innerWidth - 110), top: rect.y + rect.height + 34 < innerHeight ? rect.y + rect.height + 8 : rect.y + rect.height - 30 }}>{px(rect.width)} × {px(rect.height)}</div>}
        {under && shown && <div className="pick-label" style={{ left: Math.max(8, shown.x + 8), top: Math.max(8, shown.y + 8) }}>{under.name || 'Window'}</div>}
        {listed && (
          <div className="pick-list" onPointerDown={(e) => e.stopPropagation()}>
            {screen.list.map((w) => <button type="button" key={w.id} onClick={() => takeWindow(w.id)}>{w.thumbnail && <img src={w.thumbnail} alt="" />}<span title={w.name}>{w.name}</span></button>)}
            {!screen.list.length && <p>No open windows were found.</p>}
          </div>
        )}
        <div className={start.current ? 'pick-bar away' : 'pick-bar'} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
          <Segmented label="What to take" value={kind} options={kinds} onChange={(k) => { setKind(k); setRect(null) }} />
          <Button kind="quiet" icon aria-label="Cancel" title="Cancel (Esc)" onClick={cancel}><Icon name="close" size={16} /></Button>
        </div>
      </>}
    </div>
  )
}
