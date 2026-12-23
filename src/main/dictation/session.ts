import type { DictationEntry, DictationState, Settings } from '@shared/types'
import type { Context, LiveSession } from '../context'
import type { Availability } from '../lib/input'
import { applySnippets, styleFor } from './text'

export interface Parts {
  settings: () => Settings
  speech: () => Context['services']['speech']
  text: () => Context['services']['text']
  /** Asks for the microphone if needed. Returns what is wrong, or nothing. */
  micProblem: () => Promise<string | undefined>
  /** Every opening is answered by exactly one audioDone */
  mic: (open: boolean) => void
  state: (state: DictationState) => void
  frontApp: () => Promise<string | undefined>
  insert: (text: string, app?: string) => Promise<Availability>
  save: (entry: DictationEntry) => void
  /** While true, Escape cancels */
  active: (on: boolean) => void
  now?: () => number
  /** Milliseconds; shorter in tests */
  waits?: { audioDone?: number; polish?: number; translate?: number; done?: number; problem?: number; longest?: number }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const late = Symbol('late')
function within<T>(work: Promise<T>, ms: number): Promise<T | typeof late> {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([work, new Promise<typeof late>((r) => { timer = setTimeout(() => r(late), ms) })]).finally(() => clearTimeout(timer))
}

/** One dictation at a time: listen, transcribe, polish, insert. */
export class Dictation {
  state: DictationState = { phase: 'idle' }
  micOpen = false
  private run = 0
  private live?: LiveSession
  private startedAt = 0
  private opened = 0
  private closed = 0
  private mine = 0
  private said: string[] = []
  private audioEnd?: (error?: string) => void
  private micError?: string
  private untranslated?: string
  private timer?: ReturnType<typeof setTimeout>
  private limit?: ReturnType<typeof setTimeout>
  private readonly waits
  private readonly now: () => number

  constructor(private readonly parts: Parts) {
    this.waits = { audioDone: 4000, polish: 20_000, translate: 60_000, done: 1400, problem: 5000, longest: 20 * 60_000, ...parts.waits }
    this.now = parts.now ?? Date.now
  }

  private show(state: DictationState): void {
    this.state = state
    this.parts.state(state)
  }

  private setMic(open: boolean): void {
    if (open === this.micOpen) return
    this.micOpen = open
    if (open) this.mine = ++this.opened
    this.parts.mic(open)
  }

  /** Shows the outcome for a moment, then hides. */
  private end(state: DictationState): void {
    clearTimeout(this.limit)
    this.setMic(false)
    this.live = undefined
    this.audioEnd = undefined
    this.parts.active(false)
    this.show(state)
    clearTimeout(this.timer)
    if (state.phase !== 'idle') {
      this.timer = setTimeout(() => this.show({ phase: 'idle' }), state.phase === 'error' || state.message ? this.waits.problem : this.waits.done)
    }
  }

  get busy(): boolean {
    return this.state.phase === 'listening' || this.state.phase === 'working'
  }

  async start(): Promise<void> {
    if (this.busy) return
    const run = ++this.run
    clearTimeout(this.timer)
    const speech = this.parts.speech()
    if (!speech?.ready()) return this.end({ phase: 'error', message: 'Dictation needs a speech model. Download one on the Dictation page.' })
    this.said = []
    this.micError = undefined
    this.startedAt = this.now()
    this.show({ phase: 'listening' })
    this.parts.active(true)
    const problem = await this.parts.micProblem()
    if (run !== this.run) return
    if (problem) return this.end({ phase: 'error', message: problem })
    try {
      const { language, dictionary } = this.parts.settings()
      this.live = speech.live({
        language: language === 'auto' ? undefined : language,
        dictionary,
        onSegment: (s) => { if (run === this.run) { this.said.push(s.text.trim()); this.partial('') } },
        onPartial: (text) => { if (run === this.run) this.partial(text) }
      })
    } catch (error) {
      return this.end({ phase: 'error', message: `Speech could not be started. ${message(error)}` })
    }
    this.startedAt = this.now()
    this.setMic(true)
    this.limit = setTimeout(() => void this.stop(), this.waits.longest)
  }

  private partial(text: string): void {
    if (this.state.phase === 'listening') this.show({ phase: 'listening', text: [...this.said, text.trim()].filter(Boolean).join(' ') })
  }

