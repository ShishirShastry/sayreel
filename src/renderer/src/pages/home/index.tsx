import { useEffect, useState } from 'react'
import type { DictationEntry, MeetingListItem, VideoProjectListItem } from '@shared/types'
import { showKeys } from '@/pages/dictation/keys'
import { startRecording, useRecording } from '@/pages/meetings/state'
import { invoke, on } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, Icon, Progress, time, toast, toastError, type IconName } from '@/ui'
import { startDownload } from '../settings/models'
import { size, useApp, usePermissions } from '../settings/state'
import '../setup/shell-pages.css'
import { recent, when, type Recent } from './recent'

const kinds: Record<Recent['kind'], { icon: IconName; open: (r: Recent) => void }> = {
  meeting: { icon: 'meetings', open: (r) => go(`meetings/${encodeURIComponent(r.id)}`) },
  video: { icon: 'recorder', open: (r) => go(`editor/${encodeURIComponent(r.id)}`) },
  dictation: { icon: 'dictation', open: (r) => void invoke('dictation:copy', r.id).then(() => toast('Copied', { kind: 'ok' }), toastError) }
}

export default function Page(_: { id?: string }) {
  const { settings, info, models } = useApp()
  const active = useRecording()
  const [items, setItems] = useState<Recent[] | null>(null)
  const [permissions] = usePermissions()

  useEffect(() => {
    let meetings: MeetingListItem[] = []
    let dictations: DictationEntry[] = []
    let videos: VideoProjectListItem[] = []
    const show = (): void => setItems(recent(meetings, dictations, videos))
    const readMeetings = (): Promise<void> => invoke('meetings:list').then((x) => { meetings = x }, () => {})
    const readDictations = (): Promise<void> => invoke('dictation:history').then((x) => { dictations = x }, () => {})
    const readVideos = (): Promise<void> => invoke('projects:list').then((x) => { videos = x }, () => {})
    void Promise.all([readMeetings(), readDictations(), readVideos()]).then(show)
    const off = [
      on('meetings:changed', () => void readMeetings().then(show)),
      on('dictation:historyChanged', () => void readDictations().then(show)),
      on('projects:changed', () => void readVideos().then(show))
    ]
    return () => off.forEach((f) => f())
  }, [])
  if (!settings) return null

  const mac = info?.platform === 'darwin'
  const keys = (accelerator: string): string => showKeys(accelerator, mac).join(mac ? ' ' : ' + ')
  const speech = models?.filter((m) => m.kind === 'speech') ?? []
  const wanted = speech.find((m) => m.state === 'downloading') ?? speech.find((m) => m.id === settings.speechModel) ?? speech.find((m) => m.recommended) ?? speech[0]
  const noSpeech = !!wanted && !speech.some((m) => m.state === 'ready')
  const refused = permissions && (['microphone', 'screen', 'accessibility'] as const).filter((n) => permissions[n] === 'denied' || (n === 'accessibility' && permissions[n] === 'ask'))
  const missing = !!refused?.length
  return (
    <div className="home">
      <h1>What would you like to do?</h1>
      <div className="home-actions">
        <button type="button" className="action" onClick={() => (active ? go(`meetings/${active.id}`) : void startRecording())}>
          <Icon name="meetings" size={26} /><strong>{active ? 'Go to the running meeting' : 'Record a meeting'}</strong>
          <span>{active ? 'It keeps recording while you do other things.' : 'Notes and a summary, from both sides of the call.'}</span>
        </button>
        <button type="button" className="action" onClick={() => go('dictation')}>
          <Icon name="dictation" size={26} /><strong>Dictate</strong>
          <span>{settings.dictation.toggleShortcut ? <>Press <b>{keys(settings.dictation.toggleShortcut)}</b> in any app and speak.</> : 'Speak in any app and the text appears.'}</span>
        </button>
        <button type="button" className="action" onClick={() => go('recorder')}>
          <Icon name="recorder" size={26} /><strong>Record the screen</strong>
          <span>A video that follows what you do.</span>
        </button>
      </div>

      {(noSpeech || missing) && (
        <section>
          <h2>Still to do</h2>
          <div className="card todo">
            {noSpeech && (
              <div className="todo-item">
                <Icon name="download" />
                <div>
                  <h3>{wanted.state === 'downloading' ? 'The speech model is on its way' : 'Download a speech model'}</h3>
                  <p className="hint">{wanted.state === 'error' ? wanted.error ?? 'The download did not finish. Check your internet connection and try again.' : wanted.state === 'downloading' ? 'Meetings and dictation work once it is here.' : `Meetings and dictation need it. ${wanted.name}, ${size(wanted.sizeMB)}.`}</p>
                  {wanted.state === 'downloading' && <Progress value={wanted.progress ?? 0} label="Downloading the speech model" />}
                </div>
                {wanted.state === 'downloading'
                  ? <Button onClick={() => go('settings/models')}>Details</Button>
                  : <Button kind="primary" onClick={() => startDownload(wanted)}>{wanted.state === 'error' ? 'Try again' : 'Download'}</Button>}
              </div>
            )}
            {missing && (
              <div className="todo-item">
                <Icon name="lock" />
                <div><h3>Allow what is missing</h3><p className="hint">{refused.map((n) => ({ microphone: 'The microphone is off for this app.', screen: 'Screen recording is off for this app.', accessibility: 'Without Accessibility, dictated text is only copied, not typed.' })[n]).join(' ')}</p></div>
                <Button onClick={() => go('settings/general')}>Look at permissions</Button>
              </div>
            )}
          </div>
        </section>
      )}

      {items && (
        <section>
          <h2>Recent</h2>
          {items.length ? (
            <div className="recent">
              {items.map((r) => (
                <button type="button" key={`${r.kind} ${r.id}`} onClick={() => kinds[r.kind].open(r)} title={r.kind === 'dictation' ? 'Copy this text' : undefined}>
                  <Icon name={kinds[r.kind].icon} size={20} />
                  <span className="recent-text"><strong>{r.title}</strong><span>{r.detail}</span></span>
                  {r.kind === 'dictation' ? <Icon name="copy" size={16} className="recent-copy" /> : <span className="num">{r.duration ? time(r.duration) : ''}</span>}
                  <span className="recent-when">{when(r.at)}</span>
                </button>
              ))}
            </div>
          ) : <p className="recent-none">Your meetings, dictated texts and videos will be listed here.</p>}
        </section>
      )}
    </div>
  )
}
