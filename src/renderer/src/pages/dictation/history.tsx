import { useState } from 'react'
import type { DictationEntry, Settings } from '@shared/types'
import { invoke } from '@/lib/api'
import { Button, Empty, Switch, time } from '@/ui'
import type { Save } from './parts'

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function HistoryTab({ entries, settings, save }: { entries: DictationEntry[]; settings: Settings; save: Save }) {
  const [query, setQuery] = useState('')
  const [copied, setCopied] = useState('')
  const [asking, setAsking] = useState(false)
  const [most, setMost] = useState(50)
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = entries.filter((e) => words.every((w) => `${e.text} ${e.raw} ${e.app ?? ''}`.toLowerCase().includes(w)))
  const copy = (id: string): void => void invoke('dictation:copy', id).then(() => {
    setCopied(id)
    setTimeout(() => setCopied((c) => (c === id ? '' : c)), 1500)
  })
  return (
    <section className="card">
      <div className="dict-setting">
        <h2>History</h2>
        <Switch label="Keep history" checked={settings.dictation.keepHistory} onChange={(v) => void save({ dictation: { keepHistory: v } })} />
        <small>{settings.dictation.keepHistory ? 'Kept on this computer only.' : 'New dictations are not kept.'}</small>
      </div>
      {entries.length === 0 ? <Empty title="Nothing here yet"><p>What you dictate shows up here, so that nothing gets lost.</p></Empty> : (
        <>
          <div className="dict-row">
            <input className="input grow" type="search" aria-label="Search history" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
            {asking ? (
              <>
                <span>Delete all {entries.length}?</span>
                <Button kind="danger" onClick={() => { void invoke('dictation:clearHistory'); setAsking(false) }}>Delete all</Button>
                <Button onClick={() => setAsking(false)}>Keep</Button>
              </>
            ) : <Button onClick={() => setAsking(true)}>Clear history</Button>}
          </div>
          {found.length === 0 && <p className="sub">Nothing matches your search.</p>}
          <ul className="dict-list entries">
            {found.slice(0, most).map((e) => (
              <li key={e.id}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="text selectable">{e.text}</div>
                  <small>{[when.format(new Date(e.createdAt)), e.app, time(e.duration), !e.inserted && 'copied, not inserted'].filter(Boolean).join(' · ')}</small>
                </div>
                <Button onClick={() => copy(e.id)}>{copied === e.id ? 'Copied' : 'Copy'}</Button>
                <Button kind="quiet" aria-label="Delete this entry" onClick={() => void invoke('dictation:deleteEntry', e.id)}>Delete</Button>
              </li>
            ))}
          </ul>
          {found.length > most && <div><Button onClick={() => setMost(most + 100)}>Show more</Button></div>}
        </>
      )}
    </section>
  )
}
