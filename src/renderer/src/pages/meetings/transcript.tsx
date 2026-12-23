import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Meeting, Segment, TranslatedLine } from '@shared/types'
import { Button, time } from '@/ui'
import { edits, findAll, newSpeakerKey, segmentAt, speakerKeys, speakerName, translationOf, uid, wordSpans, type Draft, type Match } from './logic'
import { Icon, Popover, typing } from './parts'
import { player, say, usePlayer } from './state'
import { VirtualList, type ListHandle } from './virtual'

/** Fixed colour for each person: "me" is the accent, others take the next ink. */
export const inkOf = (key: string | undefined, keys: string[]): string => {
  if (!key) return 'var(--ink-3)'
  const others = keys.filter((k) => k !== 'me')
  return key === 'me' ? 'var(--accent)' : `var(--mt-ink-${(Math.max(0, others.indexOf(key)) % 6) + 1})`
}

/** Cuts the text at words and at found passages, so both can be shown. */
function pieces(segment: Segment, spans: [number, number][] | null, found: Match[] | undefined, current: Match | null, word: number): ReactNode {
  const { text } = segment
  if (!spans && !found) return text
  const cuts = new Set([0, text.length])
  spans?.forEach(([a, b]) => cuts.add(a).add(b))
  found?.forEach((m) => cuts.add(m.from).add(m.to))
  const at = [...cuts].sort((a, b) => a - b)
  let w = 0
  return at.slice(0, -1).map((a, i) => {
    const b = at[i + 1]
    while (spans && w < spans.length && spans[w][1] <= a) w++
    const inWord = spans && w < spans.length && spans[w][0] <= a ? w : undefined
    const hit = found?.find((m) => m.from <= a && m.to >= b)
    const now = inWord !== undefined && inWord === word
    const part = text.slice(a, b)
    const inner = hit ? <mark key={a} className={hit === current ? 'now' : undefined}>{part}</mark> : part
    return inWord === undefined ? inner : <span key={a} data-w={inWord} className={now ? 'mt-now' : undefined}>{inner}</span>
  })
}

function Correct({ segment, onDone }: { segment: Segment; onDone: (text: string | null) => void }) {
  const [text, setText] = useState(segment.text)
  const latest = useRef(text)
  latest.current = text
  const finished = useRef(false)
  const finish = useRef((save: boolean): void => {
    if (finished.current) return
    finished.current = true
    const next = latest.current.trim()
    onDone(save && next && next !== segment.text ? next : null)
  })
  // Scrolling the row away or leaving the page keeps the correction too.
  useLayoutEffect(() => { finished.current = false; return () => finish.current(true) }, [])
  return (
    <textarea
      className="mt-correct" autoFocus value={text} aria-label="Correct the text"
      onFocus={(e) => e.target.setSelectionRange(text.length, text.length)}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => finish.current(true)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') finish.current(false)
        else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); finish.current(true) }
      }}
    />
  )
}

interface RowProps {
  segment: Segment
  next: number
  first: boolean
  name: string
  ink: string
  marked: boolean
  found?: Match[]
  current: Match | null
  flash: boolean
  editing: boolean
  locked: boolean
  /** undefined: no translation is shown. null: this line has none yet */
  other?: TranslatedLine | null
  language?: string
  onEdit: (id: string | null, text?: string | null) => void
  onWho: (segment: Segment, anchor: Element) => void
  onMark: (segment: Segment) => void
}
const Row = memo(function Row({ segment, next, first, name, ink, marked, found, current, flash, editing, locked, other, language, onEdit, onWho, onMark }: RowProps) {
  const active = usePlayer((s) => s.t > 0 && s.t >= segment.start && s.t < next)
  const word = usePlayer((s) => {
    if (!segment.words || s.t <= 0 || s.t < segment.start || s.t >= next) return -1
    let i = -1
    while (i + 1 < segment.words.length && segment.words[i + 1].start <= s.t) i++
    return i
  })
  const spans = useMemo(() => wordSpans(segment.text, segment.words), [segment])
  const cls = ['mt-row', first && 'first', active && 'active', marked && 'marked', flash && 'flash'].filter(Boolean).join(' ')
  return (
    <div className={cls} style={{ '--who': ink } as CSSProperties} aria-current={active || undefined}>
      <button type="button" className="mt-time" aria-label={`Go to ${time(segment.start)}`} onClick={() => player.seek(segment.start)}>{time(segment.start)}</button>
      <div className="mt-said">
        {first && <button type="button" className="mt-who" disabled={locked} title="Change who said this" onClick={(e) => onWho(segment, e.currentTarget)}>{name}</button>}
        <div className={other === undefined ? undefined : 'mt-pair'}>
        {editing ? <Correct segment={segment} onDone={(text) => onEdit(null, text)} /> : (
          <p
            className="selectable"
            onClick={(e) => {
              if (!getSelection()?.isCollapsed) return
              const w = (e.target as Element).closest<HTMLElement>('[data-w]')?.dataset.w
              player.seek(w === undefined ? segment.start : segment.words![Number(w)].start)
            }}
            onDoubleClick={() => { if (!locked) { getSelection()?.removeAllRanges(); onEdit(segment.id) } }}
          >{pieces(segment, spans, found, current, word)}</p>
        )}
        {other !== undefined && (
          <p className="mt-other selectable" lang={language} dir="auto">
            {other?.text ?? <i>Not translated yet</i>}
            {other?.check && <small className="mt-check-line" title={other.check}><Icon name="warning" size={13} />Check this line. {other.check}</small>}
          </p>
        )}
        </div>
      </div>
      {!locked && !editing && (
        <div className="mt-tools">
          <button type="button" title="Correct the text" aria-label="Correct the text" onClick={() => onEdit(segment.id)}><Icon name="edit" /></button>
          <button type="button" title="Change who said this" aria-label="Change who said this" onClick={(e) => onWho(segment, e.currentTarget)}><Icon name="user" /></button>
          <button type="button" title="Add to highlights" aria-label="Add to highlights" onClick={() => onMark(segment)}><Icon name="mark" solid={marked} /></button>
        </div>
      )}
    </div>
  )
})

