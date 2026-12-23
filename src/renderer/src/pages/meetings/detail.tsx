import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { ActionItem, Meeting, SummaryTemplate } from '@shared/types'
import { invoke } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, time } from '@/ui'
import { confirm, Menu, toast } from '@/ui/overlays'
import { Live } from './live'
import { appNames, edits, lasting, message, speakerKeys, speakerName, uid, type Draft } from './logic'
import { Markdown } from './markdown'
import { Ask, copy, Icon, ModelOffer, Writing } from './parts'
import { PlayerBar } from './playerbar'
import { dropDraft, fail, player, say, takeTarget, useActive, useDraft, useModels, usePlayer, useRecording } from './state'
import { TranscriptView } from './transcript'

type Tab = 'summary' | 'transcript' | 'highlights' | 'notes' | 'ask'
const names: Record<Tab, string> = { summary: 'Summary', transcript: 'Transcript', highlights: 'Highlights', notes: 'Notes', ask: 'Ask' }

export function Detail({ id }: { id: string }) {
  const { draft, meeting } = useDraft(id)
  const active = useRecording()
  const known = useActive((s) => s.known)
  const wasLive = useRef(false)
  if (active?.id === id) wasLive.current = true
  if (!meeting) {
    return (
      <div className="mt"><div className="mt-sheet">
        {draft.loadError && <div className="mt-first"><h2>This meeting can’t be opened</h2><p>{draft.loadError}</p><Button onClick={() => go('meetings')}>All meetings</Button></div>}
      </div></div>
    )
  }
  if (meeting.status === 'recording') {
    if (active?.id === id) return <Live draft={draft} meeting={meeting} active={active} />
    // Between the stop and the first step of writing out, the last words are still being stored.
    if (!known || wasLive.current) return <div className="mt">{known && <p className="mt-notice" role="status"><i className="mt-spin" />Finishing the recording</p>}</div>
  }
  return <Finished draft={draft} meeting={meeting} />
}

