import { appendFile, mkdir, open, rm, statfs, type FileHandle } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { app, BrowserWindow, desktopCapturer, globalShortcut, powerSaveBlocker, screen, type Display } from 'electron'
import type { CaptureSource, RecorderState, RecordOptions, Rect } from '@shared/types'
import type { Context, Register } from '../context'
import { nextDisplayMedia } from '../lib/display-media'
import { isWayland, onInput, startInput, stopInput } from '../lib/input'
import { barPlace, barSize, canHideFromCapture, recordingTray } from './bar'
import { CursorLog, placeIn, placeInWindow, type Box, type Point } from './cursor'
import { registerFiles } from './files'
import { finalize, partName, recover, trackNames, type RecordingNote, type TrackName } from './finalize'
import { findHelper, HelperRun } from './helper'
import { newId, registerProjects } from './projects'
import { registerRegion } from './region'
import { projectFolder, writeSafely } from './store'
import { Timeline } from './timeline'
import { followWindow } from './window-bounds'

interface Session {
  id: string
  folder: string
  options: RecordOptions
  display: Display | null
  note: RecordingNote
  timeline: Timeline
  log: CursorLog
  /** Screen point to 0..1 of the picture; null when unknown */
  place: (p: Point) => Point | null
  files: Map<TrackName, { file: Promise<FileHandle>; queue: Promise<unknown> }>
  /** Settles when the capture window has handed everything over, or is gone */
  captured: Promise<string | undefined>
  captureDone: (error?: string) => void
  finishing?: Promise<string | null>
  /** The program that records the screen without the pointer. Settles before the streams are opened; null: Electron does it. */
  helper: Promise<HelperRun | null>
  helperRun?: HelperRun
  /** The helper ended by itself */
  helperProblem?: string
  barInPicture: boolean
  warning?: string
  /** Run in reverse order at the end */
  undo: (() => void)[]
}

