import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { powerSaveBlocker, systemPreferences } from 'electron'
import type { Segment } from '@shared/types'
import type { Context, LiveSession } from '../context'
import { nextDisplayMedia } from '../lib/display-media'
import { isEcho, mergeStreams } from './segments'
import { Speaking } from './speaking'
import type { MeetingStore } from './store'
import { RATE, WavWriter } from './wav'

export type Source = 'mic' | 'system'
export const PARTS: Record<Source, string> = { mic: 'mic.wav', system: 'system.wav' }
const SOURCES: Source[] = ['mic', 'system']

/** The hidden window that holds the microphone. Opened when needed, closed when nothing uses it. */
export class CaptureWindow {
  private opening: Promise<void> | undefined
  private isReady: (() => void) | undefined
  onGone: (() => void) | undefined

  constructor(private readonly ctx: Context) {}

  open(): Promise<void> {
    return (this.opening ??= (async () => {
      const listening = new Promise<void>((resolve, reject) => {
        this.isReady = resolve
        setTimeout(() => reject(new Error('The recorder did not start. Try again.')), 20_000).unref()
      })
      const window = await this.ctx.openWindow('meeting-capture', {
        show: false, width: 300, height: 200, skipTaskbar: true, webPreferences: { backgroundThrottling: false }
      })
      const gone = (): void => {
        if (!this.opening) return
        this.opening = undefined
        setImmediate(() => this.onGone?.())
      }
      window.on('closed', gone)
      window.webContents.on('render-process-gone', () => setImmediate(() => {
        if (!window.isDestroyed()) window.destroy()
      }))
      await listening
    })().catch((error) => {
      this.close()
      throw error
    }))
  }

  ready(what: 'window' | 'system'): void {
    if (what === 'window') return this.isReady?.()
    nextDisplayMedia({ audio: true }, this.ctx.getWindow('meeting-capture')?.webContents)
  }

  close(): void {
    this.opening = undefined
    this.ctx.getWindow('meeting-capture')?.destroy()
  }
}

/** Keeps one source's file on the clock: holes become silence, so both files stay in step. */
export class Lane {
  heard = false
  level = 0
  problem = ''
  live: LiveSession | undefined

  constructor(readonly writer: WavWriter) {}

  add(pcm: Float32Array, t: number): void {
    const place = Math.round(t * RATE)
    const hole = place - this.writer.samples
    if (hole > RATE * 0.25) {
      for (let left = hole; left > 0; left -= RATE * 10) this.put(new Float32Array(Math.min(left, RATE * 10)))
    } else if (hole < -RATE * 0.5) {
      // A device clock that runs fast, or late pieces after a change of device
      pcm = pcm.subarray(Math.min(pcm.length, -hole))
      if (!pcm.length) return
    }
    let peak = 0
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]))
    this.level = peak
    if (peak > 0.002) this.heard = true
    this.put(pcm)
  }

  private put(pcm: Float32Array): void {
    this.writer.write(pcm)
    this.live?.push(pcm)
  }
}

/** One running recording */
export class Recording {
  readonly startedAt = new Date().toISOString()
  paused = false
  private begun = Date.now()
  private pausedFor = 0
  private pausedAt = 0
  /** Recorded time at which the capture window was last started; its clock begins at 0 */
  private base = 0
  private lanes = {} as Record<Source, Lane>
  private segments: Record<Source, Segment[]> = { mic: [], system: [] }
  /** For ids. Never goes down, unlike the lists, from which echoes are taken out. */
  private count: Record<Source, number> = { mic: 0, system: 0 }
  private awake = powerSaveBlocker.start('prevent-app-suspension')
  private timer: NodeJS.Timeout
  private saved = 0
  private done: (() => void) | undefined
  private closed = false
  private ending = false
  private monitor: Monitor | undefined
  private who: Speaking
  /** Linux: the sound server's own tool records what the loudspeakers play */
  private usesMonitor = false

  constructor(private readonly ctx: Context, private readonly store: MeetingStore, private readonly window: CaptureWindow,
    readonly id: string, private readonly onBroken: () => void) {
    for (const s of SOURCES) this.lanes[s] = new Lane(new WavWriter(join(store.folder(id), PARTS[s])))
    this.who = new Speaking(store.folder(id))
    this.timer = setInterval(() => this.tick(), 100)
    this.window.onGone = () => void this.reconnect()
  }

  elapsed(): number {
    return ((this.paused ? this.pausedAt : Date.now()) - this.begun - this.pausedFor) / 1000
  }

