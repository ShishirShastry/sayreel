import type { Segment, Transcript } from '@shared/types'
import type { LiveSession, SpeechService, TranscribeOptions } from '../context'
import type { FromWorker, JobOptions, ModelFiles, ToWorker } from './protocol'

/** The part of Electron's UtilityProcess used here */
export interface WorkerProcess {
  postMessage(message: ToWorker): void
  on(event: 'message', fn: (m: FromWorker) => void): unknown
  on(event: 'exit', fn: (code: number) => void): unknown
  kill(): boolean
}

interface Job {
  message(m: FromWorker): void
  /** The worker is gone: it crashed, or was stopped on purpose */
  lost(error: Error, stopped: boolean): void
}

const RATE = 16000
const PIECE = RATE * 30
/** The model takes about 1 GB of memory, so it goes when nobody has spoken for a while. It loads again in a few seconds. */
const IDLE_MS = 20 * 60_000
const CRASHED = 'Speech recognition stopped unexpectedly. Try again. If it happens again, choose a smaller speech model.'
const NO_MODEL = 'No speech model is installed yet. Download one in Settings.'

/** Runs in the main process and talks to the worker. */
export class SpeechClient implements SpeechService {
  private worker: WorkerProcess | null = null
  private readonly jobs = new Map<number, Job>()
  private nextJob = 1
  private idle: ReturnType<typeof setTimeout> | undefined
  /** Settles when the workers that were stopped have closed their files */
  private leaving: Promise<unknown> = Promise.resolve()
  private loaded = ''

  constructor(private readonly start: () => WorkerProcess, private readonly pick: (language?: string, live?: boolean) => ModelFiles | null) {}

  ready(): boolean {
    return !!this.pick()
  }

  async warmUp(): Promise<void> {
    const model = this.pick(undefined, true)
    if (!model) return
    await new Promise<void>((done, fail) => {
      const job = this.open({
        message: (m) => {
          this.close(job)
          if (m.type === 'error') fail(new Error(m.message))
          else done()
        },
        lost: fail
      })
      this.send({ type: 'warmUp', job, model })
    })
  }

  async transcribe(pcm: Float32Array, options: TranscribeOptions = {}): Promise<Transcript> {
    const model = this.pick(options.language)
    if (!model) throw new Error(NO_MODEL)
    return new Promise<Transcript>((done, fail) => {
      let at = 0
      const next = (): void => {
        if (at >= pcm.length) return this.send({ type: 'end', job })
        // slice, because sending a view would copy the whole recording behind it
        this.send({ type: 'audio', job, pcm: pcm.slice(at, at + PIECE) })
        at += PIECE
      }
      const job = this.open({
        message: (m) => {
          if (m.type === 'ack') {
            options.onProgress?.(m.progress)
            next()
          } else if (m.type === 'done') {
            this.close(job)
            done({ ...(m.language ? { language: m.language } : {}), segments: m.segments })
          } else if (m.type === 'error') {
            this.close(job)
            fail(new Error(m.message))
          }
        },
        lost: fail
      })
      this.send({ type: 'start', job, model, options: jobOptions(options, { live: false, partials: false, total: pcm.length }) })
      next()
    })
  }

  live(options: Parameters<SpeechService['live']>[0]): LiveSession {
    const model = this.pick(options.language, true)
    if (!model) throw new Error(NO_MODEL)
    return new Live(this, model, options)
  }

  /** Ends the worker and everything it was doing. Work that comes in meanwhile gets a new worker. */
  async stop(reason: string): Promise<void> {
    const worker = this.worker
    if (worker) {
      const gone = new Promise<void>((done) => {
        worker.on('exit', () => done())
        setTimeout(done, 3000).unref?.()
      })
      this.leaving = Promise.all([this.leaving, gone])
      this.gone(new Error(reason), true)
      worker.kill()
    }
    await this.leaving
  }

  private gone(error: Error, stopped: boolean): void {
    this.worker = null
    const lost = [...this.jobs.values()]
    this.jobs.clear()
    for (const job of lost) job.lost(error, stopped)
  }

