import type { Meeting, Translation } from '@shared/types'
import { languages } from '@shared/languages'
import type { Context } from '../context'
import { speakerName } from './export'
import type { MeetingStore } from './store'

/** Translates meetings one line at a time and stores lines as they come, so that a stop or a crash loses at most seconds. */
export class Translator {
  private readonly running = new Map<string, { to: string; done: number; total: number; stop: AbortController; work: Promise<Meeting> }>()

  constructor(private readonly ctx: Context, private readonly store: MeetingStore, private readonly saveMs = 2500) {}

  list(): { id: string; to: string; done: number; total: number }[] {
    return [...this.running].map(([id, { to, done, total }]) => ({ id, to, done, total }))
  }

  async stop(id: string): Promise<void> {
    const job = this.running.get(id)
    job?.stop.abort(new Error('Stopped'))
    await job?.work.catch(() => {})
  }

  async start(id: string, to: string): Promise<Meeting> {
    if (!languages.some(([code]) => code === to)) throw new Error('This language is not offered.')
    const now = this.running.get(id)
    if (now?.to === to) return now.work
    if (now) await this.stop(id)
    const m = this.store.get(id)
    if (m.status !== 'ready' || !m.transcript.segments.length) throw new Error('There is no finished transcript to translate yet.')
    const job = { to, done: 0, total: 1, stop: new AbortController(), work: Promise.resolve(m) }
    job.work = this.run(m, job).finally(() => {
      if (this.running.get(id) === job) this.running.delete(id)
      this.ctx.emit('meetings:translating', { id, to, done: job.total, total: job.total })
    })
    this.running.set(id, job)
    return job.work
  }

  private async run(m: Meeting, job: { to: string; done: number; total: number; stop: AbortController }): Promise<Meeting> {
    const { id } = m
    const { to } = job
    await Promise.resolve() // so that start() has noted the job
    const kept: Translation = { ...m.translations?.[to] }
    let saved = 0
    const save = (): void => {
      saved = Date.now()
      if (!this.store.has(id)) return job.stop.abort(new Error('This meeting is no longer there.'))
      this.store.update(id, { translateTo: to, translations: { ...this.store.get(id).translations, [to]: { ...kept } } })
      this.ctx.emit('meetings:changed', { id })
    }
    save()
    const lines = [...m.transcript.segments, ...m.actions].map(({ id: key, text }) => ({ id: key, text }))
    try {
      const all = await this.ctx.services.text.translate(lines, {
        to, from: m.transcript.language, have: kept, signal: job.stop.signal,
        dictionary: this.ctx.settings.get().dictionary,
        names: Object.keys(m.speakers).map((k) => speakerName(m, k)),
        onLine: (key, line) => {
          kept[key] = line
          if (Date.now() - saved > this.saveMs) save()
        },
        onProgress: (done, total) => {
          Object.assign(job, { done, total })
          this.ctx.emit('meetings:translating', { id, to, done: Math.min(done, total - 1), total })
        }
      })
      // Lines of a transcript that is gone don't stay.
      for (const key of Object.keys(kept)) if (!all[key]) delete kept[key]
    } catch (error) {
      if (this.store.has(id)) save()
      if (job.stop.signal.aborted && this.store.has(id)) return this.store.get(id)
      throw error
    }
    save()
    return this.store.get(id)
  }
}
