import { useEffect, useState } from 'react'
import type { RecorderState, Settings } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { Button, Icon, time } from '@/ui'
import './recorder-bar.css'

const mac = navigator.platform.startsWith('Mac')
export const shortcutText = (accelerator: string): string =>
  accelerator.replace(/CommandOrControl|CmdOrCtrl/g, mac ? '⌘' : 'Ctrl').replace(/Shift/, mac ? '⇧' : 'Shift').replace(/Alt|Option/, mac ? '⌥' : 'Alt').replace(/\+/g, ' ')

export default function Window() {
  const [state, setState] = useState<RecorderState | null>(null)
  const [asking, setAsking] = useState<'cancel' | 'restart' | null>(null)
  const [shortcut, setShortcut] = useState('')
  useEffect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)')
    const use = (s: Settings): void => {
      setShortcut(shortcutText(s.recorder.shortcut))
      document.documentElement.dataset.theme = s.theme === 'system' ? (dark.matches ? 'dark' : 'light') : s.theme
    }
    void invoke('settings:get').then(use)
    void invoke('recorder:state').then((s) => setState((now) => now ?? s))
    const offs = [on('recorder:state', setState), on('settings:changed', use)]
    return () => offs.forEach((off) => off())
  }, [])
  if (!state) return null
  const run = (what: Promise<unknown>): void => void what.catch(console.error)

  if (asking) {
    const discard = asking === 'cancel'
    return (
      <div className="recbar" role="alertdialog" aria-label={discard ? 'Discard this recording?' : 'Start again?'}>
        <div className="recbar-text"><strong>{discard ? 'Discard this recording?' : 'Discard and start again?'}</strong></div>
        <Button autoFocus onClick={() => setAsking(null)}>Keep</Button>
        <Button kind="danger" onClick={() => { setAsking(null); run(discard ? invoke('recorder:cancel') : invoke('recorder:restart')) }}>{discard ? 'Discard' : 'Start again'}</Button>
      </div>
    )
  }
  if (state.phase === 'countdown') {
    return (
      <div className="recbar">
        <span className="recbar-count" aria-live="assertive">{state.countdown || ''}</span>
        <div className="recbar-text"><strong>Recording starts soon</strong><small>{state.message ?? `Stop with ${shortcut}`}</small></div>
        <Button onClick={() => run(invoke('recorder:cancel'))}>Cancel</Button>
      </div>
    )
  }
  if (state.phase === 'saving') return <div className="recbar" role="status"><div className="recbar-text"><strong>Saving the recording</strong><small>It opens in the editor when it is ready</small></div></div>

  const paused = state.phase === 'paused'
  return (
    <div className="recbar">
      <span className={paused ? 'recbar-dot paused' : 'recbar-dot'} />
      <div className="recbar-text"><b>{time(state.elapsed)}</b>{(paused || state.message) && <small title={state.message}>{paused ? 'Paused' : state.message}</small>}</div>
      <Button kind="quiet" icon aria-label="Start again" title="Start again" onClick={() => setAsking('restart')}><Icon name="refresh" /></Button>
      <Button kind="quiet" icon aria-label="Discard" title="Discard" onClick={() => setAsking('cancel')}><Icon name="trash" /></Button>
      <Button kind="quiet" icon aria-label={paused ? 'Resume' : 'Pause'} title={paused ? 'Resume' : 'Pause'} onClick={() => run(invoke('recorder:pause', !paused))}><Icon name={paused ? 'play' : 'pause'} /></Button>
      <Button kind="primary" title={`Stop (${shortcut})`} onClick={() => run(invoke('recorder:stop'))}><Icon name="stop" />Stop</Button>
    </div>
  )
}
