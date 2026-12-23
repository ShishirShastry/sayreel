import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ActionItem, Meeting, Segment } from '@shared/types'
import type { Context } from '../context'
import { PARTS } from './recording'
import { mergeStreams, nameVoices, shift } from './segments'
import { nameByPage, readSpeaking } from './speaking'
import { removeQuietly, type MeetingStore } from './store'
import { mixToStereo, RATE, readChannel, wavInfo } from './wav'

const AUDIO = 'audio.wav'
/** Longer recordings are read in parts to limit memory; voices are then told apart within each part. */
const PART = 3 * 3600 * RATE

export const isDefaultTitle = (title: string): boolean => /^(Meeting|Zoom|Teams|Slack|Meet|Call)( on .*)?$/.test(title)

export const reason = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error: /, '').replace(/[.\s]*$/, '.')

/** After a recording or an import: join the sound, write the transcript, tell voices apart, summarize. */
export class Processor {
  private queue: Promise<void> = Promise.resolve()
  private waiting = new Set<string>()

  constructor(private readonly ctx: Context, private readonly store: MeetingStore) {}

  busy(id: string): boolean {
    return this.waiting.has(id)
  }

  add(id: string, redo = false): Promise<void> {
    if (this.waiting.has(id)) return this.queue
    this.waiting.add(id)
    this.set(id, { status: 'processing', statusText: 'Waiting', error: undefined })
    this.queue = this.queue.then(() => this.run(id, redo)).catch((error) => {
      console.error('Processing failed:', error)
      if (this.store.has(id)) this.set(id, { status: 'error', statusText: undefined, error: reason(error) })
    }).finally(() => this.waiting.delete(id))
    return this.queue
  }

  private set(id: string, patch: Partial<Meeting>): Meeting {
    const m = this.store.update(id, patch)
    this.ctx.emit('meetings:changed', { id })
    return m
  }

  private async run(id: string, redo: boolean): Promise<void> {
    if (!this.store.has(id)) return
    const problems: string[] = []
    const folder = this.store.folder(id)
    const parts = [join(folder, PARTS.mic), join(folder, PARTS.system)]
    if (parts.some((f) => existsSync(f))) {
      this.set(id, { statusText: 'Saving the sound' })
      const duration = await mixToStereo(parts[0], parts[1], join(folder, AUDIO))
      this.set(id, { audioFile: AUDIO, duration })
      parts.forEach(removeQuietly)
    }

    let written = false
    try {
      await this.transcribe(id, redo)
      written = true
    } catch (error) {
      console.error('Transcript failed:', error)
      problems.push(`The transcript could not be finished: ${reason(error)}`)
    }
    if (!this.store.has(id)) return

    const { autoSummary } = this.ctx.settings.get().meetings
    if (autoSummary && this.store.get(id).transcript.segments.length) {
      this.set(id, { statusText: 'Writing the summary' })
      try {
        await this.summarize(id, undefined, redo)
      } catch (error) {
        console.error('Summary failed:', error)
        problems.push(`The summary could not be written: ${reason(error)}`)
      }
      if (!this.store.has(id)) return
    }

    const m = this.store.get(id)
    if (written && !this.ctx.settings.get().meetings.keepAudio && m.audioFile && !m.videoFile) {
      removeQuietly(join(folder, m.audioFile))
      this.set(id, { audioFile: undefined })
    }
    const nothing = !written && !m.transcript.segments.length
    this.set(id, { status: nothing ? 'error' : 'ready', statusText: undefined, error: problems.join(' ') || undefined })
  }

