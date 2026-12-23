import { useEffect, useRef, useState } from 'react'
import type { DictationStatus, Settings } from '@shared/types'
import { invoke } from '@/lib/api'
import { Button } from '@/ui'
import { showHoldKey, showKeys, toAccelerator, toHoldKey } from './keys'
import type { Save } from './parts'

export const Keys = ({ names }: { names: string[] }) => <span className="dict-keys">{names.map((n) => <kbd key={n}>{n}</kbd>)}</span>

/** While pressing, the app's own shortcuts are let go, so that pressing the current one does not start anything. */
function useCapture(active: boolean, onKey: (e: KeyboardEvent) => void, stop: () => void): void {
  const latest = useRef({ onKey, stop })
  latest.current = { onKey, stop }
  useEffect(() => {
    if (!active) return
    void invoke('dictation:pauseShortcuts', true)
    const key = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') latest.current.stop()
      else if (!e.repeat) latest.current.onKey(e)
    }
    const blur = (): void => latest.current.stop()
    addEventListener('keydown', key, true)
    addEventListener('blur', blur)
    return () => {
      removeEventListener('keydown', key, true)
      removeEventListener('blur', blur)
      void invoke('dictation:pauseShortcuts', false)
    }
  }, [active])
}

export function Shortcuts({ settings, save, mac }: { settings: Settings; save: Save; mac: boolean }) {
  const { toggleShortcut, holdKey } = settings.dictation
  const [asking, setAsking] = useState<'toggle' | 'hold' | null>(null)
  const [problem, setProblem] = useState('')
  const [status, setStatus] = useState<DictationStatus>()
  useEffect(() => {
    if (asking) return
    const read = (): void => void invoke('dictation:status').then(setStatus)
    read()
    // A permission may have been given in the system settings.
    addEventListener('focus', read)
    return () => removeEventListener('focus', read)
  }, [asking, toggleShortcut, holdKey, settings.recorder.shortcut])

  const ask = (what: 'toggle' | 'hold' | null): void => { setProblem(''); setAsking(what) }
  useCapture(asking !== null, (e) => {
    if (asking === 'toggle') {
      const got = toAccelerator(e, mac)
      if (!got) return
      if ('problem' in got) return setProblem(got.problem)
      void save({ dictation: { toggleShortcut: got.accelerator } }).then(() => ask(null))
    } else {
      const key = toHoldKey(e.code)
      if (!key) return setProblem('Choose a key that types nothing, such as right Ctrl, right Alt or F9.')
      void save({ dictation: { holdKey: key } }).then(() => ask(null))
    }
  }, () => ask(null))

  const allow = (): void => void invoke('permissions:request', 'accessibility').then(() => invoke('dictation:status')).then(setStatus)
  return (
    <section className="card">
      <h2>Keys</h2>
      <div className="dict-setting">
        <div><h3>Start and stop</h3></div>
        <div className="dict-row">
          {asking === 'toggle' ? <span role="status">Press the new keys</span> : <Keys names={showKeys(toggleShortcut, mac)} />}
          <Button onClick={() => ask(asking === 'toggle' ? null : 'toggle')}>{asking === 'toggle' ? 'Keep the old ones' : 'Change'}</Button>
        </div>
        <small>Press once to start and again to insert the text. Escape cancels.</small>
        {asking === 'toggle' && problem && <small className="bad" role="alert">{problem}</small>}
        {!asking && status?.shortcut.reason && <small className={status.shortcut.ok ? '' : 'bad'}>{status.shortcut.reason}</small>}
      </div>
      <div className="dict-setting">
        <div><h3>Hold to talk</h3></div>
        <div className="dict-row">
          {asking === 'hold' ? <span role="status">Press the key to hold</span> : holdKey ? <Keys names={[showHoldKey(holdKey, mac)]} /> : <span className="sub">Off</span>}
          {holdKey && !asking && <Button kind="quiet" onClick={() => void save({ dictation: { holdKey: null } })}>Turn off</Button>}
          <Button disabled={!asking && status && !status.hold.ok && !mac} onClick={() => ask(asking === 'hold' ? null : 'hold')}>{asking === 'hold' ? 'Cancel' : holdKey ? 'Change' : 'Choose a key'}</Button>
        </div>
        <small>Speak while you hold the key and let go to insert. Tap it twice to keep listening without holding, then tap once to stop.</small>
        {asking === 'hold' && problem && <small className="bad" role="alert">{problem}</small>}
        {!asking && status && !status.hold.ok && <small className={holdKey ? 'bad' : ''}>{status.hold.reason}</small>}
      </div>
      {status && !status.paste.ok && (
        <div className="dict-note">
          <span>{status.paste.reason}{mac && ' Until then your text goes to the clipboard, ready to paste.'}</span>
          {mac && <Button onClick={allow}>Allow</Button>}
        </div>
      )}
    </section>
  )
}
