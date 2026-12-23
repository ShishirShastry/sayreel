import { useEffect, useRef, useState } from 'react'
import type { DictationEntry, DictationState } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { Icon, Kbd, Tabs } from '@/ui'
import { HistoryTab } from './history'
import { showHoldKey, showKeys } from './keys'
import { ModelOffer, useSettings, WriteIn } from './parts'
import { Shortcuts } from './shortcuts'
import { StyleTab } from './style'
import { usage } from './usage'
import { SnippetsTab, WordsTab } from './words'
import './dictation.css'

const tabs = [['speak', 'Dictate'], ['style', 'Style'], ['words', 'Words'], ['snippets', 'Snippets'], ['keys', 'Keys'], ['history', 'History']] as const
type Tab = (typeof tabs)[number][0]
const isTab = (v?: string): v is Tab => tabs.some(([t]) => t === v)

export default function Page({ id }: { id?: string }) {
  const [settings, save] = useSettings()
  const [tab, setTab] = useState<Tab>(isTab(id) ? id : 'speak')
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
  const listening = state.phase === 'listening'
  const label = listening ? 'Stop and insert' : state.phase === 'working' ? 'Writing' : 'Start dictating'
  return (
    <div className="dict">
      <header>
        <h1>Dictation</h1>
        <Tabs<Tab> label="Part of dictation" value={tab} options={tabs} onChange={setTab} />
      </header>
      {tab === 'speak' && (
        <>
          <ModelOffer wanted={settings.speechModel} />
          <section className="dict-try">
            <button type="button" className={`dict-start ${state.phase}`} disabled={state.phase === 'working'} onMouseDown={(e) => e.preventDefault()} onClick={start}>
              <span>{listening ? <Icon name="stop" size={30} fill="currentColor" /> : state.phase === 'working' ? <i className="dict-turning" /> : <Icon name="dictation" size={32} />}</span>
              <strong>{label}</strong>
            </button>
            <p className="sub dict-or">
              {holdKey ? <>Hold <Kbd keys={[showHoldKey(holdKey, mac)]} /> or press</> : 'In any app, press'} <Kbd keys={showKeys(toggleShortcut, mac)} />
            </p>
            {state.message && <div className={`dict-note ${state.phase === 'error' ? 'bad' : ''}`} role="status">{state.message}</div>}
            <textarea ref={box} className="input" aria-label="Try it here" placeholder="Try it here. Start, say a sentence, and stop." value={draft} onChange={(e) => setDraft(e.target.value)} />
            <div className="dict-foot">
              <WriteIn settings={settings} save={save} />
              {count > 0 && <span className="sub">{words.toLocaleString()} {words === 1 ? 'word' : 'words'} dictated{minutesSaved > 0 && `, about ${minutesSaved.toLocaleString()} min saved`}</span>}
            </div>
          </section>
        </>
      )}
      {tab === 'style' && <StyleTab settings={settings} save={save} />}
      {tab === 'words' && <WordsTab settings={settings} save={save} />}
      {tab === 'snippets' && <SnippetsTab settings={settings} save={save} />}
      {tab === 'keys' && <Shortcuts settings={settings} save={save} mac={mac} />}
      {tab === 'history' && <HistoryTab entries={entries} settings={settings} save={save} />}
    </div>
  )
}
