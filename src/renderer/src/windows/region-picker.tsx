import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import type { Rect } from '@shared/types'
import { invoke } from '@/lib/api'
import { drawRect, moveRect, resizeRect, shapeRect, smallest, type Handle } from '@/pages/recorder/region-math'
import { Button, Segmented } from '@/ui'
import './region-picker.css'

const shapes = [['free', 'Free'], ['16:9', '16:9'], ['9:16', '9:16'], ['1:1', '1:1']] as const
type Shape = (typeof shapes)[number][0]
const ratios: Record<Shape, number | null> = { free: null, '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1 }
const handles: [Handle, number, number, string][] = [
  ['nw', 0, 0, 'nwse-resize'], ['n', 50, 0, 'ns-resize'], ['ne', 100, 0, 'nesw-resize'], ['e', 100, 50, 'ew-resize'],
  ['se', 100, 100, 'nwse-resize'], ['s', 50, 100, 'ns-resize'], ['sw', 0, 100, 'nesw-resize'], ['w', 0, 50, 'ew-resize']
]
const tools = { width: 560, height: 50 }

export default function Window() {
  const display = useMemo(() => {
    const q = new URLSearchParams(location.search)
    const n = (key: string): number => Number(q.get(key)) || 0
    return { id: q.get('display') ?? '', x: n('x'), y: n('y'), width: n('width') || innerWidth, height: n('height') || innerHeight, scale: n('scale') || 1 }
  }, [])
  const [area, setArea] = useState({ width: innerWidth, height: innerHeight })
  const [rect, setRect] = useState<Rect | null>(null)
  const [shape, setShape] = useState<Shape>('free')
  const [busy, setBusy] = useState(false)
  const drag = useRef<((x: number, y: number) => Rect) | null>(null)
  const box = useRef<HTMLDivElement>(null)

  const cancel = (): void => void invoke('recorder:regionDone', null)
  const done = (): void => {
    if (!rect) return
    // The system may have moved this window, for example below the menu bar.
    const [dx, dy] = [window.screenX - display.x, window.screenY - display.y]
    const x = Math.max(0, (rect.x + dx) / display.width)
    const y = Math.max(0, (rect.y + dy) / display.height)
    void invoke('recorder:regionDone', { displayId: display.id, rect: { x, y, width: Math.min(1 - x, rect.width / display.width), height: Math.min(1 - y, rect.height / display.height) } })
  }

  useEffect(() => {
    const onResize = (): void => setArea({ width: innerWidth, height: innerHeight })
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') return cancel()
      if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) return done()
      const step = e.shiftKey ? 20 : 1
      const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key]
      if (!by) return
      e.preventDefault()
      // Without a mouse, the first arrow key brings a rectangle in the middle.
      setRect((r) => !r ? { x: area.width / 4, y: area.height / 4, width: area.width / 2, height: area.height / 2 }
        : e.altKey ? resizeRect(r, 'se', by[0], by[1], area, ratios[shape]) : moveRect(r, by[0], by[1], area))
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('resize', onResize); window.removeEventListener('keydown', onKey) }
  })

  const begin = (e: PointerEvent, make: (x: number, y: number) => Rect): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.currentTarget.closest('.region')!.setPointerCapture(e.pointerId)
    drag.current = make
    setBusy(true)
  }
  const onMove = (e: PointerEvent): void => { if (drag.current) setRect(drag.current(e.clientX, e.clientY)) }
  const onUp = (): void => {
    drag.current = null
    setBusy(false)
    box.current?.focus({ preventScroll: true })
  }
  const pick = (next: Shape): void => {
    setShape(next)
    const ratio = ratios[next]
    if (rect && ratio) setRect(shapeRect(rect, ratio, area))
  }

  const below = rect && rect.y + rect.height + tools.height + 12 < area.height
  const above = rect && rect.y > tools.height + 12
  return (
    <div className="region" onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
      onPointerDown={(e) => {
        const [x, y] = [e.clientX, e.clientY]
        begin(e, (px, py) => Math.abs(px - x) + Math.abs(py - y) < 4 ? rect ?? { x, y, width: smallest, height: smallest } : drawRect(x, y, px, py, area, ratios[shape]))
      }}>
      {!rect && <div className="region-empty"><div className="region-hint"><h2>Drag over the area to record</h2><p>Press Escape to cancel</p></div></div>}
      {rect && (
        <div ref={box} className="region-box" tabIndex={0} role="group" aria-label="Area to record. Arrow keys move it, Alt with arrow keys changes the size."
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
          onPointerDown={(e) => { const [x, y] = [e.clientX, e.clientY]; begin(e, (px, py) => moveRect(rect, px - x, py - y, area)) }}>
          {handles.map(([h, x, y, cursor]) => (
            <div key={h} className="region-handle" style={{ left: `${x}%`, top: `${y}%`, cursor }}
              onPointerDown={(e) => { const [sx, sy] = [e.clientX, e.clientY]; begin(e, (px, py) => resizeRect(rect, h, px - sx, py - sy, area, ratios[shape])) }} />
          ))}
        </div>
      )}
      {rect && (
        <div className="region-tools" onPointerDown={(e) => e.stopPropagation()} style={{
          pointerEvents: busy ? 'none' : undefined,
          left: Math.max(8, Math.min(area.width - tools.width - 8, rect.x + rect.width / 2 - tools.width / 2)),
          top: below ? rect.y + rect.height + 12 : above ? rect.y - tools.height - 12 : rect.y + rect.height - tools.height - 12
        }}>
          <span className="region-size">{Math.round(rect.width * display.scale)} × {Math.round(rect.height * display.scale)}</span>
          <Segmented label="Shape" value={shape} options={shapes} onChange={pick} />
          <Button kind="quiet" onClick={cancel}>Cancel</Button>
          <Button kind="primary" onClick={done}>Use this area</Button>
        </div>
      )}
    </div>
  )
}
