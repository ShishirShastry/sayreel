import type { FromWorker, Task, ToWorker } from './protocol'

/** The part of Electron's UtilityProcess used here */
export interface WorkerProcess {
  postMessage(message: ToWorker): void
  on(event: 'message', fn: (m: FromWorker) => void): unknown
  on(event: 'exit', fn: (code: number) => void): unknown
  kill(): boolean
}

export class TooLong extends Error {}
export class Crashed extends Error {}

const IDLE_MS = 5 * 60_000

interface Job { done(m: Extract<FromWorker, { type: 'done' }>): void; fail(e: Error): void }

/** Runs in the main process and talks to the worker. */
export class LlmClient {
  private worker: WorkerProcess | null = null
  private readonly jobs = new Map<number, Job>()
  private nextJob = 1
  private idle: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly start: () => WorkerProcess, private readonly model: (use?: Task['use']) => string | null, private readonly idleMs = IDLE_MS) {}

  ready = (): boolean => !!this.model()

  async generate(task: Task, signal?: AbortSignal): Promise<string> {
    const run = (): Promise<string> => this.request((job, model) => ({ type: 'generate', job, model, task }), signal, task.use)
    try {
      return await run()
    } catch (error) {
      // Once more in a fresh process; a second crash is the caller's to handle.
      if (!(error instanceof Crashed) || signal?.aborted) throw error
      return run()
    }
  }

  async warmUp(): Promise<void> {
    await this.request((job, model) => ({ type: 'load', job, model }))
  }

  private request(message: (job: number, model: string) => ToWorker, signal?: AbortSignal, use?: Task['use']): Promise<string> {
    const model = this.model(use)
    if (!model) return Promise.reject(new Error('No text model is installed yet. Download one in Settings.'))
    if (signal?.aborted) return Promise.reject(signal.reason)
    clearTimeout(this.idle)
    const id = this.nextJob++
    return new Promise<string>((done, fail) => {
      const close = (): void => {
        signal?.removeEventListener('abort', stop)
        this.jobs.delete(id)
        this.rest()
      }
      const stop = (): void => {
        this.worker?.postMessage({ type: 'cancel', job: id })
        close()
        fail(signal!.reason)
      }
      signal?.addEventListener('abort', stop, { once: true })
      this.jobs.set(id, {
        // A cut answer is half a sentence or broken JSON.
        done: (m) => { close(); m.cut ? fail(new Error('The model did not finish its answer.')) : done(m.text) },
        fail: (e) => { close(); fail(e) }
      })
      this.send(message(id, model))
    })
  }

  /** Ends the worker and everything it was doing. */
  async stop(reason: string): Promise<void> {
    clearTimeout(this.idle)
    const worker = this.worker
    if (!worker) return
    this.worker = null
    const gone = new Promise<void>((done) => {
      worker.on('exit', () => done())
      setTimeout(done, 3000).unref?.()
    })
    worker.kill()
    this.lose(new Error(reason))
    await gone
  }

  private lose(error: Error): void {
    const lost = [...this.jobs.values()]
    this.jobs.clear()
    for (const job of lost) job.fail(error)
  }

  private rest(): void {
    clearTimeout(this.idle)
    if (this.jobs.size || !this.worker) return
    this.idle = setTimeout(() => void this.stop('Idle'), this.idleMs)
    this.idle.unref?.()
  }

  private send(message: ToWorker): void {
    if (!this.worker) {
      const worker = this.start()
      this.worker = worker
      worker.on('message', (m) => {
        const job = this.jobs.get(m.job)
        if (m.type === 'done') job?.done(m)
        else job?.fail(m.code === 'too-long' ? new TooLong(m.message) : new Error(m.message))
      })
      worker.on('exit', () => {
        if (this.worker !== worker) return
        this.worker = null
        this.lose(new Crashed('The text model stopped unexpectedly. If it happens again, choose the smaller model in Settings.'))
      })
    }
    this.worker.postMessage(message)
  }
}
