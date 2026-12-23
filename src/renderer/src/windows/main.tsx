import { Component, useEffect, useState, type ReactNode } from 'react'
import type { Events } from '@shared/api'
import type { RecorderState } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { go, useRoute } from '@/lib/route'
import Dictation from '@/pages/dictation'
import Editor from '@/pages/editor'
import Home from '@/pages/home'
import Meetings from '@/pages/meetings'
import { elapsedOf, startRecording, useRecording } from '@/pages/meetings/state'
import Recorder from '@/pages/recorder'
import Screenshots from '@/pages/screenshots'
import Settings from '@/pages/settings'
import { loadApp, useApp } from '@/pages/settings/state'
import Setup from '@/pages/setup'
import { Button, Empty, errorText, Icon, Overlays, time, toastError, type IconName } from '@/ui'
import { Mark } from '@/ui/mark'
import '@/ui/shell.css'

const pages = { home: Home, dictation: Dictation, meetings: Meetings, recorder: Recorder, screenshots: Screenshots, editor: Editor, settings: Settings }
const places: [keyof typeof pages, string, IconName][] = [
  ['home', 'Home', 'home'], ['meetings', 'Meetings', 'meetings'], ['dictation', 'Dictation', 'dictation'], ['screenshots', 'Screenshots', 'crop'], ['recorder', 'Videos', 'recorder']
]
document.documentElement.dataset.platform = /Mac/.test(navigator.userAgent) ? 'mac' : /Windows/.test(navigator.userAgent) ? 'windows' : 'linux'

export default function Main() {
  const { route } = useRoute()
  const settings = useApp((s) => s.settings)
  const [call, setCall] = useState<Events['meetings:callDetected']['app'] | null>(null)
  useEffect(() => {
    const off = [
      loadApp(),
      on('app:navigate', go),
      on('meetings:callDetected', ({ app }) => setCall(app)),
      on('meetings:callEnded', () => setCall(null))
    ]
    return () => off.forEach((f) => f())
  }, [])
  if (!settings) return <><div className="drag" /><Overlays /></>
  const [page, id] = route.split('/')
  if (!settings.onboarded || page === 'setup') return <><div className="drag" /><Broken key="setup"><Setup /></Broken><Overlays /></>
  const Page = pages[page as keyof typeof pages] ?? Home
  const here = page === 'editor' ? 'recorder' : page
  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Parts of the app">
        <div className="brand"><Mark size={22} /><span>Sayreel</span></div>
        {places.map(([p, label, icon]) => (
          <button type="button" key={p} className={here === p ? 'nav active' : 'nav'} aria-current={here === p ? 'page' : undefined} onClick={() => go(p)}><Icon name={icon} />{label}</button>
        ))}
        <div className="running"><MeetingRunning here={here === 'meetings' ? id : undefined} /><ScreenRunning /></div>
        <button type="button" className={here === 'settings' ? 'nav active' : 'nav'} aria-current={here === 'settings' ? 'page' : undefined} onClick={() => go('settings')}><Icon name="settings" />Settings</button>
      </nav>
      <main className="page">{call && <CallBar app={call} close={() => setCall(null)} />}<Broken key={route}><Page id={id} /></Broken></main>
      <Overlays />
    </div>
  )
}

/** A call was noticed: one press records it. */
function CallBar({ app, close }: { app: Events['meetings:callDetected']['app']; close: () => void }) {
  const recording = useRecording()
  const name = { zoom: 'Zoom', meet: 'Google Meet', teams: 'Teams', slack: 'Slack', other: '' }[app]
  useEffect(() => {
    if (recording) close()
    const timer = setTimeout(close, 10 * 60_000)
    return () => clearTimeout(timer)
  }, [recording])
  return (
    <div className="call-bar" role="status">
      <strong>{name ? `You are in a ${name} call.` : 'You may be in a call.'}</strong>
      <span>Tell the others before you record.</span>
      <Button kind="quiet" onClick={close}>Not now</Button>
      <Button kind="primary" onClick={() => { close(); void startRecording() }}>Record</Button>
    </div>
  )
}

function MeetingRunning({ here }: { here?: string }) {
  const active = useRecording()
  const [, tick] = useState(0)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [active])
  if (!active || here === active.id) return null
  return (
    <button type="button" className="run" onClick={() => go(`meetings/${active.id}`)}>
      <span className={active.paused ? 'dot still' : 'dot'} /><span>{active.paused ? 'Meeting paused' : 'Recording meeting'}<small>{time(elapsedOf(active))}</small></span><Icon name="chevronRight" size={16} />
    </button>
  )
}

function ScreenRunning() {
  const [state, set] = useState<RecorderState>()
  useEffect(() => {
    invoke('recorder:state').then(set, () => {})
    return on('recorder:state', set)
  }, [])
  if (state?.phase !== 'recording' && state?.phase !== 'paused') return null
  return (
    <div className="run">
      <span className={state.phase === 'paused' ? 'dot still' : 'dot'} /><span>{state.phase === 'paused' ? 'Video paused' : 'Recording screen'}<small>{time(state.elapsed)}</small></span>
      <Button kind="quiet" icon aria-label="Stop screen recording" title="Stop" onClick={() => void invoke('recorder:stop').catch(toastError)}><Icon name="stop" size={16} /></Button>
    </div>
  )
}

/** A mistake on one page must not empty the whole window. */
class Broken extends Component<{ children: ReactNode }, { error?: unknown }> {
  override state: { error?: unknown } = {}
  static getDerivedStateFromError = (error: unknown) => ({ error })
  override componentDidCatch(error: unknown): void { console.error('This page stopped working:', error) }
  override render(): ReactNode {
    if (!this.state.error) return this.props.children
    return <Empty title="This page stopped working"><p className="selectable">{errorText(this.state.error)}</p><Button onClick={() => { this.setState({ error: undefined }); go('home') }}>Go to home</Button></Empty>
  }
}