  async start(): Promise<void> {
    if (process.platform === 'darwin' && !(await systemPreferences.askForMediaAccess('microphone'))) {
      this.lanes.mic.problem = 'The microphone is not allowed. Turn it on in System Settings, Privacy & Security, Microphone.'
    }
    this.begun = Date.now()
    this.listen()
    if (process.platform === 'linux') {
      this.monitor = new Monitor((pcm) => {
        if (!this.paused) this.audio('system', pcm, this.elapsed() - pcm.length / RATE - this.base)
      })
      // The microphone doesn't wait for it. Without it, the capture window records the computer's sound as well.
      this.usesMonitor = true
      void this.monitor.start().then((works) => {
        if (works || this.ending) return
        this.usesMonitor = false
        this.send('start')
      })
    }
    await this.connect()
    // "Recording" is only true once sound arrives, or once it is clear that it won't.
    for (let i = 0; i < 120 && !this.lanes.mic.writer.samples && !this.lanes.mic.problem && !this.closed; i++) await new Promise((r) => setTimeout(r, 25))
  }

  private async connect(): Promise<void> {
    await this.window.open()
    if (this.closed) return
    this.base = Math.max(0, this.elapsed())
    this.send('start')
    if (this.paused) this.send('pause')
  }

  private async reconnect(tries = 2): Promise<void> {
    if (this.closed) return
    try {
      await this.connect()
    } catch (error) {
      if (tries > 1) return this.reconnect(tries - 1)
      console.error('The recorder window could not be opened again:', error)
      this.failed('mic', 'closed')
      if (!this.usesMonitor) this.failed('system', 'closed')
    }
  }

  private send(action: 'start' | 'stop' | 'pause' | 'resume'): void {
    this.ctx.emit('meetings:capture', { action, micId: this.ctx.settings.get().micId, system: !this.usesMonitor }, 'meeting-capture')
  }

  /** Live transcript of both sources, when a speech model is there */
  private listen(): void {
    const { speech } = this.ctx.services
    const { language, dictionary } = this.ctx.settings.get()
    try {
      if (!speech?.ready()) return
      for (const source of SOURCES) {
        this.lanes[source].live = speech.live({
          language, dictionary,
          onSegment: (s) => this.said(source, s),
          onPartial: (partial) => { if (!this.closed) this.ctx.emit('meetings:live', { id: this.id, segments: [], partial }) }
        })
      }
    } catch (error) {
      console.error('No live transcript:', error)
    }
  }

  private said(source: Source, s: Segment): void {
    if (this.closed || !s.text.trim()) return
    const mine = this.segments[source]
    const segment: Segment = { ...s, id: `${source}-${++this.count[source]}`, speaker: source === 'mic' ? 'me' : 'them' }
    mine.push(segment)
    const before = source === 'system' ? this.segments.mic.length : 0
    if (source === 'system') this.segments.mic = this.segments.mic.filter((m) => m.start < s.start - 30 || !isEcho(m, this.segments.system.slice(-20)))
    const segments = mergeStreams(this.segments.mic, this.segments.system)
    this.store.update(this.id, { transcript: { segments } })
    if (segments.includes(segment)) this.ctx.emit('meetings:live', { id: this.id, segments: [segment], partial: '' })
    // Something already shown turned out to be an echo.
    if (source === 'system' && this.segments.mic.length < before) this.ctx.emit('meetings:changed', { id: this.id })
  }

  audio(source: Source, pcm: Float32Array, t: number): void {
    if (this.closed || !(pcm instanceof Float32Array)) return
    const lane = this.lanes[source]
    try {
      lane.add(pcm, this.base + t)
    } catch (error) {
      console.error('Sound could not be written:', error)
      lane.problem = 'The sound could not be saved. Is the disk full?'
      this.onBroken()
    }
    if (lane.problem) { lane.problem = ''; this.report() }
  }

  /** The call page in the browser shows who is talking. */
  speaking(name: string, on: boolean): void {
    if (!this.closed) this.who.set(name, on && !this.paused, this.elapsed())
  }

  failed(source: Source, message: string): void {
    if (this.closed) return
    console.error(`No sound from ${source}:`, message)
    const mac = process.platform === 'darwin'
    this.lanes[source].problem = source === 'mic'
      ? /NotAllowed/.test(message) ? 'The microphone is not allowed. Turn it on in your system’s privacy settings.' : 'No microphone could be opened. Check that one is connected.'
      : mac ? 'The computer’s sound is not recorded. Allow it in System Settings, Privacy & Security, Screen & System Audio Recording.'
        : 'The computer’s sound can’t be recorded here. Only your microphone is recorded.'
    this.report()
    if (SOURCES.every((s) => this.lanes[s].problem)) this.onBroken()
  }

  problems(): string {
    return SOURCES.map((s) => this.lanes[s].problem).filter(Boolean).join(' ')
  }