const active = (s: RecorderState): boolean => s.phase !== 'idle' && s.phase !== 'error'
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, '0')}`

function cleanOptions(o: RecordOptions): RecordOptions {
  const text = (v: unknown): string => String(v ?? '').slice(0, 300)
  const r = o.region
  let region: Rect | undefined
  if (r && [r.x, r.y, r.width, r.height].every(Number.isFinite)) {
    const x = Math.min(0.99, Math.max(0, r.x))
    const y = Math.min(0.99, Math.max(0, r.y))
    region = { x, y, width: Math.min(1 - x, Math.max(0.01, r.width)), height: Math.min(1 - y, Math.max(0.01, r.height)) }
  }
  return {
    sourceId: text(o.sourceId), sourceKind: o.sourceKind === 'window' ? 'window' : 'screen', sourceName: text(o.sourceName),
    displayId: o.displayId ? text(o.displayId) : undefined, region: o.sourceKind === 'window' ? undefined : region,
    micId: o.micId ? text(o.micId) : null, cameraId: o.cameraId ? text(o.cameraId) : null,
    systemAudio: o.systemAudio === true, fps: o.fps === 30 ? 30 : 60, countdown: Math.min(10, Math.max(0, Math.round(Number(o.countdown)) || 0))
  }
}

export const register: Register = (ctx: Context) => {
  let state: RecorderState = { phase: 'idle', elapsed: 0 }
  let session: Session | null = null
  let shortcut = ''
  const setState = (next: RecorderState): void => {
    state = next
    ctx.emit('recorder:state', state)
  }

  registerProjects(ctx)
  registerFiles(ctx)
  registerRegion(ctx)

  // ---------- What can be recorded ----------
  let asking: Promise<CaptureSource[]> | null = null
  async function sources(): Promise<CaptureSource[]> {
    // Asking on Wayland opens the system's own picker, so that waits until recording starts.
    if (isWayland()) return [{ id: 'screen:ask', kind: 'screen', name: 'Choose when recording starts', thumbnail: '' }]
    const found = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 480, height: 300 }, fetchWindowIcons: true })
    const ours = new Set(BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId().split(':')[1]))
    const displays = screen.getAllDisplays()
    const screens = found.filter((s) => s.id.startsWith('screen:'))
    return found.filter((s) => s.id.startsWith('screen:') || !ours.has(s.id.split(':')[1])).map((s) => {
      const isScreen = s.id.startsWith('screen:')
      const display = isScreen ? displays.find((d) => String(d.id) === s.display_id) ?? displays[screens.indexOf(s)] : undefined
      const name = display && displays.length > 1 ? display.label || `Screen ${displays.indexOf(display) + 1}` : 'Whole screen'
      return {
        id: s.id, kind: isScreen ? 'screen' as const : 'window' as const, name: isScreen ? name : s.name,
        thumbnail: s.thumbnail.isEmpty() ? '' : `data:image/jpeg;base64,${s.thumbnail.toJPEG(75).toString('base64')}`,
        icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.resize({ width: 32 }).toDataURL() : undefined,
        displayId: display && String(display.id)
      }
    })
  }
  ctx.handle('recorder:sources', () => (asking ??= sources().finally(() => { asking = null })))

  // ---------- One recording ----------
  async function start(raw: RecordOptions): Promise<void> {
    if (session) throw new Error('A recording is already running.')
    const options = cleanOptions(raw)
    const id = newId()
    const folder = projectFolder(ctx.paths.projects, id)
    const now = new Date()
    const display = options.sourceKind === 'screen' && !isWayland()
      ? screen.getAllDisplays().find((d) => String(d.id) === options.displayId) ?? screen.getPrimaryDisplay() : null
    let captureDone!: Session['captureDone']
    const captured = new Promise<string | undefined>((resolve) => { captureDone = resolve })
    const name = options.sourceKind === 'window' ? options.sourceName.trim().slice(0, 60) : ''
    const s: Session = session = {
      id, folder, options, display, captured, captureDone,
      note: {
        title: `${name || 'Screen video'}, ${now.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`,
        createdAt: now.toISOString(), crop: options.region, drawCursor: false, tracks: {}
      },
      timeline: new Timeline(), log: new CursorLog(), place: () => null, files: new Map(), barInPicture: false, undo: [], helper: Promise.resolve(null)
    }
    setState({ phase: 'countdown', elapsed: 0, countdown: options.countdown })
    try {
      const disk = await statfs(ctx.paths.projects).catch(() => null)
      if (disk && disk.bavail * disk.bsize < 1e9) throw new Error('Less than 1 GB is free on this disk. Free some space before you record.')
      await mkdir(folder)
      await saveNote(s)
      if (display) s.place = (p) => placeIn(p, display.bounds)
      else if (options.sourceKind === 'window' && !isWayland()) {
        let first: Box | undefined
        s.undo.push(followWindow(options.sourceId, (box) => {
          first ??= box ?? undefined
          s.place = (p) => (box && first ? placeInWindow(p, box, first) : null)
        }))
      }
      ctx.getWindow('main')?.hide()
      await openBar(s)
      // After the bar, so that the helper finds our app and can leave it out
      s.helper = openHelper(s)
      const capture = await ctx.openWindow('recorder-capture', { show: false, width: 320, height: 200, skipTaskbar: true, webPreferences: { backgroundThrottling: false } })
      const gone = (): void => s.captureDone('The recording stopped unexpectedly.')
      capture.webContents.once('render-process-gone', gone)
      capture.once('closed', gone)
      void s.captured.then((error) => { if (session === s && !s.finishing) void finish(s, error).catch(console.error) })
    } catch (error) {
      if (session === s) await fail(s, error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  /** Starts the program that leaves the pointer out. null whenever it is missing or can't do it: then Electron records the screen. In the Tauri shell nothing else can, so the recording ends there. */
  async function openHelper(s: Session): Promise<HelperRun | null> {
    const command = findHelper({
      platform: process.platform, packaged: app.isPackaged, resources: process.resourcesPath, node: process.execPath,
      roots: [app.getAppPath(), join(app.getAppPath(), '..', '..')], override: process.env.SAYREEL_CAPTURE_HELPER
    })
    const only = !!process.env.SAYREEL_SHELL
    const without = (why: string): null => {
      if (only && session === s && !s.finishing) void finish(s, why).catch(console.error)
      return null
    }
    if (!command) return without('A part of Sayreel that records the screen is missing. Install Sayreel again.')
    if (isWayland() && !only) return null
    // Without a known place the pointer can't be drawn later. The first place of a window takes a moment.
    for (let i = 0; i < 40 && !isWayland() && !s.place({ x: 0, y: 0 }); i++) {
      await new Promise((r) => setTimeout(r, 100))
      if (session !== s || s.finishing) return null
    }
    if (!s.place({ x: 0, y: 0 }) && !only) return null
    let target: { display: string } | { window: string }
    if (isWayland()) target = { display: 'ask' }
    else if (s.display) {
      const { x, y, width, height } = s.display.bounds
      const middle = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
      const at = process.platform === 'win32' ? screen.dipToScreenPoint(middle) : middle
      target = { display: process.platform === 'win32' ? `${at.x},${at.y}` : String(s.display.id) }
    } else target = { window: s.options.sourceId.split(':')[1] }
    const output = join(s.folder, partName('screen'))
    const run = new HelperRun(command, { target, fps: s.options.fps, output, excludePid: process.pid }, ({ startedAt, width, height }) => {
      s.note.tracks.screen = { startedAt, width, height }
      void saveNote(s).catch(console.error)
    })
    s.undo.push(() => { if (!s.timeline.started) void run.kill() })
    try {
      await run.ready
    } catch (error) {
      console.warn(only ? 'The screen could not be recorded:' : 'The screen is recorded with the pointer in it:', error)
      await run.kill()
      await rm(output, { force: true })
      return without(error instanceof Error ? error.message : 'The screen could not be recorded.')
    }
    void run.ended.then((problem) => {
      if (session !== s || s.finishing) return
      s.helperProblem = problem?.code === 'closed' ? undefined : 'The screen recording ended early. The video up to there was kept.'
      if (s.timeline.started) void stop().catch(console.error)
      else void finish(s, 'The screen or window can no longer be recorded. Choose it again and try once more.').catch(console.error)
    })
    return (s.helperRun = run)
  }

  /** The capture window makes the small picture for the list from its own frames. With a helper it has none. */
  function takeThumbnail(s: Session): void {
    const timer = setTimeout(() => {
      void (async () => {
        const all = await desktopCapturer.getSources({ types: [s.options.sourceKind], thumbnailSize: { width: 1920, height: 1200 } })
        let picture = all.find((x) => x.id === s.options.sourceId)?.thumbnail
        if (!picture || picture.isEmpty()) return
        const { width, height } = picture.getSize()
        const r = s.options.region
        if (r) picture = picture.crop({ x: Math.round(r.x * width), y: Math.round(r.y * height), width: Math.max(1, Math.round(r.width * width)), height: Math.max(1, Math.round(r.height * height)) })
        if (picture.getSize().width > 960) picture = picture.resize({ width: 960 })
        if (session === s) await writeSafely(join(s.folder, 'thumbnail.png'), picture.toPNG())
      })().catch(console.error)
    }, 1000)
    s.undo.push(() => clearTimeout(timer))
  }

  const saveNote = (s: Session): Promise<void> => writeSafely(join(s.folder, 'recording.json'), JSON.stringify(s.note))

  async function openBar(s: Session): Promise<void> {
    const hides = canHideFromCapture(process.platform, release())
    const displays = screen.getAllDisplays()
    const at = barPlace(s.display, s.options.region, s.display ? displays : [screen.getDisplayNearestPoint(screen.getCursorScreenPoint())], hides)
    s.barInPicture = at.inPicture
    const bar = await ctx.openWindow('recorder-bar', {
      ...barSize, x: at.x, y: at.y, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, title: 'Recording'
    })
    bar.setContentProtection(true)
    bar.setAlwaysOnTop(true, 'screen-saver')
    bar.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    // Without a window manager the first position can be ignored.
    bar.setPosition(at.x, at.y)
    if (session === s) bar.showInactive()
  }

  ctx.handle('recorder:captureReady', async (step, info) => {
    const s = session
    const window = ctx.getWindow('recorder-capture')
    if (!s || s.finishing || !window) return
    const helper = await s.helper
    if (session !== s || s.finishing || window.isDestroyed()) return
    if (step === 'window') {
      nextDisplayMedia({ sourceId: helper ? undefined : s.options.sourceId, audio: s.options.systemAudio }, window.webContents)
      // A pointer whose place is unknown can't be drawn later, so the system's own has to be in the picture.
      const known = s.place({ x: 0, y: 0 }) !== null
      ctx.emit('recorder:capture', { action: 'start', options: s.options, cursor: known ? 'never' : 'always', screen: !helper }, 'recorder-capture')
    } else if (!s.timeline.started) {
      s.note.drawCursor = (!!helper || info?.cursorHidden === true) && s.place({ x: 0, y: 0 }) !== null
      s.warning = info?.warning
      // The Mac helper leaves out every window of ours, so the bar can stay.
      if (helper && s.display && process.platform === 'darwin') s.barInPicture = false
      countDown(s)
    }
  })

  function countDown(s: Session): void {
    let left = s.options.countdown
    const tick = (): void => {
      if (session !== s || s.finishing) return
      if (left <= 0) return begin(s)
      setState({ phase: 'countdown', elapsed: 0, countdown: left--, message: s.warning })
      const timer = setTimeout(tick, 1000)
      s.undo.push(() => clearTimeout(timer))
    }
    tick()
  }

  /** Both the capture window and the helper count from the same moment. */
  function tell(s: Session, action: 'pause' | 'resume' | 'stop', at: number): void {
    ctx.emit('recorder:capture', { action, at }, 'recorder-capture')
    s.helperRun?.[action](at)
  }

  function begin(s: Session): void {
    // The bar must be off the screen before the first frame, and back whenever nothing is recorded.
    const hideBar = s.barInPicture && !!shortcut
    if (hideBar) ctx.getWindow('recorder-bar')?.hide()
    const go = (): void => {
      if (session !== s || s.finishing) return
      const at = Date.now()
      s.timeline.resume(performance.now())
      s.note.startedAt = at
      void saveNote(s).catch(console.error)
      tell(s, 'resume', at)
      if (s.helperRun) takeThumbnail(s)
      follow(s)
      showProgress(s)
    }
    if (hideBar) setTimeout(go, 150)
    else go()
  }

  /** Pointer, clicks and shortcuts */
  function follow(s: Session): void {
    const pointer = (): Point | null => s.place(screen.getCursorScreenPoint())
    const move = setInterval(() => {
      const t = s.timeline.at(performance.now())
      const at = t === null ? null : pointer()
      if (t !== null && at) s.log.move(t, at)
    }, 16)
    let writing = Promise.resolve()
    const flush = (): void => {
      const lines = s.log.takeLines()
      if (lines) writing = writing.then(() => appendFile(join(s.folder, 'cursor.part.jsonl'), lines)).catch(console.error)
    }
    const save = setInterval(flush, 1000)
    s.undo.push(() => { clearInterval(move); clearInterval(save) })
    if (startInput().ok) {
      const off = onInput((event) => {
        const t = s.timeline.at(performance.now())
        if (t === null || event.type === 'mousemove') return
        const isMouse = event.type === 'mousedown' || event.type === 'mouseup'
        if (isMouse && onBar()) return
        s.log.input(t, event, isMouse ? pointer() : null)
      })
      s.undo.push(() => { off(); stopInput() })
    }
  }

  const onBar = (): boolean => {
    const bar = ctx.getWindow('recorder-bar')
    if (!bar?.isVisible()) return false
    const p = placeIn(screen.getCursorScreenPoint(), bar.getBounds())
    return p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1
  }

  function showProgress(s: Session): void {
    const tray = recordingTray({ stop: () => void stop().catch(console.error), pause, showBar: () => ctx.getWindow('recorder-bar')?.showInactive() })
    const awake = powerSaveBlocker.start('prevent-display-sleep')
    const update = (): void => {
      if (session !== s || s.finishing) return
      const elapsed = s.timeline.elapsed(performance.now())
      const paused = !s.timeline.running
      setState({ phase: paused ? 'paused' : 'recording', elapsed, projectId: s.id, message: s.warning })
      tray.update(paused, clock(elapsed))
    }
    const timer = setInterval(update, 500)
    s.undo.push(() => { clearInterval(timer); powerSaveBlocker.stop(awake); tray.close() })
    refresh = update
    update()
  }
  let refresh = (): void => {}

  function pause(paused: boolean): void {
    const s = session
    if (!s || s.finishing || !s.timeline.started || paused !== s.timeline.running) return
    const send = (): void => {
      if (session !== s || s.finishing || paused !== s.timeline.running) return
      const at = Date.now()
      if (paused) s.timeline.pause(performance.now())
      else s.timeline.resume(performance.now())
      tell(s, paused ? 'pause' : 'resume', at)
      if (paused) ctx.getWindow('recorder-bar')?.showInactive()
      refresh()
    }
    if (!paused && s.barInPicture && !!shortcut) {
      ctx.getWindow('recorder-bar')?.hide()
      setTimeout(send, 150)
    } else send()
  }

  async function stop(): Promise<string | null> {
    const s = session
    if (!s) return null
    if (s.finishing) return s.finishing
    if (!s.timeline.started) {
      await cancel()
      return null
    }
    const at = Date.now()
    s.timeline.pause(performance.now())
    tell(s, 'stop', at)
    return finish(s)
  }

  function finish(s: Session, error?: string): Promise<string | null> {
    return (s.finishing ??= (async () => {
      s.timeline.pause(performance.now())
      endHelpers(s)
      if (!s.timeline.started) return fail(s, error ?? 'The recording could not start.')
      setState({ phase: 'saving', elapsed: s.timeline.elapsed(performance.now()), projectId: s.id })
      const endedAt = Date.now()
      const problem = error ?? await Promise.race([
        s.captured, new Promise<string>((r) => { setTimeout(r, 60_000, 'The end of the recording could not be saved.').unref() })
      ]) ?? s.helperProblem
      try {
        const late = await s.helperRun?.finish(endedAt)
        if (late) console.warn('The screen track may be cut off:', late.message)
        await closeFiles(s)
        if (!(await finalize(s.folder, s.id, s.note, ctx.settings.get(), (duration) => s.log.finish(duration)))) {
          return await fail(s, problem ?? 'Nothing was recorded. Check the screen recording permission and try again.')
        }
      } catch (e) {
        // The pieces stay on disk. They are tried again when the app starts.
        console.error('The recording could not be finished:', e)
        closeWindows()
        session = null
        setState({ phase: 'error', elapsed: 0, message: 'The recording could not be finished. It is kept, and will be tried again the next time the app starts.' })
        await ctx.showMain('recorder')
        return null
      }
      closeWindows()
      session = null
      setState({ phase: 'idle', elapsed: 0, projectId: s.id, message: problem })
      ctx.emit('projects:changed', null)
      await ctx.showMain(`editor/${s.id}`)
      return s.id
    })())
  }

  function endHelpers(s: Session): void {
    for (const fn of s.undo.splice(0).reverse()) {
      try { fn() } catch (error) { console.error(error) }
    }
    refresh = () => {}
  }
  function closeWindows(): void {
    for (const name of ['recorder-capture', 'recorder-bar'] as const) ctx.getWindow(name)?.destroy()
  }
  async function closeFiles(s: Session): Promise<void> {
    const all = [...s.files.values()]
    s.files.clear()
    await Promise.allSettled(all.map(async (f) => {
      await f.queue
      await (await f.file).close()
    }))
  }
  async function throwAway(s: Session): Promise<void> {
    session = null
    endHelpers(s)
    closeWindows()
    await closeFiles(s)
    // On Windows a file that is still open can't be deleted.
    await s.helperRun?.kill()
    await rm(s.folder, { recursive: true, force: true, maxRetries: 3 })
  }
  async function fail(s: Session, message: string): Promise<null> {
    await throwAway(s).catch(console.error)
    setState({ phase: 'error', elapsed: 0, message })
    await ctx.showMain('recorder')
    return null
  }
  async function cancel(): Promise<void> {
    const s = session
    if (!s || s.finishing) return
    s.finishing = Promise.resolve(null)
    await throwAway(s)
    setState({ phase: 'idle', elapsed: 0 })
    await ctx.showMain('recorder')
  }

  ctx.handle('recorder:start', start)
  ctx.handle('recorder:pause', pause)
  ctx.handle('recorder:stop', stop)
  ctx.handle('recorder:cancel', cancel)
  ctx.handle('recorder:state', () => state)
  ctx.handle('recorder:restart', async () => {
    const s = session
    if (!s || s.finishing) return
    s.finishing = Promise.resolve(null)
    await throwAway(s)
    await start(s.options)
  })

  // ---------- From the capture window ----------
  const isTrack = (t: unknown): t is TrackName => trackNames.includes(t as TrackName)
  ctx.handle('recorder:trackInfo', async (track, { startedAt, width, height }) => {
    if (!session || !isTrack(track) || !Number.isFinite(startedAt)) return
    session.note.tracks[track] = { startedAt, width, height }
    await saveNote(session)
  })
  ctx.handle('recorder:chunk', (track, data) => {
    const s = session
    if (!s || !isTrack(track) || !(data instanceof Uint8Array)) throw new Error('Not recording')
    let f = s.files.get(track)
    if (!f) s.files.set(track, f = { file: open(join(s.folder, partName(track)), 'wx'), queue: Promise.resolve() })
    const target = f
    const done = target.queue.then(async () => (await target.file).appendFile(data))
    target.queue = done.catch(() => {})
    return done.catch((error: NodeJS.ErrnoException) => {
      throw new Error(error.code === 'ENOSPC' ? 'The disk is full. The video up to here was kept.' : `The recording could not be written: ${error.message}`)
    })
  })
  ctx.handle('recorder:captureDone', (error) => session?.captureDone(error))

  // ---------- Shortcut, start and end of the app ----------
  const onShortcut = (): void => {
    if (session?.finishing) return
    if (active(state)) void stop().catch(console.error)
    else void ctx.showMain('recorder')
  }
  const useShortcut = (wanted: string): void => {
    if (shortcut) globalShortcut.unregister(shortcut)
    shortcut = ''
    if (!wanted) return
    try { if (globalShortcut.register(wanted, onShortcut)) shortcut = wanted } catch { /* not a valid shortcut */ }
    if (!shortcut) console.warn(`The shortcut ${wanted} is used by another app.`)
  }
  useShortcut(ctx.settings.get().recorder.shortcut)
  ctx.settings.onChange((now, before) => { if (now.recorder.shortcut !== before.recorder.shortcut) useShortcut(now.recorder.shortcut) })
  ctx.onQuit(async () => {
    if (session?.timeline.started) await stop()
    else await cancel()
  })
  void recover(ctx.paths.projects, ctx.settings.get(), (id) => session?.id === id)
    .then((n) => { if (n) ctx.emit('projects:changed', null) })
    .catch((error) => console.error('Looking for unfinished recordings failed:', error))
}
