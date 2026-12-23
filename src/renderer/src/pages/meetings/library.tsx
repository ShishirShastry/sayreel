import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { MeetingListItem } from '@shared/types'
import { on, invoke } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, Segmented, time } from '@/ui'
import { appNames, byDay, lasting, message } from './logic'
import { Ask, Icon, ModelOffer, typing } from './parts'
import { elapsedOf, importFile, startRecording, useModels, useRecording, type Active } from './state'

const clock = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

function Found({ text, query }: { text: string; query: string }): ReactNode {
  const words = query.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!words.length) return text
  return text.split(new RegExp(`(${words.join('|')})`, 'gi')).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))
}

export function Elapsed({ active }: { active: Active }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    tick(Date.now())
    const timer = setInterval(() => tick(Date.now()), 500)
    return () => clearInterval(timer)
  }, [active])
  return <>{time(elapsedOf(active, now))}</>
}

function Entry({ item, query, active }: { item: MeetingListItem; query: string; active: Active | null }) {
  const live = item.status === 'recording' && active?.id === item.id
  return (
    <li>
      <button type="button" className={`mt-entry ${item.status}`} onClick={() => go(`meetings/${encodeURIComponent(item.id)}`)}>
        <span className="mt-at">{clock(item.createdAt)}</span>
        <span className="mt-what">
          <strong><Found text={item.title || 'Untitled meeting'} query={query} /></strong>
          {live ? <span className="mt-state live">{active.paused ? 'Paused' : 'Recording now'}</span>
            : item.status === 'processing' ? <span className="mt-state busy">{item.statusText || 'Writing it out'}</span>
            : item.status === 'error' ? <span className="mt-state bad">{item.statusText || 'Something went wrong. Open it to try again.'}</span>
            : <span className="mt-preview"><Found text={item.preview || 'Nothing was said'} query={query} /></span>}
        </span>
        <span className="mt-long">{live ? <Elapsed active={active} /> : item.duration > 0 && lasting(item.duration)}{item.app && <small>{appNames[item.app]}</small>}</span>
      </button>
    </li>
  )
}

export function Library() {
  const [mode, setMode] = useState<'find' | 'ask'>('find')
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState<{ query: string; items: MeetingListItem[] } | null>(null)
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)
  const titles = useRef(new Map<string, string>())
  const search = useRef<HTMLInputElement>(null)
  const { models } = useModels()
  const active = useRecording()

  useEffect(() => {
    let stale = false
    const load = (): void => {
      invoke('meetings:list', query.trim() || undefined).then((items) => {
        if (stale) return
        for (const m of items) titles.current.set(m.id, m.title)
        setShown({ query, items })
        setError('')
      }, (e: unknown) => !stale && setError(message(e)))
    }
    let timer = setTimeout(load, query ? 120 : 0)
    const off = on('meetings:changed', () => { clearTimeout(timer); timer = setTimeout(load, 150) })
    return () => { stale = true; clearTimeout(timer); off() }
  }, [query])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      const find = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f'
      if (!find && (e.key !== '/' || typing(e.target))) return
      e.preventDefault()
      setMode('find')
      requestAnimationFrame(() => search.current?.focus())
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const days = useMemo(() => byDay(shown?.items ?? []), [shown])
  const start = async (): Promise<void> => {
    setStarting(true)
    await startRecording()
    setStarting(false)
  }
  const record = active
    ? <Button kind="primary" onClick={() => go(`meetings/${active.id}`)}><i className="mt-dot" />Recording, <Elapsed active={active} /></Button>
    : <Button kind="primary" disabled={starting} onClick={() => void start()}><Icon name="record" />Start recording</Button>
  const speech = <ModelOffer kind="speech" models={models}><p><b>One download to begin.</b> The speech model writes out what is said. It stays on this computer and works without internet.</p></ModelOffer>
  const none = shown && !shown.query && !shown.items.length

  return (
    <div className="mt mt-library">
      <div className="mt-sheet">
        <header className="mt-top">
          <h1>Meetings</h1>
          {!none && <><Button onClick={() => void importFile()}><Icon name="upload" />Import a file</Button>{record}</>}
        </header>
        {none ? (
          <div className="mt-first">
            <h2>Nothing written down yet</h2>
            <p>Start recording when a call begins. Your microphone and the sound of the call are written out here as people speak, and a summary follows when you stop.</p>
            {speech}
            <div className="mt-buttons">{record}<Button onClick={() => void importFile()}><Icon name="upload" />Import a file</Button></div>
            <p className="hint">Nothing leaves this computer. Tell the others that you are recording.</p>
          </div>
        ) : (
          <>
            {speech}
            <div className="mt-lookup">
              <Segmented label="What to do" value={mode} onChange={setMode} options={[['find', 'Search'], ['ask', 'Ask']]} />
              {mode === 'find' && (
                <div className="mt-find big">
                  <Icon name="search" />
                  <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} placeholder="Titles, notes and everything that was said" aria-label="Search meetings" />
                  {query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(''); search.current?.focus() }}><Icon name="close" /></button>}
                </div>
              )}
              {mode === 'ask' && <span className="hint">Across all meetings</span>}
            </div>
            {mode === 'ask' && <Ask id={null} titles={titles.current} models={models} autoFocus />}
            {error && <p className="mt-bad">Your meetings could not be read. {error}</p>}
            {shown?.query.trim() && !shown.items.length && <p className="mt-nothing">No meeting mentions “{shown.query.trim()}”.</p>}
            <div className="mt-days">
              {days.map((d) => (
                <section key={d.key} aria-label={`${d.label}, ${d.detail}`}>
                  <h2>{d.label}<small>{d.detail}</small></h2>
                  <ul>{d.items.map((m) => <Entry key={m.id} item={m} query={shown!.query} active={active} />)}</ul>
                </section>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