function Who({ draft, meeting, segment, anchor, onClose }: { draft: Draft; meeting: Meeting; segment: Segment; anchor: Element; onClose: () => void }) {
  const keys = speakerKeys(meeting)
  const [name, setName] = useState(meeting.speakers[segment.speaker ?? ''] ?? '')
  const { segments } = meeting.transcript
  const at = segments.findIndex((s) => s.id === segment.id)
  let [from, to] = [at, at + 1]
  while (from > 0 && segments[from - 1].speaker === segment.speaker) from--
  while (to < segments.length && segments[to].speaker === segment.speaker) to++
  const turn = segments.slice(from, to).map((s) => s.id)
  const [whole, setWhole] = useState(false)
  const assign = (key: string): void => {
    edits.reassign(draft, whole ? turn : [segment.id], key)
    onClose()
  }
  const save = (): void => {
    if (segment.speaker && name.trim() && name.trim() !== meeting.speakers[segment.speaker]) edits.rename(draft, segment.speaker, name.trim())
    onClose()
  }
  return (
    <Popover anchor={anchor} onClose={onClose} label="Who said this">
      {segment.speaker && (
        <form className="mt-rename" onSubmit={(e) => { e.preventDefault(); save() }}>
          <label htmlFor="mt-name">Name, everywhere in this meeting</label>
          <div>
            <input id="mt-name" className="input" autoFocus placeholder={speakerName({}, segment.speaker)} value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
            <Button type="submit">Rename</Button>
          </div>
        </form>
      )}
      <h4>Someone else said this</h4>
      {turn.length > 1 && <label className="mt-check"><input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} /> Move all {turn.length} parts in a row</label>}
      {keys.filter((k) => k !== segment.speaker).map((k) => (
        <button type="button" className="mt-item" key={k} onClick={() => assign(k)}><i style={{ background: inkOf(k, keys) }} />{speakerName(meeting.speakers, k)}</button>
      ))}
      <button type="button" className="mt-item" onClick={() => {
        const key = newSpeakerKey(keys)
        edits.rename(draft, key, speakerName({}, key))
        assign(key)
      }}><i className="new" />A new person</button>
    </Popover>
  )
}