  // ---- for the sessions
  open(job: Job): number {
    clearTimeout(this.idle)
    const id = this.nextJob++
    this.jobs.set(id, job)
    return id
  }
  close(id: number): void {
    this.jobs.delete(id)
    clearTimeout(this.idle)
    if (this.jobs.size) return
    this.idle = setTimeout(() => void this.stop('Idle'), IDLE_MS)
    this.idle.unref?.()
  }
  send(message: ToWorker): void {
    if ('model' in message) {
      // Two models in one process would need twice the memory, so another one starts afresh when nothing else is running.
      if (this.worker && this.loaded !== message.model.id && this.jobs.size === 1) {
        const old = this.worker
        this.worker = null
        old.kill()
      }
      this.loaded = message.model.id
    }
    if (!this.worker) {
      const worker = this.start()
      this.worker = worker
      worker.on('message', (m) => this.jobs.get(m.job)?.message(m))
      worker.on('exit', () => {
        if (this.worker === worker) this.gone(new Error(CRASHED), false)
      })
    }
    this.worker.postMessage(message)
  }
}

const jobOptions = (o: TranscribeOptions, rest: Pick<JobOptions, 'live' | 'partials' | 'total'>): JobOptions => ({
  ...rest,
  language: o.language,
  dictionary: o.dictionary ?? [],
  diarize: !!o.diarize,
  speakers: typeof o.diarize === 'object' ? o.diarize.speakers : undefined
})

/** One microphone. When the worker crashes it goes on in a new one, with the audio that was not dealt with yet. */
class Live implements LiveSession {
  private job = 0
  private readonly segments: Segment[] = []
  /** Audio the worker has not dealt with yet, and where it begins */
  private kept: Float32Array[] = []
  private keptFrom = 0
  /** Where the current worker's job begins */
  private base = 0
  private crashes = 0
  private over = false
  private error: Error | null = null
  private ending: { promise: Promise<Segment[]>; done(s: Segment[]): void; fail(e: Error): void } | null = null

  constructor(private readonly client: SpeechClient, private readonly model: ModelFiles, private readonly options: Parameters<SpeechService['live']>[0]) {
    this.begin()
  }

  push(pcm: Float32Array): void {
    if (this.over || this.ending || !pcm.length) return
    const own = pcm.slice()
    this.kept.push(own)
    this.client.send({ type: 'audio', job: this.job, pcm: own })
    // Long silence brings no segments; two minutes are more than the longest stretch of speech.
    let samples = this.kept.reduce((n, p) => n + p.length, 0)
    while (samples - this.kept[0].length > RATE * 120) samples -= this.drop()
  }

  finish(): Promise<Segment[]> {
    if (this.ending) return this.ending.promise
    let resolve!: (s: Segment[]) => void
    let reject!: (e: Error) => void
    const promise = new Promise<Segment[]>((done, fail) => ([resolve, reject] = [done, fail]))
    this.ending = { promise, done: resolve, fail: reject }
    if (this.error) reject(this.error)
    else if (this.over) resolve(this.segments)
    else this.client.send({ type: 'end', job: this.job })
    return promise
  }

  cancel(): void {
    if (this.over) return
    this.client.send({ type: 'cancel', job: this.job })
    this.client.close(this.job)
    this.over = true
    this.kept = []
    this.ending?.done(this.segments)
  }

  private drop(): number {
    const piece = this.kept.shift()!
    this.keptFrom += piece.length
    return piece.length
  }

  private begin(): void {
    this.base = this.keptFrom
    this.job = this.client.open({ message: (m) => this.message(m), lost: (e, stopped) => this.lost(e, stopped) })
    this.client.send({
      type: 'start', job: this.job, model: this.model,
      options: { ...jobOptions(this.options, { live: true, partials: !!this.options.onPartial, total: 0 }), diarize: false }
    })
    for (const pcm of this.kept) this.client.send({ type: 'audio', job: this.job, pcm })
    if (this.ending) this.client.send({ type: 'end', job: this.job })
  }

  private message(m: FromWorker): void {
    if (this.over) return
    if (m.type === 'partial') this.options.onPartial?.(m.text)
    else if (m.type === 'segments') {
      const shift = this.base / RATE
      for (const s of m.segments) {
        const segment: Segment = shift
          ? { ...s, start: s.start + shift, end: s.end + shift, words: s.words?.map((w) => ({ ...w, start: w.start + shift, end: w.end + shift })) }
          : s
        this.segments.push(segment)
        this.options.onSegment(segment)
      }
      while (this.kept.length && this.keptFrom + this.kept[0].length <= this.base + m.until) this.drop()
    } else if (m.type === 'done') this.close()
    else if (m.type === 'error') this.close(new Error(m.message))
  }

  private lost(error: Error, stopped: boolean): void {
    if (this.over) return
    if (stopped || ++this.crashes > 2) return this.close(error)
    this.begin()
  }

  private close(error?: Error): void {
    this.over = true
    this.kept = []
    this.client.close(this.job)
    if (error) {
      this.error = error
      this.ending?.fail(error)
    } else this.ending?.done(this.segments)
  }
}