  /** Audio of an opening that was cancelled may still arrive; it belongs to nobody. */
  audio(pcm: Float32Array): void {
    if (this.live && this.closed + 1 === this.mine) this.live.push(pcm)
  }

  audioDone(error?: string): void {
    if (this.closed >= this.opened) return
    this.closed++
    if (this.closed !== this.mine || !this.live) return
    this.micError = error
    this.audioEnd?.(error)
    // The microphone went away while listening: keep what was said so far.
    if (this.state.phase === 'listening') {
      this.micOpen = false
      void this.stop()
    }
  }

  async stop(): Promise<void> {
    if (this.state.phase !== 'listening') return
    // Stopped before the microphone was opened: nothing to transcribe
    if (!this.live) return this.cancel()
    const run = this.run
    const live = this.live
    clearTimeout(this.limit)
    const duration = (this.now() - this.startedAt) / 1000
    this.show({ phase: 'working', text: this.state.text })
    const front = this.parts.frontApp().catch(() => undefined)
    if (this.closed < this.mine) {
      const done = new Promise<void>((resolve) => { this.audioEnd = () => resolve() })
      this.setMic(false)
      if ((await within(done, this.waits.audioDone)) === late) this.closed = this.mine
      if (run !== this.run) return
    }
    try {
      const segments = await live.finish()
      if (run !== this.run) return
      this.live = undefined
      const raw = segments.map((s) => s.text.trim()).filter(Boolean).join(' ')
      if (!raw) return this.end(this.micError ? { phase: 'error', message: this.micError } : { phase: 'done', message: 'No words were heard.' })
      const app = await front
      this.untranslated = undefined
      const text = await this.polish(raw, app)
      if (run !== this.run) return
      // From here on the text is on its way and Escape belongs to the other app again.
      this.parts.active(false)
      const result = await this.parts.insert(text, app)
      this.parts.save({ id: crypto.randomUUID(), createdAt: new Date(this.now()).toISOString(), raw, text, app, duration, inserted: result.ok })
      if (run !== this.run) return
      this.end({ phase: 'done', text, message: result.ok ? this.untranslated ?? this.micError : `Copied. Paste it yourself. ${result.reason ?? ''}`.trim() })
    } catch (error) {
      if (run !== this.run) return
      console.error('Dictation failed:', error)
      this.end({ phase: 'error', message: `The words could not be turned into text. ${message(error)}` })
    }
  }

  private async polish(raw: string, app?: string): Promise<string> {
    const { dictation: d, dictionary } = this.parts.settings()
    const style = styleFor(app, d.appStyles, d.style)
    const service = this.parts.text()
    let text = raw
    for (const useModel of d.useModel ? [true, false] : [false]) {
      try {
        const polished = await within(service.polish(raw, { style, app, dictionary, useModel }), this.waits.polish)
        if (polished !== late && polished.trim()) { text = polished; break }
      } catch (error) {
        console.error('Polishing failed:', error)
      }
    }
    const written = applySnippets(text, d.snippets)
    if (!d.translateTo) return written
    const stop = new AbortController()
    try {
      const translated = await within(service.translateText(written, d.translateTo, { dictionary, signal: stop.signal }), this.waits.translate)
      if (translated !== late && translated.trim()) return translated
      stop.abort(new Error('The translation took too long.'))
    } catch (error) {
      console.error('Translating failed:', error)
    }
    this.untranslated = 'It could not be translated, so these are your own words.'
    return written
  }

  cancel(): void {
    if (!this.busy) return
    this.run++
    try { this.live?.cancel() } catch (error) { console.error('Speech could not be cancelled:', error) }
    this.end({ phase: 'idle' })
  }

  /** A fresh overlay only learns the latest wish, so earlier openings count as answered. */
  overlayStarted(): void {
    this.closed = this.micOpen ? this.opened - 1 : this.opened
    if (!this.micOpen) this.audioEnd?.()
  }

  /** The overlay died: nothing more will come from it. */
  overlayGone(): void {
    if (this.closed < this.opened) {
      this.closed = this.opened - 1
      this.audioDone('The microphone window closed unexpectedly.')
      this.closed = this.opened
    }
    this.micOpen = false
  }
}
