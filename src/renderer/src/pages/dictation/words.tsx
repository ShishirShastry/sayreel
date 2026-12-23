import { useState } from 'react'
import type { Settings } from '@shared/types'
import { Button } from '@/ui'
import type { Save } from './parts'

export function WordsTab({ settings, save }: { settings: Settings; save: Save }) {
  const { dictionary } = settings
  const { snippets } = settings.dictation
  const [word, setWord] = useState('')
  const [cue, setCue] = useState('')
  const [text, setText] = useState('')
  const taken = snippets.some((s) => s.cue.trim().toLowerCase() === cue.trim().toLowerCase())
  const addWord = (): void => {
    const added = word.split(/[,\n]/).map((w) => w.trim()).filter((w) => w && !dictionary.includes(w))
    if (added.length) void save({ dictionary: [...dictionary, ...new Set(added)] })
    setWord('')
  }
  const addSnippet = (): void => {
    void save({ dictation: { snippets: [...snippets, { id: crypto.randomUUID(), cue: cue.trim(), text }] } })
    setCue('')
    setText('')
  }
  return (
    <>
      <section className="card">
        <div><h2>Dictionary</h2><p className="sub">Names and special words, spelled the way you want them. Meetings use them too.</p></div>
        {dictionary.length > 0 && (
          <div className="dict-chips">
            {dictionary.map((w) => (
              <span key={w}>{w}<button type="button" aria-label={`Remove ${w}`} onClick={() => void save({ dictionary: dictionary.filter((d) => d !== w) })}>×</button></span>
            ))}
          </div>
        )}
        <form className="dict-row" onSubmit={(e) => { e.preventDefault(); addWord() }}>
          <input className="input" style={{ width: 280 }} aria-label="New word" placeholder="Name or word" value={word} onChange={(e) => setWord(e.target.value)} />
          <Button type="submit" disabled={!word.trim()}>Add word</Button>
        </form>
      </section>
      <section className="card">
        <div><h2>Snippets</h2><p className="sub">Say a few words and get a longer text, alone or in the middle of a sentence.</p></div>
        {snippets.length > 0 && (
          <ul className="dict-list entries">
            {snippets.map((s) => (
              <li key={s.id}>
                <div style={{ flex: 1, minWidth: 0 }}><strong>{s.cue}</strong><div className="text sub">{s.text}</div></div>
                <Button kind="quiet" aria-label={`Remove ${s.cue}`} onClick={() => void save({ dictation: { snippets: snippets.filter((o) => o.id !== s.id) } })}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
        <form style={{ display: 'grid', gap: 12 }} onSubmit={(e) => { e.preventDefault(); addSnippet() }}>
          <label className="field"><span>When I say</span><input className="input" placeholder="my work address" value={cue} onChange={(e) => setCue(e.target.value)} /></label>
          <label className="field"><span>Write</span><textarea className="input" rows={3} placeholder="12 Sample Street, 1000 Exampletown" value={text} onChange={(e) => setText(e.target.value)} /></label>
          <div className="dict-row"><Button type="submit" disabled={!/[\p{L}\p{N}]/u.test(cue) || !text.trim() || taken}>Add snippet</Button>{taken && <span className="sub">You already use these words.</span>}</div>
        </form>
      </section>
    </>
  )
}
