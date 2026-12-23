import { useEffect, useState } from 'react'
import type { DictationEntry, MeetingListItem, ShotListItem, VideoProjectListItem } from '@shared/types'
import { showKeys } from '@/pages/dictation/keys'
import { startRecording, useRecording } from '@/pages/meetings/state'
import { invoke, on } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, Icon, Kbd, time, toast, toastError, type IconName } from '@/ui'
import { startDownload } from '../settings/models'
import { size, useApp, usePermissions } from '../settings/state'
import '../setup/shell-pages.css'
import { recent, when, type Recent } from './recent'

const kinds: Record<Recent['kind'], { icon: IconName; open: (r: Recent) => void }> = {
  meeting: { icon: 'meetings', open: (r) => go(`meetings/${encodeURIComponent(r.id)}`) },
  video: { icon: 'recorder', open: (r) => go(`editor/${encodeURIComponent(r.id)}`) },
  screenshot: { icon: 'crop', open: () => go('screenshots') },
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
    let shots: ShotListItem[] = []
    const show = (): void => setItems(recent(meetings, dictations, videos, shots))
    const readMeetings = (): Promise<void> => invoke('meetings:list').then((x) => { meetings = x }, () => {})
    const readDictations = (): Promise<void> => invoke('dictation:history').then((x) => { dictations = x }, () => {})
    const readVideos = (): Promise<void> => invoke('projects:list').then((x) => { videos = x }, () => {})
    const readShots = (): Promise<void> => invoke('screenshots:list', 8).then((x) => { shots = x.items }, () => {})
    void Promise.all([readMeetings(), readDictations(), readVideos(), readShots()]).then(show)
    const off = [
      on('meetings:changed', () => void readMeetings().then(show)),
      on('dictation:historyChanged', () => void readDictations().then(show)),
      on('projects:changed', () => void readVideos().then(show)),
      on('screenshots:changed', () => void readShots().then(show))
    ]
    return () => off.forEach((f) => f())
  }, [])
  if (!settings) return null

  const mac = info?.platform === 'darwin'
  const speech = models?.filter((m) => m.kind === 'speech') ?? []
  const wanted = speech.find((m) => m.state === 'downloading') ?? speech.find((m) => m.id === settings.speechModel) ?? speech.find((m) => m.recommended) ?? speech[0]
  const noSpeech = !!wanted && !speech.some((m) => m.state === 'ready')
  const refused = permissions && (['microphone', 'screen', 'accessibility'] as const).filter((n) => permissions[n] === 'denied' || (n === 'accessibility' && permissions[n] === 'ask'))
  const todo = noSpeech
    ? wanted.state === 'downloading'
      ? { icon: 'download' as const, text: `The speech model is on its way: ${Math.floor((wanted.progress ?? 0) * 100)}%`, action: 'Details', run: () => go('settings/models') }
      : { icon: 'download' as const, text: wanted.state === 'error' ? wanted.error ?? 'The speech model did not arrive. Check your internet connection.' : `Meetings and dictation need a speech model, ${size(wanted.sizeMB)}.`, action: wanted.state === 'error' ? 'Try again' : 'Download', run: () => startDownload(wanted) }
    : refused?.length
      ? { icon: 'lock' as const, text: refused.length > 1 ? 'Some permissions are missing.' : { microphone: 'The microphone is off for this app.', screen: 'Screen recording is off for this app.', accessibility: 'Without Accessibility, dictated text is only copied, not typed.' }[refused[0]], action: 'Fix it', run: () => go('settings/permissions') }
      : null
  const starts: { icon: IconName; title: string; keys?: string; text: string; run: () => void }[] = [
    active
      ? { icon: 'meetings', title: 'Recording now', text: 'Go to the meeting', run: () => go(`meetings/${active.id}`) }
      : { icon: 'meetings', title: 'Record a meeting', text: 'Starts right away', run: () => void startRecording() },
    { icon: 'dictation', title: 'Dictate', keys: settings.dictation.toggleShortcut, text: 'Speak, and it types', run: () => go('dictation') },
    { icon: 'recorder', title: 'Record the screen', keys: settings.recorder.shortcut, text: 'Make a video', run: () => go('recorder') },
    { icon: 'crop', title: 'Take a screenshot', keys: settings.screenshots.shortcuts.area, text: 'Of anything you see', run: () => void invoke('screenshots:take', 'area').then((id) => { if (id) go('screenshots') }, toastError) }
  ]
  return (
    <div className="home">
      <h1>What would you like to do?</h1>
      <div className="home-actions">
        {starts.map((a) => (
          <button type="button" key={a.icon} className="action" onClick={a.run}>
            <Icon name={a.icon} size={26} /><strong>{a.title}</strong>
            {a.keys ? <Kbd keys={showKeys(a.keys, mac)} /> : <span>{a.text}</span>}
          </button>
        ))}
      </div>

      {todo && (
        <div className="todo" role="status"><Icon name={todo.icon} /><span>{todo.text}</span><Button kind="quiet" onClick={todo.run}>{todo.action}</Button></div>
      )}

      {items && (
        <section aria-label="Recent">
          {items.length ? (
            <>
              <h2>Recent</h2>
              <div className="recent">
                {items.map((r) => (
                  <button type="button" key={`${r.kind} ${r.id}`} onClick={() => kinds[r.kind].open(r)} title={r.kind === 'dictation' ? 'Copy this text' : undefined}>
                    <Icon name={kinds[r.kind].icon} />
                    <span className="recent-text"><strong>{r.title}</strong></span>
                    <span className="recent-detail">{r.kind === 'dictation' ? 'Copy' : r.duration ? time(r.duration) : ''}</span>
                    <span className="recent-when">{when(r.at)}</span>
                  </button>
                ))}
              </div>
            </>
          ) : <p className="recent-none">What you make shows up here. It stays on this computer.</p>}
        </section>
      )}
    </div>
  )
}
