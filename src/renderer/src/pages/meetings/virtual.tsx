import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { offsets, visibleRange } from './logic'

export interface ListHandle { scrollTo: (index: number, smooth?: boolean) => void; toEnd: () => void }

/** A long list that only builds the rows in view. Rows may have any height; what you read stays in place when others are measured. */
export function VirtualList<T extends { id: string }>({ items, estimate, render, handle, stick, onUserScroll, onEnd, className = '', label, tail }: {
  items: T[]
  estimate: (item: T, index: number, width: number) => number
  render: (item: T, index: number) => ReactNode
  handle?: Ref<ListHandle>
  /** Stay at the end while new rows arrive, until the person scrolls up */
  stick?: boolean
  onUserScroll?: () => void
  onEnd?: (atEnd: boolean) => void
  className?: string
  label: string
  tail?: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const heights = useRef(new Map<string, number>())
  const width = useRef(600)
  const [version, bump] = useReducer((n: number) => n + 1, 0)
  const [scroll, setScroll] = useState({ top: 0, view: 800 })
  const anchor = useRef<{ id: string; dy: number } | null>(null)
  const goal = useRef<{ index: number; until: number } | null>(null)
  const atEnd = useRef(true)

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const tops = useMemo(() => offsets(items.length, (i) => heights.current.get(items[i].id) ?? estimate(items[i], i, width.current)), [items, version])
  const [from, to] = visibleRange(tops, scroll.top, scroll.view)

  const read = useCallback(() => {
    const el = box.current!
    const top = el.scrollTop
    const [first] = visibleRange(tops, top, 1, 0)
    anchor.current = items[first] ? { id: items[first].id, dy: top - tops[first] } : null
    const end = el.scrollHeight - top - el.clientHeight < 40
    if (end !== atEnd.current) onEnd?.(end)
    atEnd.current = end
    setScroll((s) => (Math.abs(s.top - top) < 1 && s.view === el.clientHeight ? s : { top, view: el.clientHeight }))
  }, [items, tops, onEnd])

  const goalTop = (index: number): number => Math.max(0, tops[index] - box.current!.clientHeight * 0.28)

  useLayoutEffect(() => {
    const el = box.current!
    let want: number | null = null
    if (goal.current && performance.now() < goal.current.until) want = goalTop(goal.current.index)
    else if (stick && atEnd.current) want = el.scrollHeight
    else if (anchor.current) {
      const { id, dy } = anchor.current
      const i = items.findIndex((x) => x.id === id)
      if (i >= 0) want = tops[i] + dy
    }
    if (want !== null && Math.abs(want - el.scrollTop) > 1) el.scrollTop = want
    read()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tops])

  useLayoutEffect(() => {
    const observer = new ResizeObserver((entries) => {
      let changed = false
      for (const { target } of entries) {
        if (target === box.current) {
          if (Math.abs(target.clientWidth - width.current) > 1) {
            width.current = target.clientWidth
            heights.current.clear()
            for (const row of body.current!.children) heights.current.set((row as HTMLElement).dataset.id!, (row as HTMLElement).offsetHeight)
          }
          changed = true
        } else {
          const { id } = (target as HTMLElement).dataset
          const h = (target as HTMLElement).offsetHeight
          if (id && h && heights.current.get(id) !== h) {
            heights.current.set(id, h)
            changed = true
          }
        }
      }
      if (changed) flushSync(bump)
    })
    observer.observe(box.current!)
    rows.current = observer
    for (const row of body.current!.children) observer.observe(row)
    return () => observer.disconnect()
  }, [])
  const rows = useRef<ResizeObserver | null>(null)
  const watch = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    rows.current?.observe(el)
    return () => rows.current?.unobserve(el)
  }, [])

  useImperativeHandle(handle, () => ({
    scrollTo(index, smooth) {
      if (index < 0 || index >= items.length) return
      const el = box.current!
      const top = goalTop(index)
      const near = Math.abs(top - el.scrollTop) < el.clientHeight * 1.5
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
      if (smooth && near && !calm) return el.scrollTo({ top, behavior: 'smooth' })
      goal.current = { index, until: performance.now() + 300 }
      el.scrollTop = top
      read()
    },
    toEnd() {
      atEnd.current = true
      onEnd?.(true)
      box.current!.scrollTop = box.current!.scrollHeight
    }
  }))

  const user = (): void => {
    goal.current = null
    onUserScroll?.()
  }
  return (
    <div ref={box} className={`mt-scroll ${className}`} onScroll={read} onWheel={user} onTouchMove={user} onPointerDown={(e) => e.target === e.currentTarget && user()} tabIndex={0} role="region" aria-label={label}
      onKeyDown={(e) => /^(Page|Home|End|Arrow(Up|Down))/.test(e.key) && e.target === e.currentTarget && user()}>
      <div style={{ height: tops[items.length], position: 'relative' }}>
        <div ref={body} style={{ position: 'absolute', insetInline: 0, top: tops[from] }}>
          {items.slice(from, to).map((item, i) => <div key={item.id} data-id={item.id} ref={watch} className="mt-row-box">{render(item, from + i)}</div>)}
        </div>
      </div>
      {tail}
    </div>
  )
}