export function TranscriptView({ draft, meeting }: { draft: Draft; meeting: Meeting }) {
  const { segments } = meeting.transcript
  const list = useRef<ListHandle>(null)
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [hit, setHit] = useState(0)
  const [editing, setEditing] = useState<string | null>(null)
  const [who, setWho] = useState<{ segment: Segment; anchor: Element } | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const playing = usePlayer((s) => s.playing)
  const follow = usePlayer((s) => s.follow)
  const reveal = usePlayer((s) => s.reveal)
  const locked = meeting.status !== 'ready'
  const keys = useMemo(() => speakerKeys(meeting), [meeting.speakers, segments])
  const matches = useMemo(() => findAll(segments, query), [segments, query])
  const byRow = useMemo(() => {
    const rows = new Map<number, Match[]>()
    for (const m of matches) rows.set(m.row, [...(rows.get(m.row) ?? []), m])
    return rows
  }, [matches])
  const translated = meeting.translateTo ? meeting.translations?.[meeting.translateTo] : undefined
  const current = matches[Math.min(hit, matches.length - 1)] ?? null

  useEffect(() => { if (current) { usePlayer.setState({ follow: false }); list.current?.scrollTo(current.row) } }, [current?.row, current?.from, query])
  useEffect(() => {
    if (!reveal) return
    // Someone may point between two sentences; show the one that follows closely, else the one before.
    let i = Math.max(0, segmentAt(segments, reveal.t + 0.05))
    if (segments[i] && segments[i].end < reveal.t && segments[i + 1]?.start - reveal.t < 1.5) i++
    list.current?.scrollTo(i)
    setFlash(segments[i]?.id ?? null)
    const timer = setTimeout(() => setFlash(null), 1600)
    return () => clearTimeout(timer)
  }, [reveal])
  const latest = useRef(segments)
  latest.current = segments
  useEffect(() => {
    let last = -1
    return usePlayer.subscribe((s) => {
      if (!s.playing || !s.follow) { last = -1; return }
      const i = segmentAt(latest.current, s.t)
      if (i !== last && i >= 0) list.current?.scrollTo(i, true)
      last = i
    })
  }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      const find = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f'
      if (!find && (e.key !== '/' || typing(e.target) || e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      search.current?.focus()
      search.current?.select()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const editRow = useCallback((id: string | null, text?: string | null) => {
    if (id) return setEditing(id)
    setEditing((old) => {
      if (old && text) queueMicrotask(() => edits.text(draft, old, text))
      return null
    })
  }, [draft])
  const onWho = useCallback((segment: Segment, anchor: Element) => setWho({ segment, anchor }), [])
  const onMark = useCallback((s: Segment) => {
    const id = uid()
    edits.highlight(draft, { id, start: s.start, end: s.end })
    say({ text: 'Added to highlights.', action: { label: 'Undo', run: () => edits.removeHighlight(draft, id) } })
  }, [draft])
  const step = (d: number): void => setHit((h) => (matches.length ? (Math.min(h, matches.length - 1) + d + matches.length) % matches.length : 0))

  return (
    <section className="mt-transcript" aria-label="Transcript">
      <header className="mt-bar">
        <div className="mt-find">
          <Icon name="search" />
          <input
            ref={search} value={query} placeholder="Find in transcript" aria-label="Find in transcript"
            onChange={(e) => { setQuery(e.target.value); setHit(0) }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) }
              if (e.key === 'Escape') { setQuery(''); e.currentTarget.blur() }
            }}
          />
          {query.trim() && (
            <>
              <small aria-live="polite">{matches.length ? `${Math.min(hit, matches.length - 1) + 1} of ${matches.length}` : 'Not found'}</small>
              <button type="button" aria-label="Previous" disabled={!matches.length} onClick={() => step(-1)}><Icon name="up" /></button>
              <button type="button" aria-label="Next" disabled={!matches.length} onClick={() => step(1)}><Icon name="chevronDown" /></button>
            </>
          )}
        </div>
      </header>
      {segments.length ? (
        <VirtualList
          items={segments} handle={list} label="Transcript text"
          onUserScroll={() => usePlayer.getState().playing && usePlayer.setState({ follow: false })}
          estimate={(s, i, width) => Math.ceil((s.text.length * 7) / Math.max(200, width - 130)) * 24 * (translated ? 2 : 1) + 8 + (segments[i - 1]?.speaker !== s.speaker || !i ? 34 : 0)}
          render={(s, i) => (
            <Row
              segment={s} next={segments[i + 1]?.start ?? Infinity} first={!i || segments[i - 1].speaker !== s.speaker}
              name={speakerName(meeting.speakers, s.speaker)} ink={inkOf(s.speaker, keys)}
              marked={meeting.highlights.some((h) => h.start < s.end && h.end > s.start)}
              found={byRow.get(i)} current={current?.row === i ? current : null}
              flash={flash === s.id} editing={editing === s.id} locked={locked}
              other={translated ? translationOf(meeting, s) : undefined} language={meeting.translateTo ?? undefined}
              onEdit={editRow} onWho={onWho} onMark={onMark}
            />
          )}
        />
      ) : (
        <p className="mt-nothing">{meeting.status === 'processing' ? 'The transcript appears here when it is ready.' : 'Nobody was heard speaking in this recording.'}</p>
      )}
      {playing && !follow && <Button className="mt-follow" onClick={() => {
        usePlayer.setState({ follow: true })
        list.current?.scrollTo(segmentAt(segments, usePlayer.getState().t), true)
      }}>Follow along</Button>}
      {who && <Who {...{ draft, meeting }} segment={who.segment} anchor={who.anchor} onClose={() => setWho(null)} />}
    </section>
  )
}
