import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, Dialog, Empty, errorText, Icon, Menu, time, toast, toastError } from '@/ui'
import * as A from './actions'
import { peaksOf } from './edit'
import { ExportButton } from './ExportPanel'
import { saveThumbnail } from './exporting'
import { startHistory } from './history'
import { Inspector } from './Inspector'
import { shortcuts, useKeys } from './keys'
import { Player } from './player'
import { Stage } from './Stage'
import { edit, fresh, get, redo, set, undo, useEditor, useProject } from './store'
import { Timeline, type TimelineView } from './Timeline'
import './editor.css'

const mac = navigator.platform.startsWith('Mac')

export default function Page({ id }: { id?: string }) {
  return id ? <Loader key={id} id={id} /> : <Empty title="No video is open"><Button onClick={() => go('recorder')}>Go to your videos</Button></Empty>
}

function Loader({ id }: { id: string }) {
  const [error, setError] = useState<string | null>(null)
  const ready = useEditor((s) => s.player !== null && s.history?.now.id === id)
  const [soundNote, setSoundNote] = useState('')

  useEffect(() => {
    let closed = false
    let player: Player | null = null
    const stops: (() => void)[] = []
    invoke('projects:get', id).then(({ project, cursor }) => {
      if (closed) return
      player = new Player(project, cursor)
      player.onError = setError
      player.onSound = (busy, problem) => {
        setSoundNote(busy ? 'Preparing sound' : '')
        if (problem) toast(problem, { kind: 'error' })
      }
      set({ ...fresh, copied: get().copied, history: startHistory(project), cursor, player })
      stops.push(keepSaved(player))
      if (project.mic || project.system) {
        A.sound().then((pcm) => { if (!closed) set({ peaks: peaksOf(pcm) }) }).catch((e) => console.error('No waveform:', e))
      }
    }).catch((e) => { if (!closed) setError(errorText(e)) })
    return () => {
      closed = true
      for (const stop of stops) stop()
      player?.close()
      set({ ...fresh, copied: get().copied })
    }
  }, [id])

  if (error) return <div className="ed-message"><Empty title="This video can’t be opened"><p>{error}</p><Button onClick={() => go('recorder')}>Back to your videos</Button></Empty></div>
  if (!ready) return <div className="ed-message"><p className="working" role="status">Opening the video</p></div>
  return <Editor soundNote={soundNote} />
}

/** Saves a moment after each change, and at once when the editor or the window closes */
function keepSaved(player: Player): () => void {
  let saved = get().history!.now
  let timer: ReturnType<typeof setTimeout> | undefined
  let warned = false
  const save = (): void => {
    clearTimeout(timer)
    timer = undefined
    const p = get().history?.now
    if (!p || p === saved) return
    const before = saved
    saved = p
    invoke('projects:save', p).then(() => { warned = false }).catch((error) => {
      if (saved === p) saved = before
      if (!warned) toast(`Your changes could not be saved. ${errorText(error)}`, { kind: 'error', action: { label: 'Try again', run: save } })
      warned = true
    })
    if (player.view === 'finished') void saveThumbnail(p.id, player.canvas).catch(() => {})
  }
  const off = useEditor.subscribe((s, before) => {
    if (!s.history || s.history.now === before.history?.now) return
    player.setProject(s.history.now)
    clearTimeout(timer)
    timer = setTimeout(save, 800)
  })
  window.addEventListener('pagehide', save)
  window.addEventListener('blur', save)
  return () => {
    save()
    off()
    window.removeEventListener('pagehide', save)
    window.removeEventListener('blur', save)
  }
}

function Editor({ soundNote }: { soundNote: string }) {
  const stage = useRef<HTMLDivElement>(null)
  const timeline = useRef<TimelineView>(null)
  const player = useEditor((s) => s.player)!
  const fullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void stage.current?.requestFullscreen().catch(toastError)
  }, [])
  const view = useMemo(() => ({ fullscreen, zoom: (step: -1 | 0 | 1) => timeline.current?.zoom(step) }), [fullscreen])
  useKeys(view)
  // The editor covers the menu of the app, so the keyboard must not reach it either.
  useEffect(() => {
    const menu = document.querySelector<HTMLElement>('.sidebar')
    if (!menu) return
    menu.inert = true
    return () => { menu.inert = false }
  }, [])
  // Playing always shows the finished video.
  useEffect(() => {
    const off = player.onTime(() => { if (player.rate && get().tool) set({ tool: null }) })
    return () => void off()
  }, [player])

  return (
    <div className={`ed ${mac ? 'mac' : ''}`}>
      <Header />
      <div className="ed-main">
        <Stage root={stage} />
        <Inspector />
      </div>
      <Transport view={view} soundNote={soundNote} />
      <Timeline view={timeline} />
    </div>
  )
}