  private report(): void {
    let text = this.problems()
    const quiet = this.elapsed() > 45 ? SOURCES.filter((s) => !this.lanes[s].heard && !this.lanes[s].problem) : []
    if (quiet.includes('mic')) text += ' Nothing has been heard from your microphone yet. Check that it isn’t muted.'
    if (quiet.includes('system')) {
      text += process.platform === 'darwin'
        ? ' Nothing has been heard from the computer yet. If others are talking, allow the app in System Settings, Privacy & Security, Screen & System Audio Recording.'
        : ' Nothing has been heard from the computer yet.'
    }
    const statusText = text.trim() || undefined
    if (this.store.get(this.id).statusText === statusText) return
    this.store.update(this.id, { statusText })
    this.ctx.emit('meetings:changed', { id: this.id })
  }

  private tick(): void {
    const { mic, system } = this.lanes
    this.ctx.emit('meetings:level', { mic: mic.level, system: system.level })
    mic.level *= 0.7
    system.level *= 0.7
    const now = this.elapsed()
    if (now - this.saved >= 5) {
      this.saved = now
      this.store.update(this.id, { duration: now })
      this.report()
    }
  }

  pause(paused: boolean): void {
    if (this.paused === paused) return
    if (paused) this.pausedAt = Date.now()
    else this.pausedFor += Date.now() - this.pausedAt
    this.paused = paused
    this.send(paused ? 'pause' : 'resume')
  }

  captureDone(): void {
    this.done?.()
  }

  /** Closes the devices and the files. wait = also take what is still on its way. */
  async stop(wait = true): Promise<void> {
    this.ending = true
    clearInterval(this.timer)
    this.window.onGone = undefined
    if (wait && this.ctx.getWindow('meeting-capture')) {
      await new Promise<void>((resolve) => {
        this.done = resolve
        setTimeout(resolve, 5000)
        this.send('stop')
      })
    }
    this.monitor?.stop()
    this.who.end(this.elapsed())
    for (const s of SOURCES) this.lanes[s].writer.close()
    if (powerSaveBlocker.isStarted(this.awake)) powerSaveBlocker.stop(this.awake)
    // The last words of the live transcript are kept in case the final one fails.
    if (wait) {
      const ends = SOURCES.map((s) => this.lanes[s].live?.finish())
      await Promise.race([Promise.allSettled(ends), new Promise((r) => setTimeout(r, 3000))])
    }
    this.closed = true
    for (const s of SOURCES) this.lanes[s].live?.cancel()
    this.store.update(this.id, { duration: this.elapsed(), statusText: undefined })
  }
}

/** What the loudspeakers play, on Linux with PulseAudio or PipeWire. Follows the default output. */
class Monitor {
  private child: ChildProcess | undefined
  private sink = ''
  private timer: NodeJS.Timeout | undefined
  private rest = Buffer.alloc(0)
  private stopped = false

  constructor(private readonly onPcm: (pcm: Float32Array) => void) {}

  private defaultSink(): Promise<string> {
    return new Promise((resolve) => execFile('pactl', ['get-default-sink'], { timeout: 3000 }, (error, out) => resolve(error ? '' : out.trim())))
  }

  async start(): Promise<boolean> {
    this.sink = await this.defaultSink()
    if (!this.sink || this.stopped || !(await this.open()) || this.stopped) return false
    this.timer = setInterval(async () => {
      const sink = await this.defaultSink()
      if (this.stopped || !sink || (sink === this.sink && this.child)) return
      this.sink = sink
      this.child?.kill()
      await this.open()
    }, 3000)
    return true
  }

  /** True once sound arrives; monitors send silence as well. */
  private open(): Promise<boolean> {
    return new Promise((resolve) => {
      const child = spawn('parec', [`--device=${this.sink}.monitor`, '--format=float32le', '--rate=16000', '--channels=1', '--latency-msec=100'],
        { stdio: ['ignore', 'pipe', 'ignore'] })
      this.child = child
      this.rest = Buffer.alloc(0)
      const late = setTimeout(() => { child.kill(); resolve(false) }, 4000)
      child.stdout.on('data', (data: Buffer) => {
        if (this.stopped || this.child !== child) return
        clearTimeout(late)
        resolve(true)
        const all = Buffer.concat([this.rest, data])
        const n = Math.floor(all.length / 4)
        this.rest = all.subarray(n * 4)
        const pcm = new Float32Array(n)
        for (let i = 0; i < n; i++) pcm[i] = all.readFloatLE(i * 4)
        if (n) this.onPcm(pcm)
      })
      const gone = (): void => {
        clearTimeout(late)
        if (this.child === child) this.child = undefined
        resolve(false)
      }
      child.on('error', gone)
      child.on('exit', gone)
    })
  }

  stop(): void {
    this.stopped = true
    clearInterval(this.timer)
    this.child?.kill()
  }
}

