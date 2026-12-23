import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Meeting, Segment } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, time } from '@/ui'
import { Elapsed } from './library'
import { appNames, edits, lasting, markAt, mergeSegments, SilenceWatch, speakerKeys, speakerName, type Draft } from './logic'
import { Icon, ModelOffer, typing, Writing } from './parts'
import { elapsedOf, fail, refreshActive, say, useModels, type Active } from './state'
import { inkOf } from './transcript'
import { VirtualList, type ListHandle } from './virtual'

const mac = /Mac/.test(navigator.platform)

/** Two meters, moved directly so that 10 updates a second don't redraw the page. */
function Levels({ paused }: { paused: boolean }) {
  const bars = useRef<Record<'mic' | 'system', HTMLElement | null>>({ mic: null, system: null })
  const [silent, setSilent] = useState({ mic: 0, system: 0 })
  useEffect(() => {
    const watch = { mic: new SilenceWatch(20), system: new SilenceWatch(60) }
    if (paused) {
      for (const k of ['mic', 'system'] as const) bars.current[k]?.style.setProperty('--level', '0')
      setSilent({ mic: 0, system: 0 })
      return
    }
    return on('meetings:level', (level) => {
      const now = performance.now() / 1000
      const next = { mic: watch.mic.feed(level.mic, now), system: watch.system.feed(level.system, now) }
      for (const k of ['mic', 'system'] as const) bars.current[k]?.style.setProperty('--level', String(Math.min(1, Math.sqrt(Math.max(0, level[k])) * 1.6)))
      setSilent((old) => (Math.floor(old.mic / 10) === Math.floor(next.mic / 10) && Math.floor(old.system / 10) === Math.floor(next.system / 10) ? old : next))
    })
  }, [paused])
  return (
    <div className="mt-levels">
      {(['mic', 'system'] as const).map((k) => (
        <div key={k} className={silent[k] ? 'quiet' : ''}>
          <Icon name={k === 'mic' ? 'dictation' : 'speaker'} /><span>{k === 'mic' ? 'You' : 'Others'}</span>
          <i className="mt-meter" ref={(el) => { bars.current[k] = el }} />
        </div>
      ))}
      {(silent.mic > 0 || silent.system > 0) && (
        <p role="status">
          <Icon name="warning" />
          {silent.mic > 0
            ? `Your microphone has been silent for ${lasting(silent.mic)}. Check that it is on and chosen in settings.`
            : `No sound from the others for ${lasting(silent.system)}. Check that the call plays on this computer.`}
        </p>
      )}
    </div>
  )
}

