import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as Press, type RefObject } from 'react'
import type { Rect } from '@shared/types'
import { Button } from '@/ui'
import { acceptProposal, proposalRanges } from './actions'
import { clamp, newId, savedBy } from './edit'
import { edit, editItem, set, useEditor, useProject, type Tool } from './store'

/** The preview, as large as there is room, and the tools that pick places on it */
export function Stage({ root }: { root: RefObject<HTMLDivElement | null> }) {
  const p = useProject()
  const player = useEditor((s) => s.player)!
  const tool = useEditor((s) => s.tool)
  const holder = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })

  useLayoutEffect(() => {
    player.canvas.className = 'stage-canvas'
    player.canvas.setAttribute('role', 'img')
    player.canvas.setAttribute('aria-label', 'Preview of the finished video')
    holder.current!.prepend(player.canvas)
    const el = root.current!
    const measure = (): void => {
      const pad = document.fullscreenElement === el ? 0 : 32
      setRoom({ width: el.clientWidth - pad, height: el.clientHeight - pad })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [player, root])

  useEffect(() => player.setView(tool ? 'source' : 'finished'), [player, tool])

  const aspect = tool ? p.screen.width / p.screen.height : player.aspect()
  const width = Math.max(0, Math.floor(Math.min(room.width, room.height * aspect)))
  const height = Math.floor(width / aspect)
  useEffect(() => {
    if (width) player.resize(width * devicePixelRatio, height * devicePixelRatio)
  }, [player, width, height])

  return (
    <div className="stage" ref={root}>
      <div ref={holder} className={`stage-frame ${p.style.background.type === 'none' && !tool ? 'clear' : ''}`} style={{ width, height }}
        onClick={() => { if (!tool) player.toggle() }} onDoubleClick={() => { if (document.fullscreenElement) void document.exitFullscreen() }}>
        {tool && <Picker tool={tool} />}
      </div>
      {tool && <ToolBar tool={tool} />}
      <ProposalBar />
    </div>
  )
}

const help = { point: 'Click the place to zoom in on.', mask: 'Drag over the part to cover.', crop: 'Drag over the part to show.' }
function ToolBar({ tool }: { tool: NonNullable<Tool> }) {
  return (
    <div className="stage-bar">
      <span>{help[tool.kind]}</span>
      {tool.kind === 'crop' && <Button kind="quiet" onClick={() => edit({ crop: { x: 0, y: 0, width: 1, height: 1 } })}>Show all</Button>}
      <Button kind="primary" onClick={() => set({ tool: null })}>Done</Button>
    </div>
  )
}

function ProposalBar() {
  const p = useProject()
  const proposal = useEditor((s) => s.proposal)
  if (!proposal) return null
  const ranges = proposalRanges(proposal)
  return (
    <div className="stage-bar" role="status">
      <span><b>{proposal.title}:</b> {ranges.length} of {proposal.items.length} will go, {savedBy(p.clips, ranges).toFixed(1)} s shorter. Click a mark below to keep it.</span>
      <Button onClick={() => set({ proposal: null })}>Cancel</Button>
      <Button kind="primary" disabled={!ranges.length} onClick={acceptProposal}>Remove</Button>
    </div>
  )
}

function Picker({ tool }: { tool: NonNullable<Tool> }) {
  const p = useProject()
  if (tool.kind === 'crop') return <RectPicker rect={p.crop} dim onChange={(crop, key) => edit({ crop }, key)} />
  if (tool.kind === 'mask') {
    const mask = p.masks.find((m) => m.id === tool.id)
    return mask ? <RectPicker rect={mask.rect} onChange={(rect, key) => editItem('mask', mask.id, { rect }, key)} /> : null
  }
  const zoom = p.zooms.find((z) => z.id === tool.id)
  if (!zoom) return null
  const pick = (e: Press, key: string): void => {
    const box = e.currentTarget.getBoundingClientRect()
    editItem('zoom', zoom.id, { mode: 'fixed', auto: false, x: clamp((e.clientX - box.left) / box.width, 0, 1), y: clamp((e.clientY - box.top) / box.height, 0, 1) }, key)
  }
  const size = 1 / zoom.scale
  const left = clamp(zoom.x - size / 2, 0, 1 - size)
  const top = clamp(zoom.y - size / 2, 0, 1 - size)
  return (
    <div className="picker" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); pick(e, 'point') }} onPointerMove={(e) => { if (e.buttons & 1) pick(e, 'point') }}>
      <div className="pick-rect dim" style={{ left: `${left * 100}%`, top: `${top * 100}%`, width: `${size * 100}%`, height: `${size * 100}%` }} />
      <div className="pick-point" style={{ left: `${zoom.x * 100}%`, top: `${zoom.y * 100}%` }} />
    </div>
  )
}