function Finished({ draft, meeting }: { draft: Draft; meeting: Meeting }) {
  const root = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(true)
  const [tab, setTab] = useState<Tab>('summary')
  const { models } = useModels()
  const { id } = meeting
  useEffect(() => {
    const observer = new ResizeObserver(([e]) => setWide(e.contentRect.width >= 860))
    observer.observe(root.current!)
    return () => observer.disconnect()
  }, [])
  const jump = (t: number): void => {
    if (!wide) setTab('transcript')
    player.seek(t, true)
  }
  useEffect(() => {
    const at = takeTarget(id)
    if (at === null) return
    if (root.current!.clientWidth < 860) setTab('transcript')
    player.seek(at, true)
  }, [id])

  const tabs = (Object.keys(names) as Tab[]).filter((t) => !wide || t !== 'transcript')
  const shown = tabs.includes(tab) ? tab : 'summary'
  const count = { highlights: meeting.highlights.length } as Partial<Record<Tab, number>>
  const move = (e: KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const next = tabs[(tabs.indexOf(shown) + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]
    setTab(next)
    document.getElementById(`mt-tab-${next}`)?.focus()
  }
  return (
    <div className="mt mt-detail" ref={root}>
      <Head draft={draft} meeting={meeting} />
      <Status meeting={meeting} />
      <div className={wide ? 'mt-split wide' : 'mt-split'}>
        <section className="mt-main">
          <div className="mt-tabs" role="tablist" aria-label="Parts of this meeting" onKeyDown={move}>
            {tabs.map((t) => (
              <button type="button" role="tab" key={t} id={`mt-tab-${t}`} aria-selected={t === shown} aria-controls="mt-panel" tabIndex={t === shown ? 0 : -1} onClick={() => setTab(t)}>
                {names[t]}{count[t] ? <small>{count[t]}</small> : null}
              </button>
            ))}
          </div>
          <div id="mt-panel" role="tabpanel" aria-labelledby={`mt-tab-${shown}`} className={`mt-panel ${shown}`}>
            {shown === 'summary' && <SummaryView {...{ draft, meeting, jump, models }} />}
            {shown === 'transcript' && <TranscriptView draft={draft} meeting={meeting} heading={false} />}
            {shown === 'highlights' && <Highlights {...{ draft, meeting }} />}
            {shown === 'notes' && <Writing className="mt-notes" aria-label="Your notes" placeholder="Your own notes. Only you see these." value={meeting.notes} onEdit={(t) => edits.notes(draft, t)} />}
            {shown === 'ask' && <Ask id={id} onJump={jump} models={models} autoFocus />}
          </div>
        </section>
        {wide && <TranscriptView draft={draft} meeting={meeting} heading />}
      </div>
      <PlayerBar draft={draft} meeting={meeting} />
    </div>
  )
}

function Head({ draft, meeting }: { draft: Draft; meeting: Meeting }) {
  const { id } = meeting
  const when = new Date(meeting.createdAt)
  const people = speakerKeys(meeting).filter((k) => meeting.transcript.segments.some((s) => s.speaker === k))
  const save = async (format: 'md' | 'txt' | 'srt' | 'docx' | 'json' | 'wav'): Promise<void> => {
    try {
      await draft.flush()
      const path = await invoke('meetings:export', id, format)
      if (path) say({ text: 'Saved.', action: { label: 'Show the file', run: () => void invoke('app:showInFolder', path).catch(fail('The folder did not open.')) } })
    } catch (error) {
      fail('The file was not saved.')(error)
    }
  }
  const take = async (what: 'summary' | 'transcript' | 'actions', done: string): Promise<void> => {
    await draft.flush()
    copy(id, what, done)
  }
  const redo = async (): Promise<void> => {
    if (!(await confirm({ title: 'Write the transcript again?', text: 'The recording is listened to once more. Corrections you made to the text are replaced.', action: 'Write again' }))) return
    await draft.flush()
    await invoke('meetings:retranscribe', id).catch(fail('That did not start.'))
  }
  const remove = async (): Promise<void> => {
    if (!(await confirm({ title: 'Delete this meeting?', text: 'The recording, transcript, summary and notes go to this computer’s bin.', action: 'Delete', danger: true }))) return
    try {
      await invoke('meetings:delete', id)
      dropDraft(id)
      go('meetings')
      toast('Meeting deleted.')
    } catch (error) {
      fail('The meeting was not deleted.')(error)
    }
  }
  return (
    <header className="mt-head">
      <Button kind="quiet" icon aria-label="All meetings" title="All meetings" onClick={() => go('meetings')}><Icon name="back" size={18} /></Button>
      <div className="mt-name">
        <Writing single className="mt-title" aria-label="Title" placeholder="Untitled meeting" value={meeting.title} onEdit={(t) => edits.title(draft, t)} />
        <p className="mt-meta">
          <span>{when.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}, {when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
          {meeting.duration > 0 && <span>{lasting(meeting.duration)}</span>}
          {meeting.app && <span>{appNames[meeting.app]}</span>}
          {people.length > 0 && <span>{people.map((k) => speakerName(meeting.speakers, k)).join(', ')}</span>}
          {draft.error && <span className="mt-bad" role="alert">Not saved yet, trying again. {draft.error}</span>}
        </p>
      </div>
      <Menu label="Copy" button={<><Icon name="copy" />Copy</>} items={[
        { label: 'Summary', disabled: !meeting.summary, onSelect: () => void take('summary', 'Summary copied.') },
        { label: 'Action items', disabled: !meeting.actions.length, onSelect: () => void take('actions', 'Action items copied.') },
        { label: 'Transcript', disabled: !meeting.transcript.segments.length, onSelect: () => void take('transcript', 'Transcript copied.') }
      ]} />
      <Menu label="Export" button={<><Icon name="download" />Export</>} items={[
        { label: 'Word document', onSelect: () => void save('docx') },
        { label: 'Markdown', onSelect: () => void save('md') },
        { label: 'Plain text', onSelect: () => void save('txt') },
        { label: 'Subtitles (SRT)', disabled: !meeting.transcript.segments.length, onSelect: () => void save('srt') },
        '-',
        { label: 'Audio (WAV)', disabled: !meeting.audioFile, onSelect: () => void save('wav') },
        { label: 'All data (JSON)', onSelect: () => void save('json') }
      ]} />
      <Menu label="More" items={[
        { label: 'Write the transcript again', icon: 'refresh', disabled: !meeting.audioFile || meeting.status === 'processing', onSelect: () => void redo() },
        '-',
        { label: 'Delete meeting', icon: 'trash', danger: true, onSelect: () => void remove() }
      ]} />
    </header>
  )
}

function Status({ meeting }: { meeting: Meeting }) {
  if (meeting.status === 'processing') return <p className="mt-notice mt-busy" role="status"><i className="mt-spin" />{meeting.statusText || 'Writing out what was said'}. You can already write notes.</p>
  if (meeting.status === 'error' || meeting.status === 'recording') {
    return (
      <div className="mt-notice" role="alert">
        <Icon name="warning" />
        <span>{meeting.status === 'recording' ? 'This recording was cut off. What was recorded is still here.' : meeting.error || 'This meeting could not be written out.'}</span>
        {(meeting.audioFile || meeting.status === 'recording') && <Button onClick={() => void invoke('meetings:retranscribe', meeting.id).catch(fail('That did not start.'))}>Try again</Button>}
      </div>
    )
  }
  return meeting.error ? <p className="mt-notice"><Icon name="warning" />{meeting.error}</p> : null
}

interface PartProps { draft: Draft; meeting: Meeting; jump: (t: number) => void; models: ReturnType<typeof useModels>['models'] }

function SummaryView({ draft, meeting, jump, models }: PartProps) {
  const { summary } = meeting
  const [templates, setTemplates] = useState<SummaryTemplate[]>([])
  const [usual, setUsual] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const [writing, setWriting] = useState(false)
  const [editing, setEditing] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    invoke('meetings:templates').then(setTemplates, fail('The kinds of summary could not be read.'))
    invoke('settings:get').then((s) => setUsual(s.meetings.templateId), () => {})
  }, [])
  const template = [chosen, summary?.templateId, usual, templates[0]?.id].find((t) => templates.some((x) => x.id === t)) ?? ''
  const hasModel = models?.some((m) => m.kind === 'text' && m.state === 'ready') ?? false
  const ready = meeting.status === 'ready' && meeting.transcript.segments.length > 0
  const write = async (): Promise<void> => {
    setWriting(true)
    setEditing(false)
    setProblem('')
    try {
      await draft.flush()
      draft.accept(await invoke('meetings:summarize', meeting.id, template || undefined))
      setChosen(null)
    } catch (error) {
      setProblem(message(error))
    }
    setWriting(false)
  }
  return (
    <>
      <div className="mt-write">
        {templates.length > 0 && <select className="mt-select" aria-label="Kind of summary" value={template} disabled={!ready || writing} onChange={(e) => setChosen(e.target.value)}>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>}
        <Button disabled={!ready || writing} onClick={() => void write()}>{writing ? <i className="mt-spin" /> : <Icon name={summary ? 'refresh' : 'edit'} />}{writing ? 'Writing' : summary ? 'Write again' : 'Write summary'}</Button>
        {summary && <Button kind="quiet" aria-pressed={editing} disabled={writing} onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Edit'}</Button>}
      </div>
      {problem && <p className="mt-bad" role="alert">The summary was not written. {problem}</p>}
      {summary?.source === 'basic' && (hasModel ? (
        <div className="mt-offer"><p className="mt-grow">This is only a selection of sentences from the transcript. The text model is ready, so it can now be written properly.</p><Button disabled={writing} onClick={() => void write()}>Write it now</Button></div>
      ) : (
        <ModelOffer kind="text" models={models}><p><b>Basic summary.</b> These are sentences picked from the transcript, because no text model is installed. With one, the summary is written in its own words, on this computer.</p></ModelOffer>
      ))}
      <div className={writing ? 'mt-text fading' : 'mt-text'}>
        {editing && summary ? <Writing className="mt-notes" autoFocus aria-label="Summary text" value={summary.markdown} onEdit={(t) => edits.summary(draft, t)} />
          : summary ? <Markdown text={summary.markdown} onJump={jump} />
          : <p className="mt-nothing">{meeting.status === 'processing' ? 'The summary follows once the transcript is ready.' : ready ? 'No summary yet.' : 'There is nothing to sum up.'}</p>}
      </div>
      <Actions {...{ draft, meeting, jump }} />
    </>
  )
}

function Actions({ draft, meeting, jump }: Omit<PartProps, 'models'>) {
  const [text, setText] = useState('')
  const before = useRef('')
  const open = meeting.actions.filter((a) => !a.done).length
  const add = (): void => {
    if (text.trim()) edits.action(draft, { id: uid(), text: text.trim(), done: false })
    setText('')
  }
  const remove = (item: ActionItem, index: number): void => {
    edits.removeAction(draft, item.id)
    say({ text: 'Action item removed.', action: { label: 'Undo', run: () => edits.restoreAction(draft, item, index) } })
  }
  return (
    <section className="mt-actions" aria-label="Action items">
      <h3>Action items{meeting.actions.length > 0 && <small>{open ? `${open} open` : 'all done'}</small>}</h3>
      <datalist id="mt-people">{speakerKeys(meeting).map((k) => <option key={k} value={speakerName(meeting.speakers, k)} />)}</datalist>
      <ul>
        {meeting.actions.map((a, i) => (
          <li key={a.id} className={a.done ? 'done' : ''}>
            <input type="checkbox" aria-label={`Done: ${a.text}`} checked={a.done} onChange={(e) => edits.action(draft, { ...a, done: e.target.checked })} />
            <Writing single value={a.text} aria-label="Action item" onEdit={(t) => edits.action(draft, { ...a, text: t })} onFocus={() => { before.current = a.text }} onBlur={(e) => { if (!e.target.value.trim()) remove({ ...a, text: before.current }, i) }} />
            <input className="mt-owner" list="mt-people" aria-label="Who does it" placeholder="Who" value={a.owner ?? ''} onChange={(e) => edits.action(draft, { ...a, owner: e.target.value || undefined })} />
            {a.at === undefined ? <span /> : <button type="button" className="mt-stamp" aria-label={`Go to ${time(a.at)}`} onClick={() => jump(a.at!)}>{time(a.at)}</button>}
            <button type="button" className="mt-x" aria-label="Remove" title="Remove" onClick={() => remove(a, i)}><Icon name="close" /></button>
          </li>
        ))}
        <li className="add">
          <Icon name="plus" />
          <input value={text} aria-label="New action item" placeholder="Add an action item" onChange={(e) => setText(e.target.value)} onBlur={add} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) add() }} />
        </li>
      </ul>
    </section>
  )
}