export function Live({ draft, meeting, active }: { draft: Draft; meeting: Meeting; active: Active }) {
  const [heard, setHeard] = useState<Segment[]>([])
  const [partial, setPartial] = useState('')
  const [behind, setBehind] = useState(false)
  const [stopping, setStopping] = useState(false)
  const list = useRef<ListHandle>(null)
  const { models } = useModels()
  useEffect(() => on('meetings:live', (e) => {
    if (e.id !== meeting.id) return
    setHeard((old) => mergeSegments(old, e.segments))
    setPartial(e.partial ?? '')
  }), [meeting.id])
  // The stored transcript is the truth: pieces it dropped (an echo of the loudspeakers) go here too, only newer ones stay.
  useEffect(() => {
    const last = meeting.transcript.segments.at(-1)?.start ?? -Infinity
    setHeard((old) => (old.length ? old.filter((s) => s.start > last + 2) : old))
  }, [meeting.transcript])
  const segments = mergeSegments(meeting.transcript.segments, heard)
  const keys = speakerKeys({ speakers: meeting.speakers, transcript: { segments } })

  const mark = useCallback(() => {
    const t = elapsedOf(active)
    const item = markAt(t)
    edits.highlight(draft, item)
    say({ text: `Marked ${time(t)}.`, action: { label: 'Undo', run: () => edits.removeHighlight(draft, item.id) } })
  }, [active, draft])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      const anywhere = (e.ctrlKey || e.metaKey) && e.key === 'Enter'
      const plain = e.key.toLowerCase() === 'm' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(e.target)
      if (e.repeat || (!anywhere && !plain)) return
      e.preventDefault()
      mark()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [mark])

  const pause = (): void => void invoke('meetings:pause', !active.paused).then(refreshActive, fail('That did not work.'))
  const stop = async (): Promise<void> => {
    setStopping(true)
    try {
      await draft.flush()
      await invoke('meetings:stop')
      await Promise.all([refreshActive(), draft.load()])
    } catch (error) {
      fail('The recording did not stop.')(error)
      setStopping(false)
    }
  }
  return (
    <div className="mt mt-live">
      <header className="mt-head">
        <Button kind="quiet" icon aria-label="All meetings" title="All meetings" onClick={() => go('meetings')}><Icon name="back" size={18} /></Button>
        <div className="mt-name">
          <Writing single className="mt-title" aria-label="Title" placeholder="Untitled meeting" value={meeting.title} onEdit={(t) => edits.title(draft, t)} />
          <p className="mt-meta">{meeting.app && <span>{appNames[meeting.app]}</span>}<span>The recording continues when you leave this page</span></p>
        </div>
      </header>
      <div className={active.paused ? 'mt-deck paused' : 'mt-deck'}>
        <div className="mt-elapsed"><i className="mt-dot" /><b><Elapsed active={active} /></b><span>{active.paused ? 'Paused' : 'Recording'}</span></div>
        <Levels paused={active.paused} />
        <div className="mt-buttons">
          <Button onClick={mark} title={`M, or ${mac ? 'Cmd' : 'Ctrl'}+Enter while writing notes`}><Icon name="mark" />Mark this moment{meeting.highlights.length > 0 && <small>{meeting.highlights.length}</small>}</Button>
          <Button disabled={stopping} onClick={pause}><Icon name={active.paused ? 'record' : 'pause'} />{active.paused ? 'Continue' : 'Pause'}</Button>
          <Button kind="primary" disabled={stopping} onClick={() => void stop()}><Icon name="stop" solid />{stopping ? 'Stopping' : 'Stop'}</Button>
        </div>
      </div>
      {(meeting.error || meeting.statusText) && <p className={meeting.error ? 'mt-notice mt-bad' : 'mt-notice'} role="status">{meeting.error ?? meeting.statusText}</p>}
      <div className="mt-split">
        <section className="mt-transcript" aria-label="Live transcript">
          {segments.length || partial ? (
            <VirtualList
              items={segments} handle={list} stick label="Live transcript" onEnd={(end) => setBehind(!end)}
              estimate={(s, _, width) => Math.ceil((s.text.length * 7) / Math.max(200, width * 0.75)) * 22 + 30}
              render={(s, i) => {
                const first = !i || segments[i - 1].speaker !== s.speaker
                const marked = meeting.highlights.some((h) => h.start < s.end && h.end > s.start)
                return (
                  <div className={`mt-says ${s.speaker === 'me' ? 'me' : ''} ${first ? 'first' : ''} ${marked ? 'marked' : ''}`} style={{ '--who': inkOf(s.speaker, keys) } as CSSProperties}>
                    {first && <h3>{speakerName(meeting.speakers, s.speaker)}<small>{time(s.start)}</small></h3>}
                    <p className="selectable">{s.text}</p>
                  </div>
                )
              }}
              tail={partial && <p className="mt-partial">{partial}</p>}
            />
          ) : (
            <div className="mt-nothing">
              <p>{active.paused ? 'Paused. Nothing is being recorded.' : 'Listening. Words appear here a few seconds after they are said.'}</p>
              <ModelOffer kind="speech" models={models}><p>The sound is being kept, but writing it out needs the speech model.</p></ModelOffer>
            </div>
          )}
          {behind && <Button className="mt-follow" onClick={() => list.current?.toEnd()}><Icon name="chevronDown" />Latest</Button>}
        </section>
        <aside className="mt-side">
          <h2>Your notes</h2>
          <Writing className="mt-notes" autoFocus aria-label="Your notes" placeholder="Only you see these. They help shape the summary." value={meeting.notes} onEdit={(t) => edits.notes(draft, t)} />
          <p className="hint mt-keys"><kbd>{mac ? 'Cmd' : 'Ctrl'}</kbd> <kbd>Enter</kbd> marks this moment</p>
        </aside>
      </div>
    </div>
  )
}
