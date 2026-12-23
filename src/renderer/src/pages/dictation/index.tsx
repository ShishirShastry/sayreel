import { useEffect, useRef, useState } from 'react'
import type { DictationEntry, DictationState } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { Button, Segmented } from '@/ui'
import { HistoryTab } from './history'
import { showHoldKey, showKeys } from './keys'
import { ModelOffer, useSettings } from './parts'
import { Keys, Shortcuts } from './shortcuts'
import { StyleTab } from './style'
import { usage } from './usage'
import { WordsTab } from './words'
import './dictation.css'

const tabs = [['speak', 'Dictate'], ['style', 'Style'], ['words', 'Words'], ['history', 'History']] as const

export default function Page(_: { id?: string }) {
  const [settings, save] = useSettings()
  const [tab, setTab] = useState<(typeof tabs)[number][0]>('speak')
  const [entries, setEntries] = useState<DictationEntry[]>([])
  const [state, setState] = useState<DictationState>({ phase: 'idle' })
  const [mac, setMac] = useState(navigator.platform.startsWith('Mac'))
  const [draft, setDraft] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const read = (): void => void invoke('dictation:history').then(setEntries)
    read()
    void invoke('app:info').then((i) => setMac(i.platform === 'darwin')).catch(() => {})
    const off = [on('dictation:historyChanged', read), on('dictation:state', setState)]
    return () => off.forEach((f) => f())
  }, [])
  if (!settings) return null

  const start = (): void => {
    // The text goes where the cursor is, so the cursor has to be in the box.
    const e = box.current
    if (e && document.activeElement !== e) {
      e.focus()
      e.setSelectionRange(e.value.length, e.value.length)
    }
    void invoke(state.phase === 'listening' ? 'dictation:stop' : 'dictation:start')
  }
  const { words, minutesSaved, count } = usage(entries)
  const { toggleShortcut, holdKey } = settings.dictation
  return (
    <div className="dict">
      <header>
        <div><h1>Dictation</h1><p>Speak in any app and the text appears at your cursor.</p></div>
        <Segmented label="Part of dictation" value={tab} options={tabs} onChange={setTab} />
      </header>
      {tab === 'speak' && (
        <>
          <ModelOffer wanted={settings.speechModel} />
          <section className="card dict-try">
            <div className="dict-row">
              <Button kind="primary" className="dict-start" disabled={state.phase === 'working'} onMouseDown={(e) => e.preventDefault()} onClick={start}>
                {state.phase === 'listening' ? 'Stop and insert' : state.phase === 'working' ? 'Writing' : 'Start dictating'}
              </Button>
              <span className="sub">or press</span><Keys names={showKeys(toggleShortcut, mac)} />
              {holdKey && <><span className="sub">or hold</span><Keys names={[showHoldKey(holdKey, mac)]} /></>}
            </div>
            <textarea ref={box} className="input" aria-label="Try it here" placeholder="Try it here. Start, say a sentence, and stop." value={draft} onChange={(e) => setDraft(e.target.value)} />
            {state.message && <div className={`dict-note ${state.phase === 'error' ? 'bad' : ''}`} role="status">{state.message}</div>}
          </section>
          <Shortcuts settings={settings} save={save} mac={mac} />
          {count > 0 && (
            <section className="card">
              <div className="dict-numbers">
                <div><strong>{words.toLocaleString()}</strong><span>{words === 1 ? 'word' : 'words'} dictated</span></div>
                <div><strong>{minutesSaved.toLocaleString()}</strong><span>{minutesSaved === 1 ? 'minute' : 'minutes'} saved, compared with typing 40 words a minute</span></div>
              </div>
            </section>
          )}
        </>
      )}
      {tab === 'style' && <StyleTab settings={settings} save={save} />}
      {tab === 'words' && <WordsTab settings={settings} save={save} />}
      {tab === 'history' && <HistoryTab entries={entries} settings={settings} save={save} />}
    </div>
  )
}
