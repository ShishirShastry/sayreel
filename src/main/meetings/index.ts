import { constants, existsSync } from 'node:fs'
import { copyFile, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { app, clipboard, ClipboardItem, desktopCapturer, dialog, Notification, shell, systemPreferences } from 'electron'
import { mediaUrl } from '@shared/api'
import type { Meeting } from '@shared/types'
import type { BrowserCall, Context, Register } from '../context'
import { CallWatch, look, type Call, type CallApp, nameFromTitles } from './detect'
import { findHelper } from '../recorder/helper'
import { exportMeeting, fileName, forClipboard, toDocx } from './export'
import { Processor } from './process'
import { CaptureWindow, PARTS, Recording } from './recording'
import { MeetingStore, removeQuietly } from './store'
import { Translator } from './translate'
import { WavWriter } from './wav'

const VIDEO = ['mp4', 'mov', 'webm', 'mkv', 'm4v']
const AUDIO = ['wav', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac']
const editable = ['title', 'notes', 'speakers', 'actions', 'highlights', 'summary', 'transcript', 'translateTo'] as const

export const register: Register = async (ctx) => {
  const store = new MeetingStore(ctx.paths.meetings)
  await store.load()
  const window = new CaptureWindow(ctx)
  const processor = new Processor(ctx, store)
  const translator = new Translator(ctx, store)
  let recording: Recording | undefined
  let starting: Promise<string> | undefined
  let stopping: Promise<string | null> | undefined
  const imports = new Map<string, { writer: WavWriter; peak: number; source: string }>()

  /** From the browser extension, the newest last */
  let pages: BrowserCall[] = []
  const joined = (): BrowserCall | undefined => pages.findLast((c) => c.joined)

  const changed = (id: string): void => ctx.emit('meetings:changed', { id })
  const closeWindowIfUnused = (): void => {
    if (!recording && !starting && !imports.size && !joined()) window.close()
  }

  // ---------- Recording ----------
  const start = (opts: { title?: string; app?: CallApp } = {}): Promise<string> => {
    if (recording && !stopping) return Promise.resolve(recording.id)
    return (starting ??= (async () => {
      await stopping
      const here = joined()
      const called = opts.app ?? here?.app
      const date = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long' })
      const kind = called && called !== 'other' ? called[0].toUpperCase() + called.slice(1) : 'Meeting'
      const m = store.create({
        title: opts.title?.trim() || here?.title || `${kind} on ${date}`, app: called,
        speakers: { me: ctx.settings.get().meetings.myName || 'Me', them: 'Others' }
      })
      // When neither source works there is nothing to keep going for.
      const mine = new Recording(ctx, store, window, m.id, () => void stop())
      recording = mine
      try {
        await mine.start()
      } catch (error) {
        await mine.stop(false)
        recording = undefined
        store.update(m.id, { status: 'error', error: 'The recording could not start. Try again.' })
        throw error
      } finally {
        changed(m.id)
      }
      return m.id
    })().finally(() => (starting = undefined)))
  }

  const stop = (): Promise<string | null> => {
    if (stopping) return stopping
    if (!recording && !starting) return Promise.resolve(null)
    return (stopping = (async () => {
      await starting?.catch(() => {})
      const mine = recording
      if (!mine) return null
      await mine.stop()
      recording = undefined
      closeWindowIfUnused()
      const problems = mine.problems()
      void processor.add(mine.id).then(() => {
        if (problems && store.has(mine.id) && !store.get(mine.id).transcript.segments.length) {
          store.update(mine.id, { error: problems, ...(store.get(mine.id).duration < 1 && { status: 'error' }) })
          changed(mine.id)
        }
      })
      return mine.id
    })().finally(() => (stopping = undefined)))
  }

  ctx.handle('meetings:start', (opts) => start(opts))
  ctx.handle('meetings:stop', () => stop())
  ctx.handle('meetings:pause', (paused) => {
    if (!recording) return
    recording.pause(!!paused)
    changed(recording.id)
  })
  ctx.handle('meetings:active', () => (recording && !stopping ? { id: recording.id, startedAt: recording.startedAt, paused: recording.paused, elapsed: recording.elapsed() } : null))
  ctx.handle('meetings:captureReady', (what) => window.ready(what))
  ctx.handle('meetings:audio', (source, pcm, t) => recording?.audio(source === 'mic' ? 'mic' : 'system', pcm, t))
  ctx.handle('meetings:captureError', (source, message) => recording?.failed(source === 'mic' ? 'mic' : 'system', message))
  ctx.handle('meetings:captureDone', () => recording?.captureDone())
  ctx.onQuit(async () => {
    await Promise.all(translator.list().map((t) => translator.stop(t.id)))
    // The files are closed now; the rest is done at the next start.
    for (const i of imports.values()) i.writer.close()
    await recording?.stop(false)
    store.saveIndex()
  })

  // ---------- Library ----------
  const notBusy = (id: string): void => {
    if (recording?.id === id) throw new Error('This meeting is being recorded. Stop the recording first.')
    if (processor.busy(id) || imports.has(id)) throw new Error('This meeting is still being worked on. Try again when it is done.')
  }

  ctx.handle('meetings:list', (query) => store.list(query))
  ctx.handle('meetings:get', (id) => store.get(id))
  ctx.handle('meetings:update', (id, patch) => {
    const allowed = Object.fromEntries(editable.filter((k) => patch[k] !== undefined).map((k) => [k, patch[k]])) as Partial<Meeting>
    if (recording?.id === id) delete allowed.transcript
    const m = store.update(id, allowed)
    changed(id)
    return m
  })
  ctx.handle('meetings:delete', async (id) => {
    notBusy(id)
    await translator.stop(id)
    const folder = store.folder(id)
    if (existsSync(folder)) {
      await shell.trashItem(folder).catch((error) => {
        console.error('Not moved to the bin:', error)
        throw new Error(`The meeting could not be moved to the bin. Its files are in ${folder}.`)
      })
    }
    store.forget(id)
    changed(id)
  })
  ctx.handle('meetings:retranscribe', async (id) => {
    notBusy(id)
    await translator.stop(id)
    if (!store.get(id).audioFile) throw new Error('The sound of this meeting was not kept, so it can’t be transcribed again.')
    void processor.add(id, true)
  })
  ctx.handle('meetings:summarize', (id, templateId) => processor.summarize(id, templateId))
  ctx.handle('meetings:translate', (id, to) => {
    notBusy(id)
    ctx.settings.set({ meetings: { translateTo: to } })
    return translator.start(id, to)
  })
  ctx.handle('meetings:stopTranslating', (id) => translator.stop(id))
  ctx.handle('meetings:translating', () => translator.list())
  ctx.handle('meetings:templates', () => processor.templates())
  ctx.handle('meetings:ask', async (question, meetingId) => {
    if (!question.trim()) throw new Error('Type a question first.')
    const meetings = meetingId ? [store.get(meetingId)] : (await store.relevant(question, 12)).filter((m) => m.transcript.segments.length)
    return ctx.services.text.ask(question, meetings)
  })

  // ---------- Import ----------
  ctx.handle('meetings:import', async (path) => {
    let file = path
    if (!file) {
      const options = {
        properties: ['openFile' as const],
        filters: [{ name: 'Audio and video', extensions: [...AUDIO, ...VIDEO] }, { name: 'All files', extensions: ['*'] }]
      }
      const main = ctx.getWindow('main')
      file = (await (main ? dialog.showOpenDialog(main, options) : dialog.showOpenDialog(options))).filePaths[0]
      if (!file) return null
    }
    file = resolve(file)
    if (!existsSync(file)) throw new Error('This file is no longer there.')
    const ext = extname(file).slice(1).toLowerCase()
    if (![...AUDIO, ...VIDEO].includes(ext)) throw new Error(`Files of this kind can’t be imported. Use ${[...AUDIO, ...VIDEO].join(', ')}.`)
    const isVideo = VIDEO.includes(ext)
    const source = `${isVideo ? 'video' : 'original'}.${ext}`
    const m = store.create({ title: basename(file, extname(file)), status: 'processing', statusText: 'Copying the file', ...(isVideo && { videoFile: source }) })
    changed(m.id)
    const folder = store.folder(m.id)
    void (async () => {
      await copyFile(file, join(folder, source), constants.COPYFILE_FICLONE)
      imports.set(m.id, { writer: new WavWriter(join(folder, 'audio.wav')), peak: 0, source })
      await window.open()
      store.update(m.id, { statusText: 'Reading the sound' })
      changed(m.id)
      ctx.emit('meetings:decode', { id: m.id, url: mediaUrl('meetings', m.id, source) }, 'meeting-capture')
    })().catch((error) => {
      console.error('Import failed:', error)
      failImport(m.id, 'The file could not be copied. Check that there is enough space on the disk.')
    })
    return m.id
  })

  const failImport = (id: string, error: string): void => {
    const job = imports.get(id)
    job?.writer.close()
    imports.delete(id)
    removeQuietly(join(store.folder(id), 'audio.wav'))
    store.update(id, { status: 'error', statusText: undefined, error })
    changed(id)
    closeWindowIfUnused()
  }

  ctx.handle('meetings:importAudio', (id, pcm, last) => {
    const job = imports.get(id)
    if (!job) return
    try {
      job.writer.write(pcm)
    } catch {
      return failImport(id, 'The sound could not be saved. Is the disk full?')
    }
    if (!last) return
    if (!job.writer.samples) return failImport(id, 'No sound could be read from this file.')
    job.writer.close()
    imports.delete(id)
    const m = store.update(id, { duration: job.writer.samples / 16000, audioFile: 'audio.wav' })
    if (!m.videoFile) removeQuietly(join(store.folder(id), job.source))
    closeWindowIfUnused()
    void processor.add(id)
  })

  // ---------- Export ----------
  const save = async (name: string, format: string, write: (path: string) => Promise<void>): Promise<string | null> => {
    const options = { defaultPath: join(app.getPath('documents'), `${name}.${format}`), filters: [{ name: format.toUpperCase(), extensions: [format] }] }
    const main = ctx.getWindow('main')
    const { filePath } = await (main ? dialog.showSaveDialog(main, options) : dialog.showSaveDialog(options))
    if (!filePath) return null
    try {
      await write(filePath)
    } catch (error) {
      console.error('Export failed:', error)
      throw new Error('The file could not be saved there. Pick another folder.')
    }
    return filePath
  }
  ctx.handle('meetings:export', async (id, format, words) => {
    const m = store.get(id)
    const audio = m.audioFile && join(store.folder(id), m.audioFile)
    if (format === 'wav') {
      if (!audio || !existsSync(audio)) throw new Error('The sound of this meeting was not kept.')
      return save(fileName(m.title), format, (path) => copyFile(audio, path))
    }
    const content = exportMeeting(m, format, words)
    return save(fileName(m.title), format, (path) => writeFile(path, content))
  })
  ctx.handle('meetings:exportAll', async () => {
    const meetings = store.ids('ready').map((id) => store.get(id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    if (!meetings.length) throw new Error('There are no finished meetings yet.')
    return save('All meetings', 'docx', (path) => writeFile(path, toDocx(meetings)))
  })
  ctx.handle('meetings:copy', async (id, what, words) => {
    const { text, html } = forClipboard(store.get(id), what, words)
    await clipboard.write([new ClipboardItem({ 'text/plain': text, 'text/html': html })])
  })

  // ---------- Unfinished work from last time ----------
  for (const id of [...store.ids('recording'), ...store.ids('processing')]) {
    const folder = store.folder(id)
    const m = store.get(id)
    if (m.audioFile || Object.values(PARTS).some((f) => existsSync(join(folder, f)))) void processor.add(id)
    else store.update(id, { status: 'error', statusText: undefined, error: 'The app closed before this was done, and no sound was saved. Record or import it again.' })
  }

  watchCalls(ctx, () => !!recording || !!starting, () => pages.length > 0, (call) => start({ app: call.app }))

  ctx.services.calls = {
    browser: (now) => {
      const before = joined()
      const fresh = now.find((c) => c.joined && !pages.some((p) => p.page === c.page && p.joined))
      pages = now
      // The hidden window is made ahead, without the microphone, so that a press records at once.
      if (joined()) window.open().catch(() => {}) // start() tells what is wrong
      else closeWindowIfUnused()
      if (fresh && !recording && !starting && ctx.settings.get().meetings.detectCalls) void bringUp(ctx).then(() => ctx.emit('meetings:callDetected', { app: fresh.app }))
      if (before && !joined()) ctx.emit('meetings:callEnded', null)
    },
    speaking: (name, on) => {
      if (name !== ctx.settings.get().meetings.myName) recording?.speaking(name, on)
    }
  }
}

/** Notices a call and brings the app up, ready to record. It never records by itself. */
function watchCalls(ctx: Context, isRecording: () => boolean, hasPage: () => boolean, record: (call: Call) => Promise<string>): void {
  const shown = new Set<Notification>()
  const helper = findHelper({
    platform: process.platform, packaged: app.isPackaged, resources: process.resourcesPath, node: process.execPath,
    roots: [app.getAppPath(), join(app.getAppPath(), '..', '..')]
  })?.file
  const watch = new CallWatch((call) => {
    if (isRecording() || !ctx.settings.get().meetings.detectCalls) return
    void bringUp(ctx).then(() => ctx.emit('meetings:callDetected', { app: call.app }))
    if (!Notification.isSupported()) return
    const note = new Notification({
      title: call.label === 'your browser' ? 'A call may have started in your browser' : `A ${call.label} call has started`,
      body: 'Record it for your notes? Tell the others that you are recording.',
      actions: [{ type: 'button', text: 'Record' }]
    })
    shown.add(note) // or its buttons stop working when it is cleaned up
    note.on('action', () => void record(call).then((id) => ctx.showMain(`meetings/${id}`)).catch((error) => {
      console.error('Recording did not start:', error)
      void ctx.showMain('meetings')
    }))
    note.on('click', () => void ctx.showMain('meetings'))
    note.on('close', () => shown.delete(note))
    note.show()
  }, (call) => call.app !== 'other')
  let failures = 0
  let looking = false
  const timer = setInterval(async () => {
    if (!ctx.settings.get().meetings.detectCalls || failures > 5 || looking) return
    looking = true
    try {
      const calls = await look(new Set([process.pid, ...app.getAppMetrics().map((m) => m.pid)]), helper)
      watch.update(await Promise.all(calls.map((c) => nameBrowserCall(c))), (call) => isRecording() || (call.key === 'browser' && hasPage()))
      failures = 0
    } catch (error) {
      // For example no sound server. Don't keep trying all day.
      if (++failures > 5) console.error('Calls can’t be noticed on this computer:', error)
    } finally {
      looking = false
    }
  }, 3000)
  ctx.onQuit(() => clearInterval(timer))
}

/** Shows the app above the other windows without taking the keyboard from the call. */
async function bringUp(ctx: Context): Promise<void> {
  const open = ctx.getWindow('main')
  if (!open) {
    await ctx.showMain('meetings')
    return new Promise((ready) => setTimeout(ready, 700)) // until the page listens
  }
  if (open.isMinimized()) open.restore()
  open.showInactive()
  open.moveTop()
}

let named: { at: number; call: Call } | undefined
/** Window titles tell which call is open in the browser, where they can be read without asking for permission. */
async function nameBrowserCall(call: Call): Promise<Call> {
  if (call.key !== 'browser' || process.env.WAYLAND_DISPLAY) return call
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') return call
  if (named && Date.now() - named.at < 30_000) return named.call // reading titles is slow, and a call is long
  try {
    const titles = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })).map((s) => s.name)
    const result = nameFromTitles(call, titles)
    if (result.app !== 'other') named = { at: Date.now(), call: result }
    return result
  } catch {
    return call // the general name will do
  }
}