function Highlights({ draft, meeting }: Pick<PartProps, 'draft' | 'meeting'>) {
  const clip = usePlayer((s) => s.clip?.id)
  const available = usePlayer((s) => s.available)
  if (!meeting.highlights.length) return <p className="mt-nothing">No highlights yet. Press M while listening or recording to keep the last moments, or use the bookmark beside a sentence.</p>
  return (
    <ul className="mt-highlights">
      {meeting.highlights.map((h) => {
        const said = meeting.transcript.segments.filter((s) => s.start < h.end && s.end > h.start)
        const playing = clip === h.id
        return (
          <li key={h.id} className={playing ? 'playing' : ''}>
            <Button icon disabled={!available} aria-label={playing ? 'Stop' : 'Play this highlight'} title={playing ? 'Stop' : 'Play this highlight'} onClick={() => player.clip(h.id, h.start, h.end)}><Icon name={playing ? 'stop' : 'play'} solid /></Button>
            <div>
              <Writing single value={h.note ?? ''} aria-label="Note" placeholder="Add a note" onEdit={(t) => edits.highlight(draft, { ...h, note: t || undefined })} />
              <blockquote className="selectable">{said.length ? said.map((s) => <p key={s.id}><b>{speakerName(meeting.speakers, s.speaker)}</b> {s.text}</p>) : 'Nothing was said here.'}</blockquote>
            </div>
            <button type="button" className="mt-stamp" onClick={() => player.seek(h.start, true)}>{time(h.start)}</button>
            <button type="button" className="mt-x" aria-label="Remove highlight" title="Remove" onClick={() => {
              edits.removeHighlight(draft, h.id)
              say({ text: 'Highlight removed.', action: { label: 'Undo', run: () => edits.highlight(draft, h) } })
            }}><Icon name="close" /></button>
          </li>
        )
      })}
    </ul>
  )
}