function Header() {
  const title = useProject().title
  const history = useEditor((s) => s.history!)
  const [draft, setDraft] = useState<string | null>(null)
  const commit = (): void => {
    const next = draft?.trim()
    if (next && next !== title) edit({ title: next })
    setDraft(null)
  }
  return (
    <header className="ed-head">
      <Button kind="quiet" onClick={() => go('recorder')}><Icon name="back" />Videos</Button>
      <input className="ed-title" aria-label="Title" spellCheck={false} value={draft ?? title} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') { e.stopPropagation(); setDraft(null) }
        }} />
      <Button kind="quiet" icon aria-label="Undo" title="Undo" disabled={!history.past.length} onClick={undo}><Icon name="undo" /></Button>
      <Button kind="quiet" icon aria-label="Redo" title="Redo" disabled={!history.future.length} onClick={redo}><Icon name="redo" /></Button>
      <ExportButton />
    </header>
  )
}

function Transport({ view, soundNote }: { view: { fullscreen(): void; zoom(step: -1 | 0 | 1): void }; soundNote: string }) {
  const { player, selection } = useEditor()
  const p = useProject()
  const clock = useRef<HTMLElement>(null)
  const [playing, setPlaying] = useState(false)
  const [help, setHelp] = useState(false)
  useEffect(() => {
    if (!player) return
    player.onState = () => setPlaying(player.rate !== 0)
    return player.onTime((t) => {
      const text = `${time(t)}.${Math.floor((t % 1) * 10)}`
      if (clock.current && clock.current.textContent !== text) clock.current.textContent = text
    })
  }, [player])
  const hasSound = !!(p.mic || p.system)
  return (
    <div className="ed-bar" role="toolbar" aria-label="Playing and cutting">
      <div>
        <Menu label="Add" align="start" buttonClass="btn quiet" button={<><Icon name="plus" size={16} />Add</>} items={[
          { label: 'Zoom', icon: 'zoomIn', onSelect: () => A.addRange('zoom') },
          { label: 'Blur or highlight', icon: 'crop', onSelect: () => A.addRange('mask') },
          ...(p.camera ? [{ label: 'Camera change', icon: 'camera' as const, onSelect: () => A.addRange('layout') }] : [])
        ]} />
        <Button kind="quiet" title="Split at the playhead (S)" onClick={A.splitHere}><Icon name="scissors" size={16} />Split</Button>
        <Menu label="Shorten" align="start" buttonClass="btn quiet" button={<><Icon name="clock" size={16} />Shorten</>} items={[
          { label: 'Speed up typing', icon: 'key', onSelect: A.speedUpTyping },
          { label: 'Remove silences', icon: 'speaker', disabled: !hasSound, onSelect: () => void A.proposeSilences(1) },
          { label: 'Remove short silences too', disabled: !hasSound, onSelect: () => void A.proposeSilences(0.5) },
          { label: 'Cut by words', icon: 'meetings', onSelect: () => set({ tab: 'transcript', selection: null }) }
        ]} />
        {selection && <Button kind="quiet" icon aria-label="Delete what is selected" title="Delete what is selected" onClick={A.deleteSelected}><Icon name="trash" size={16} /></Button>}
      </div>
      <div className="ed-play">
        <Button icon aria-label={playing ? 'Stop' : 'Play'} title={playing ? 'Stop (Space)' : 'Play (Space)'} onClick={() => player?.toggle()}><Icon name={playing ? 'pause' : 'play'} /></Button>
        <span className="ed-time"><b ref={clock as never} /> / {time(player?.duration ?? 0)}</span>
      </div>
      <div className="ed-right">
        {soundNote && <span className="hint" role="status">{soundNote}</span>}
        <Button kind="quiet" icon aria-label="Full screen" title="Full screen (F)" onClick={view.fullscreen}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 9.500V5h4.500M14.500 5H19v4.500M19 14.500V19h-4.500M9.500 19H5v-4.500" /></svg></Button>
        <Menu label="More" items={[
          { label: 'Timeline closer (+)', icon: 'zoomIn', onSelect: () => view.zoom(1) },
          { label: 'Timeline wider (−)', onSelect: () => view.zoom(-1) },
          { label: 'Whole video (0)', onSelect: () => view.zoom(0) },
          '-',
          { label: 'Keyboard shortcuts', icon: 'key', onSelect: () => setHelp(true) }
        ]} />
        <Dialog open={help} title="Keyboard shortcuts" onClose={() => setHelp(false)}>
          <dl className="shortcuts">{shortcuts.map(([keys, what]) => <div key={keys}><dt>{keys}</dt><dd>{what}</dd></div>)}</dl>
        </Dialog>
      </div>
    </div>
  )
}