  private async transcribe(id: string, redo: boolean): Promise<void> {
    const { speech } = this.ctx.services
    const m = this.store.get(id)
    if (!m.audioFile) throw new Error('There is no sound to work from.')
    if (!speech?.ready()) throw new Error('No speech model is installed. Download one in Settings, then transcribe again.')
    const file = join(this.store.folder(id), m.audioFile)
    const { channels, frames } = wavInfo(file)
    const { language, dictionary, meetings } = this.ctx.settings.get()
    const options = { language, dictionary }
    const lanes = channels === 2 ? [{ channel: 0, mine: true }, { channel: 1, mine: false }] : [{ channel: 0, mine: false }]
    const steps = lanes.length * Math.max(1, Math.ceil(frames / PART))
    let step = 0
    let shown = 0
    const progress = (part: number): void => {
      const percent = Math.min(99, Math.floor(((step + Math.max(0, Math.min(1, part))) / steps) * 100))
      if (Date.now() - shown < 1000 || !this.store.has(id)) return
      shown = Date.now()
      this.set(id, { statusText: `Writing the transcript, ${percent}%` })
    }
    this.set(id, { statusText: 'Writing the transcript' })

    let mic: Segment[] = []
    let others: Segment[] = []
    let found: string | undefined
    const voices: string[] = []
    for (const { channel, mine } of lanes) {
      for (let at = 0; at < Math.max(1, frames); at += PART, step++) {
        const { pcm, peak } = await readChannel(file, channel, at, PART)
        if (peak < 0.003) continue // silence only
        const result = await speech.transcribe(pcm, { ...options, diarize: !mine, onProgress: progress })
        found = found ?? result.language
        const list = result.segments.map((s) => shift(s, at / RATE))
        if (mine) mic.push(...list.map((s) => ({ ...s, speaker: 'me' })))
        else {
          const named = nameVoices(list, voices.length + 1)
          others.push(...named.segments)
          voices.push(...named.keys)
        }
      }
    }
    if (!this.store.has(id)) return
    // The call page knows the names, but only for what the computer played.
    const names = channels === 2 ? nameByPage(others, readSpeaking(this.store.folder(id))) : {}
    others = others.map((s) => ({ ...s, speaker: oneKey(names, s.speaker) }))
    mic = mic.map((s, i) => ({ ...s, id: `m${i + 1}` }))
    others = others.map((s, i) => ({ ...s, id: `o${i + 1}` }))
    const segments = mergeStreams(mic, others)
    const now = this.store.get(id)
    // A final pass that hears nothing does not throw away what was heard live.
    if (!segments.length && now.transcript.segments.length) return
    const speakers: Record<string, string> = {}
    if (channels === 2) speakers.me = now.speakers.me || meetings.myName || 'Me'
    for (const key of voices.filter((k) => oneKey(names, k) === k)) speakers[key] = (redo && now.speakers[key]) || names[key] || `Speaker ${key.slice(1)}`
    this.set(id, { transcript: { language: found, segments }, speakers })
  }

  async summarize(id: string, templateId?: string, renew = false): Promise<Meeting> {
    const { text } = this.ctx.services
    if (!text) throw new Error('Summaries are not available.')
    const all = this.templates()
    const wanted = templateId ?? this.ctx.settings.get().meetings.templateId
    const template = all.find((t) => t.id === wanted) ?? (templateId ? undefined : all[0])
    if (!template) throw new Error('This template is no longer there. Pick another one.')
    const before = this.store.get(id)
    if (!before.transcript.segments.length) throw new Error('There is no transcript to summarize yet.')
    const result = await text.summarize(before, template, before.translateTo ? { language: before.translateTo } : {})
    if (!this.store.has(id)) throw new Error('This meeting is no longer there.')
    // The person may have changed things while the summary was being written.
    const now = this.store.get(id)
    return this.set(id, {
      summary: result.summary,
      actions: mergeActions(now.actions, result.actions, renew),
      ...(result.title?.trim() && isDefaultTitle(now.title) ? { title: result.title.trim().slice(0, 120) } : {})
    })
  }

  templates(): ReturnType<Context['services']['text']['templates']> {
    const own = this.ctx.settings.get().meetings.templates
    const given = this.ctx.services.text?.templates() ?? []
    return [...given.filter((g) => !own.some((o) => o.id === g.id)), ...own]
  }
}

/** One person whose voice was taken for two keeps the first key. */
const oneKey = (names: Record<string, string>, key = ''): string => Object.keys(names).find((k) => names[key] && names[k] === names[key]) ?? key

/** Existing actions may have been edited or ticked: they stay, unless a new transcript was asked for and none is done. */
export function mergeActions(old: ActionItem[], found: ActionItem[], renew: boolean): ActionItem[] {
  return old.length && !(renew && !old.some((a) => a.done)) ? old : found
}
