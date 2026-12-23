import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import type { AspectRatio, Rect, Shot } from '@shared/types'
import { invoke } from '@/lib/api'
import { go } from '@/lib/route'
import { moveRect, resizeRect, type Handle } from '@/pages/recorder/region-math'
import { Button, Empty, errorText, Icon, Menu, Popover, Segmented, Slider, toast, toastError } from '@/ui'
import { gradients } from '@/video/engine/gradients'
import { fonts } from '@/video/engine/paint'
import { deleteShot } from '.'
import { boxOf, change, endStep, isPlain, layoutOf, noEdit, readEdit, redo, startHistory, undo, type Look, type Mark, type MarkKind, type ShotEdit } from './edit'
import { decode, encode, lineOf, onColor, render, stepRadius, textBox, textSize, thumbnail } from './render'
import { ToolIcon } from './tool-icons'

type Tool = 'move' | 'crop' | 'look' | MarkKind
const tools: [MarkKind | 'move', string, string][] = [
  ['move', 'Move', 'v'], ['arrow', 'Arrow', 'a'], ['box', 'Box', 'b'], ['line', 'Line', 'l'], ['pen', 'Pen', 'p'],
  ['text', 'Text', 't'], ['step', 'Numbered step', 'n'], ['highlight', 'Highlight', 'h'], ['blur', 'Blur', 'u']
]
/** These go into the picture, so they are the same in light and dark. */
const colors: [string, string][] = [['#e5352b', 'Red'], ['#f58a07', 'Orange'], ['#ffd60a', 'Yellow'], ['#1fa35b', 'Green'], ['#2470e8', 'Blue'], ['#1a1a1a', 'Black'], ['#ffffff', 'White']]
const handles: [Handle, number, number][] = [['nw', 0, 0], ['n', 0.5, 0], ['ne', 1, 0], ['e', 1, 0.5], ['se', 1, 1], ['s', 0.5, 1], ['sw', 0, 1], ['w', 0, 0.5]]
const isBox = (k: MarkKind): boolean => k === 'box' || k === 'highlight' || k === 'blur'
const stored = (key: string, first: string): string => localStorage.getItem(key) ?? first

function outline(m: Mark, scale: number): Rect {
  if (m.kind === 'text') return { x: m.points[0][0], y: m.points[0][1], ...textBox(m, scale) }
  if (m.kind === 'step') { const r = stepRadius(m, scale); return { x: m.points[0][0] - r, y: m.points[0][1] - r, width: 2 * r, height: 2 * r } }
  return boxOf(m.points)
}
/** Is this point on the drawing? `reach` is how far beside it still counts. */
function hits(m: Mark, [x, y]: [number, number], scale: number, reach: number): boolean {
  if (m.kind === 'arrow' || m.kind === 'line' || m.kind === 'pen') {
    const far = reach + lineOf(m, scale)
    return m.points.some(([ax, ay], i) => {
      const [bx, by] = m.points[i + 1] ?? [ax, ay]
      const [dx, dy] = [bx - ax, by - ay]
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
      return Math.hypot(x - ax - t * dx, y - ay - t * dy) <= far
    })
  }
  const r = outline(m, scale)
  return x >= r.x - reach && y >= r.y - reach && x <= r.x + r.width + reach && y <= r.y + r.height + reach
}

export default function Editor({ id }: { id: string }) {
  const [open, setOpen] = useState<{ shot: Shot; image: ImageBitmap; edit: ShotEdit } | null>(null)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    let image: ImageBitmap | undefined
    let over = false
    void invoke('screenshots:get', id).then(async ({ shot, png, edit }) => {
      image = await decode(png)
      if (over) image.close()
      else setOpen({ shot, image, edit: readEdit(edit) })
    }).catch((e) => setProblem(errorText(e)))
    return () => { over = true }
  }, [id])
  if (problem) return <Empty title="This screenshot can’t be opened"><p>{problem}</p><Button onClick={() => go('screenshots')}>Back to screenshots</Button></Empty>
  return open && <Work {...open} />
}