const corners = ['tl', 'tr', 'bl', 'br'] as const
function RectPicker({ rect, dim, onChange }: { rect: Rect; dim?: boolean; onChange: (r: Rect, key: string) => void }) {
  const drag = useRef<{ x: number; y: number; rect: Rect; mode: string; key: string } | null>(null)
  const place = (e: Press): { x: number; y: number } => {
    const box = e.currentTarget.getBoundingClientRect()
    return { x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height }
  }
  const between = (ax: number, ay: number, bx: number, by: number): Rect => {
    const [x1, x2] = [clamp(Math.min(ax, bx), 0, 1), clamp(Math.max(ax, bx), 0, 1)]
    const [y1, y2] = [clamp(Math.min(ay, by), 0, 1), clamp(Math.max(ay, by), 0, 1)]
    const [width, height] = [Math.max(0.02, x2 - x1), Math.max(0.02, y2 - y1)]
    return { x: Math.min(x1, 1 - width), y: Math.min(y1, 1 - height), width, height }
  }
  const move = (e: Press): void => {
    const d = drag.current
    if (!d || !(e.buttons & 1)) return
    const at = place(e)
    const [dx, dy] = [at.x - d.x, at.y - d.y]
    if (Math.abs(dx) + Math.abs(dy) < 0.004) return
    const r = d.rect
    if (d.mode === 'move') onChange({ ...r, x: clamp(r.x + dx, 0, 1 - r.width), y: clamp(r.y + dy, 0, 1 - r.height) }, d.key)
    else if (d.mode === 'new') onChange(between(d.x, d.y, at.x, at.y), d.key)
    else {
      const [left, top] = [d.mode[1] === 'l', d.mode[0] === 't']
      onChange(between(left ? r.x + r.width : r.x, top ? r.y + r.height : r.y, (left ? r.x : r.x + r.width) + dx, (top ? r.y : r.y + r.height) + dy), d.key)
    }
  }
  return (
    <div className="picker" onPointerMove={move} onPointerUp={() => { drag.current = null }} onPointerDown={(e) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      // A crop of everything has nothing outside to start a new one from.
      const full = rect.width > 0.98 && rect.height > 0.98
      const mode = (e.target as HTMLElement).dataset.mode ?? 'new'
      drag.current = { ...place(e), rect, mode: full && mode === 'move' ? 'new' : mode, key: `rect ${newId()}` }
    }}>
      <div data-mode="move" tabIndex={0} role="group" aria-label="Chosen part. Arrow keys move it, with Shift they change its size." className={`pick-rect ${dim ? 'dim' : ''}`}
        style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` }}
        onKeyDown={(e) => {
          const [x, y] = { ArrowLeft: [-0.01, 0], ArrowRight: [0.01, 0], ArrowUp: [0, -0.01], ArrowDown: [0, 0.01] }[e.key] ?? [0, 0]
          if (!x && !y) return
          e.preventDefault()
          onChange(e.shiftKey
            ? { ...rect, width: clamp(rect.width + x, 0.02, 1 - rect.x), height: clamp(rect.height + y, 0.02, 1 - rect.y) }
            : { ...rect, x: clamp(rect.x + x, 0, 1 - rect.width), y: clamp(rect.y + y, 0, 1 - rect.height) }, 'rect keys')
        }}>
        {corners.map((c) => <i key={c} data-mode={c} className={c} />)}
      </div>
    </div>
  )
}
