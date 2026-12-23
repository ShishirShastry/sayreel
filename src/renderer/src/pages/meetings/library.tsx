import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { MeetingListItem } from '@shared/types'
import { on, invoke } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, Menu, time } from '@/ui'
import { byDay, lasting, message } from './logic'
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
        <span className="mt-what">
          <strong><Found text={item.title || 'Untitled meeting'} query={query} /></strong>
          {live ? <span className="mt-state live">{active.paused ? 'Paused' : 'Recording now'}</span>
            : item.status === 'processing' ? <span className="mt-state busy">{item.statusText || 'Writing it out'}</span>
            : item.status === 'error' ? <span className="mt-state bad">{item.statusText || 'Something went wrong. Open it to try again.'}</span>
            : <span className="mt-preview"><Found text={item.preview || 'Nothing was said'} query={query} /></span>}
        </span>
        <span className="mt-long">{live ? <Elapsed active={active} /> : <>{clock(item.createdAt)}{item.duration > 0 && <small>{lasting(item.duration)}</small>}</>}</span>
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
      }, (e: unknown) => !stale && setError(`Your meetings could not be read. ${message(e)}`))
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
    ? <Button kind="primary" onClick={() => go(`meetings/${active.id}`)}><i className="mt-dot" /><Elapsed active={active} /></Button>
    : <Button kind="primary" aria-label="Start recording" disabled={starting} onClick={() => void start()}><Icon name="record" />Record</Button>
  const speech = <ModelOffer kind="speech" models={models}>Writing out what is said needs one download.</ModelOffer>
  const none = shown && !shown.query && !shown.items.length

  return (
    <div className="mt mt-library">
      <div className="mt-sheet">
        {none ? (
          <div className="mt-first">
            <h1>Meetings</h1>
            <p>Press Record when a call begins. You get everything that is said in writing, and a summary at the end.</p>
            <div className="mt-buttons">{record}<Button kind="quiet" onClick={() => void importFile()}>Import a file</Button></div>
            {speech}
            <p className="mt-hint">It all stays on this computer. Tell the others that you are recording.</p>
          </div>
        ) : (
          <>
            <header className="mt-top">
              <h1>Meetings</h1>
              <Menu label="More" items={[
                { label: 'Import a file', icon: 'upload', onSelect: () => void importFile() },
                { label: 'Ask all meetings', icon: 'sparkle', onSelect: () => setMode('ask') },
                { label: 'All conversations as a Word file', icon: 'download', onSelect: () => void invoke('meetings:exportAll').catch((e: unknown) => setError(message(e))) }
              ]} />
              {record}
            </header>
            {speech}
            {mode === 'ask' ? (
              <div className="mt-askall">
                <Button kind="quiet" onClick={() => setMode('find')}><Icon name="back" />Back to the list</Button>
                <Ask id={null} titles={titles.current} models={models} autoFocus />
              </div>
            ) : (
              <>
                <div className="mt-find big">
                  <Icon name="search" />
                  <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} placeholder="Search everything that was said" aria-label="Search meetings" />
                  {query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(''); search.current?.focus() }}><Icon name="close" /></button>}
                </div>
                {error && <p className="mt-bad">{error}</p>}
                {shown?.query.trim() && !shown.items.length && <p className="mt-nothing">No meeting mentions “{shown.query.trim()}”.</p>}
                <div className="mt-days">
                  {days.map((d) => (
                    <section key={d.key} aria-label={`${d.label}, ${d.detail}`}>
                      <h2>{d.label}{d.label !== 'Today' && d.label !== 'Yesterday' && `, ${d.detail}`}</h2>
                      <ul>{d.items.map((m) => <Entry key={m.id} item={m} query={shown!.query} active={active} />)}</ul>
                    </section>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