function Work({ shot, image, edit: first }: { shot: Shot; image: ImageBitmap; edit: ShotEdit }) {
  const [history, setHistory] = useState(() => startHistory(first))
  const edit = history.now
  const [tool, setTool] = useState<Tool>('move')
  const [color, setColor] = useState(() => stored('shot-color', colors[0][0]))
  const [size, setSize] = useState(() => Math.min(3, Math.max(1, Number(stored('shot-size', '2')) || 2)))
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [cropping, setCropping] = useState<Rect | null>(null)
  const [busy, setBusy] = useState(false)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  const stage = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<((p: [number, number]) => void) | null>(null)
  const { scale } = shot

  const update = useCallback((fn: (e: ShotEdit) => ShotEdit, key: string | null = null) => setHistory((h) => change(h, fn(h.now), key)), [])
  const setMark = (id: string, patch: Partial<Mark>, key: string | null): void => update((e) => ({ ...e, marks: e.marks.map((m) => (m.id === id ? { ...m, ...patch } : m)) }), key)
  const setLook = (patch: Partial<Look>, key: string | null = null): void => update((e) => ({ ...e, look: { ...e.look, ...patch } }), key)

  // ---------- The picture on the page ----------
  useEffect(() => {
    const watch = new ResizeObserver(([e]) => setRoom({ width: e.contentRect.width, height: e.contentRect.height }))
    watch.observe(stage.current!)
    return () => watch.disconnect()
  }, [])
  // While the crop is chosen, all of the picture is there.
  const shown = useMemo(() => (cropping ? { ...edit, crop: null, look: { ...edit.look, background: null } } : edit), [edit, cropping])
  const at = layoutOf(shown, image.width, image.height)
  const fit = Math.max(0.01, Math.min((room.width - 48) / at.width, (room.height - 48) / at.height, 1 / Math.min(scale, devicePixelRatio)))
  useEffect(() => {
    if (!room.width) return
    const frame = requestAnimationFrame(() => {
      const done = render(image, shown, { scale, k: Math.min(1, fit * devicePixelRatio), without: editing })
      const c = canvas.current!
      c.width = done.width
      c.height = done.height
      c.getContext('2d')!.drawImage(done, 0, 0)
    })
    return () => cancelAnimationFrame(frame)
  }, [image, shown, scale, fit, editing, room.width])

  // ---------- Keeping it ----------
  const last = useRef({ edit, saved: first })
  last.current.edit = edit
  const keep = useCallback(async () => {
    const now = last.current.edit
    if (now === last.current.saved) return
    last.current.saved = now
    await invoke('screenshots:saveEdit', shot.id, isPlain(now) ? null : now, isPlain(now) ? null : await thumbnail(image, now, scale)).catch(toastError)
  }, [shot.id, image, scale])
  useEffect(() => {
    const timer = setTimeout(() => void keep(), 700)
    return () => clearTimeout(timer)
  }, [edit, keep])
  useEffect(() => () => void keep(), [keep])

  // ---------- Drawing ----------
  const point = (e: { clientX: number; clientY: number }): [number, number] => {
    const box = picture.current!.getBoundingClientRect()
    return [(e.clientX - box.left) / fit - at.x + at.crop.x, (e.clientY - box.top) / fit - at.y + at.crop.y]
  }
  const toPage = (x: number, y: number): [number, number] => [(x - at.crop.x + at.x) * fit, (y - at.crop.y + at.y) * fit]
  const grab = (e: PointerEvent, move: (p: [number, number]) => void): void => {
    e.stopPropagation()
    picture.current!.setPointerCapture(e.pointerId)
    drag.current = move
  }
  const endText = (): void => {
    if (!editing) return
    const m = edit.marks.find((x) => x.id === editing)
    setEditing(null)
    if (!m?.text?.trim()) {
      update((e) => ({ ...e, marks: e.marks.filter((x) => x.id !== editing) }), `text-${editing}`)
      setSelected(null)
    }
    setHistory(endStep)
  }
  const startMove = (e: PointerEvent, m: Mark): void => {
    const from = point(e)
    setSelected(m.id)
    grab(e, ([x, y]) => setMark(m.id, { points: m.points.map(([a, b]) => [a + x - from[0], b + y - from[1]]) }, `move-${m.id}`))
  }
  const down = (e: PointerEvent): void => {
    if (e.button !== 0 || cropping) return
    if (editing) return endText()
    const p = point(e)
    const hit = [...edit.marks].reverse().find((m) => hits(m, p, scale, 6 / fit))
    if (tool === 'move' || tool === 'look' || tool === 'crop') return hit ? startMove(e, hit) : setSelected(null)
    if (tool === 'text' && hit?.kind === 'text') { e.preventDefault(); setSelected(hit.id); return setEditing(hit.id) }
    const mark: Mark = { id: crypto.randomUUID(), kind: tool, points: [p], color: tool === 'highlight' && color === '#1a1a1a' ? '#ffd60a' : color, size }
    if (tool === 'text') {
      // Keeps the focus for the box that opens
      e.preventDefault()
      mark.points = [[p[0], p[1] - textSize(mark, scale) * 0.62]]
      mark.text = ''
      update((x) => ({ ...x, marks: [...x.marks, mark] }), `text-${mark.id}`)
      setSelected(mark.id)
      return setEditing(mark.id)
    }
    const key = `draw-${mark.id}`
    if (tool === 'step') {
      update((x) => ({ ...x, marks: [...x.marks, mark] }), key)
      return startMove(e, mark)
    }
    setSelected(null)
    grab(e, (q) => {
      const points: Mark['points'] = tool === 'pen' ? (mark.points = [...mark.points, q]) : [p, snap(p, q, tool, shift.current)]
      if (tool !== 'pen' && Math.hypot(q[0] - p[0], q[1] - p[1]) < 4 / fit) return
      update((x) => ({ ...x, marks: [...x.marks.filter((m) => m.id !== mark.id), { ...mark, points }] }), key)
      if (tool !== 'pen') setSelected(mark.id)
    })
  }
  const shift = useRef(false)
  const up = (): void => { drag.current = null; setHistory(endStep) }

  const remove = (id: string): void => { update((e) => ({ ...e, marks: e.marks.filter((m) => m.id !== id) })); setSelected(null) }
  const choose = (next: Tool): void => {
    endText()
    if (next === 'crop') { setCropping(layoutOf(edit, image.width, image.height).crop); setSelected(null) } else setCropping(null)
    setTool(next)
  }
  const applyCrop = (): void => {
    if (!cropping) return
    const whole = cropping.width >= image.width - 0.5 && cropping.height >= image.height - 0.5
    update((e) => ({ ...e, crop: whole ? null : cropping }))
    choose('move')
  }

  // ---------- Copy and save ----------
  const finish = async (work: (canvas: OffscreenCanvas) => Promise<void>): Promise<void> => {
    setBusy(true)
    try { await work(render(image, edit, { scale })) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const copy = (): void => void finish(async (c) => { await invoke('files:copyImage', await encode(c, 'png')); toast('Copied', { kind: 'ok' }) })
  const saveAs = (format: 'png' | 'jpg' | 'webp'): void => void finish(async (c) => {
    if (await invoke('screenshots:saveAs', shot.id, format, await encode(c, format))) toast('Saved. The original is unchanged.', { kind: 'ok' })
  })

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      shift.current = e.shiftKey
      if (e.type === 'keyup' || document.querySelector('dialog[open], :popover-open')) return
      if (e.target instanceof HTMLTextAreaElement) return
      const typed = e.key.toLowerCase()
      if (e.ctrlKey || e.metaKey) {
        if (typed === 'z') { e.preventDefault(); setSelected(null); setHistory(e.shiftKey ? redo : undo) }
        else if (typed === 'y') { e.preventDefault(); setSelected(null); setHistory(redo) }
        else if (typed === 'c') { e.preventDefault(); copy() }
        else if (typed === 's') { e.preventDefault(); saveAs('png') }
        return
      }
      if (e.altKey) return
      if (cropping && e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) return applyCrop()
      if (e.key === 'Escape') return tool === 'move' ? setSelected(null) : choose('move')
      if (selected && (e.key === 'Delete' || e.key === 'Backspace')) return remove(selected)
      const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
      const m = edit.marks.find((x) => x.id === selected)
      if (by && m && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault()
        const step = (e.shiftKey ? 10 : 1) * scale
        return setMark(m.id, { points: m.points.map(([x, y]) => [x + by[0] * step, y + by[1] * step]) }, `keys-${m.id}`)
      }
      const next = typed === 'c' ? 'crop' : tools.find((t) => t[2] === typed)?.[0]
      if (next) choose(next)
    }
    addEventListener('keydown', key)
    addEventListener('keyup', key)
    return () => { removeEventListener('keydown', key); removeEventListener('keyup', key) }
  })

  const current = edit.marks.find((m) => m.id === selected)
  const drawing = tool !== 'move' && tool !== 'crop' && tool !== 'look' ? tool : current?.kind
  const paint = (patch: { color?: string; size?: number }): void => {
    if (patch.color) { setColor(patch.color); localStorage.setItem('shot-color', patch.color) }
    if (patch.size) { setSize(patch.size); localStorage.setItem('shot-size', String(patch.size)) }
    if (current) setMark(current.id, patch, null)
  }
  const typing = edit.marks.find((m) => m.id === editing)
  const box = current && !editing && !cropping ? outline(current, scale) : null
  const corners: [number, number][] = !current || !box ? [] : isBox(current.kind) ? [[0, 0], [1, 0], [0, 1], [1, 1]] : current.kind === 'arrow' || current.kind === 'line' ? [[0, 0], [1, 1]] : []
  const crop = cropping && { ...cropping, p: toPage(cropping.x, cropping.y), w: cropping.width * fit, h: cropping.height * fit }
  const { look } = edit

  return (
    <div className="sed">
      <header className="sed-head">
        <Button kind="quiet" icon aria-label="Back to screenshots" title="Back" onClick={() => go('screenshots')}><Icon name="back" /></Button>
        <h1 title={shot.file}>{shot.name}</h1>
        <Button kind="quiet" icon aria-label="Undo" title="Undo" disabled={!history.past.length} onClick={() => { setSelected(null); setHistory(undo) }}><Icon name="undo" /></Button>
        <Button kind="quiet" icon aria-label="Redo" title="Redo" disabled={!history.future.length} onClick={() => { setSelected(null); setHistory(redo) }}><Icon name="redo" /></Button>
        <Menu label="More" items={[
          { label: 'Back to the original', icon: 'refresh', disabled: isPlain(edit), onSelect: () => { choose('move'); setSelected(null); update(() => noEdit) } },
          { label: 'Show in folder', icon: 'folder', onSelect: () => void invoke('screenshots:show', shot.id).catch(toastError) },
          '-', { label: 'Delete', icon: 'trash', danger: true, onSelect: () => void deleteShot(shot).then((gone) => { if (gone) { last.current.saved = last.current.edit; go('screenshots') } }) }
        ]} />
        <Menu label="Save as" button="Save as" buttonClass="btn" disabled={busy} items={[
          { label: 'PNG', onSelect: () => saveAs('png') }, { label: 'JPEG', onSelect: () => saveAs('jpg') }, { label: 'WebP', onSelect: () => saveAs('webp') }
        ]} />
        <Button kind="primary" disabled={busy} onClick={copy}>Copy</Button>
      </header>

      <div className="sed-stage" ref={stage}>
        <div ref={picture} className="sed-picture" style={{ width: at.width * fit, height: at.height * fit, cursor: tool === 'text' ? 'text' : drawing && tool !== 'move' ? 'crosshair' : 'default' }}
          onPointerDown={down} onPointerMove={(e) => drag.current?.(point(e))} onPointerUp={up} onPointerCancel={up}
          onDoubleClick={() => { if (current?.kind === 'text') setEditing(current.id) }}>
          <canvas ref={canvas} role="img" aria-label="The screenshot with your changes" />
          <svg>
            {box && current && (() => {
              const [x, y] = toPage(box.x, box.y)
              const line = current.kind === 'arrow' || current.kind === 'line'
              return <>
                {!line && <rect className="sed-select" x={x - 4} y={y - 4} width={box.width * fit + 8} height={box.height * fit + 8} rx="4" />}
                {corners.map(([i, j]) => {
                  const [hx, hy] = toPage(current.points[i][0], current.points[j][1])
                  return <circle key={`${i}${j}`} className="sed-handle" cx={hx} cy={hy} r="6" style={{ cursor: 'grab' }}
                    onPointerDown={(e) => grab(e, ([px, py]) => setMark(current.id, { points: current.points.map((q, n) => [n === i ? px : q[0], n === j ? py : q[1]]) }, `size-${current.id}`))} />
                })}
              </>
            })()}
            {crop && cropping && <>
              <path className="sed-cropshade" d={`M0 0H${at.width * fit}V${at.height * fit}H0zM${crop.p[0]} ${crop.p[1]}h${crop.w}v${crop.h}h${-crop.w}z`} />
              <rect className="sed-crop" x={crop.p[0]} y={crop.p[1]} width={crop.w} height={crop.h} fill="transparent" pointerEvents="all" style={{ cursor: 'move', fill: 'transparent' }}
                onPointerDown={(e) => { const [x, y] = point(e); grab(e, ([a, b]) => setCropping(moveRect(cropping, a - x, b - y, image))) }} />
              {handles.map(([h, x, y]) => <circle key={h} className="sed-handle" cx={crop.p[0] + x * crop.w} cy={crop.p[1] + y * crop.h} r="7" style={{ cursor: `${h}-resize` }}
                onPointerDown={(e) => { const [a, b] = point(e); grab(e, ([c, d]) => setCropping(resizeRect(cropping, h, c - a, d - b, image, null))) }} />)}
            </>}
          </svg>
          {typing && <textarea key={typing.id} className="sed-text" autoFocus aria-label="Text on the picture" spellCheck={false} rows={1} value={typing.text}
            style={{ left: toPage(...typing.points[0])[0], top: toPage(...typing.points[0])[1], fontSize: textSize(typing, scale) * fit, fontFamily: fonts, color: typing.color, textShadow: `0 0 2px ${onColor(typing.color)}` }}
            onPointerDown={(e) => e.stopPropagation()} onChange={(e) => setMark(typing.id, { text: e.target.value }, `text-${typing.id}`)}
            onKeyDown={(e) => { if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); e.stopPropagation(); endText() } }} onBlur={endText} />}
        </div>
      </div>

      <div className="sed-tools">
        <div className="sed-row">
          {cropping ? <><Button kind="quiet" onClick={() => choose('move')}>Cancel</Button><Button onClick={applyCrop}>Crop to {Math.round(cropping.width)} × {Math.round(cropping.height)}</Button></>
            : tool === 'look' ? <div className="sed-look">
              <div className="sed-row" role="group" aria-label="Background">
                <button type="button" className="sed-swatch none" aria-label="No background" title="None" aria-pressed={!look.background} onClick={() => setLook({ background: null })} />
                {gradients.map((g) => <button type="button" key={g.id} className="sed-swatch" style={{ background: g.css }} aria-label={g.name} title={g.name} aria-pressed={look.background === g.id} onClick={() => setLook({ background: g.id })} />)}
              </div>
              {look.background && <>
                <Segmented<AspectRatio> label="Shape" value={look.aspect} options={[['source', 'Auto'], ['16:9', '16:9'], ['4:3', '4:3'], ['1:1', '1:1'], ['9:16', '9:16']]} onChange={(aspect) => setLook({ aspect })} />
                <Popover label="Adjust" button="Adjust" buttonClass="btn quiet"><div className="sed-adjust">
                <label>Space<Slider label="Space around the picture" value={look.padding} max={0.3} onChange={(padding) => setLook({ padding }, 'padding')} /></label>
                <label>Corners<Slider label="Rounded corners" value={look.radius} max={0.1} step={0.005} onChange={(radius) => setLook({ radius }, 'radius')} /></label>
                <label>Shadow<Slider label="Shadow" value={look.shadow} onChange={(shadow) => setLook({ shadow }, 'shadow')} /></label>
                </div></Popover>
              </>}
            </div>
              : drawing === 'blur' ? <span className="hint">Drag over what nobody should see. It is removed from the copy, not from your original.</span>
                : drawing && <>
                  {colors.map(([c, name]) => <button type="button" key={c} className="sed-color" style={{ background: c }} aria-label={name} title={name} aria-pressed={(current?.color ?? color) === c} onClick={() => paint({ color: c })} />)}
                  {drawing !== 'highlight' && <Segmented label="Size" value={String(current?.size ?? size)} options={[['1', 'S'], ['2', 'M'], ['3', 'L']]} onChange={(v) => paint({ size: Number(v) })} />}
                </>}
        </div>
        <div className="sed-row sed-bar" role="toolbar" aria-label="Tools">
          {tools.map(([t, name, key]) => <Button key={t} kind="quiet" icon aria-label={name} title={`${name} (${key.toUpperCase()})`} aria-pressed={tool === t} onClick={() => choose(t)}><ToolIcon name={t} /></Button>)}
          <hr />
          <Button kind="quiet" icon aria-label="Crop" title="Crop (C)" aria-pressed={tool === 'crop'} onClick={() => choose('crop')}><Icon name="crop" /></Button>
          <Button kind="quiet" aria-pressed={tool === 'look'} onClick={() => { choose('look'); if (!look.background) setLook({ background: 'dusk' }) }}><Icon name="sparkle" />Background</Button>
        </div>
      </div>
    </div>
  )
}

/** With Shift: straight lines in steps of 45 degrees, and squares */
function snap(a: [number, number], b: [number, number], kind: MarkKind, on: boolean): [number, number] {
  if (!on) return b
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  if (isBox(kind)) { const s = Math.max(Math.abs(dx), Math.abs(dy)); return [a[0] + s * Math.sign(dx || 1), a[1] + s * Math.sign(dy || 1)] }
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
  const length = Math.hypot(dx, dy)
  return [a[0] + Math.cos(angle) * length, a[1] + Math.sin(angle) * length]
}
