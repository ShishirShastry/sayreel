import { randomUUID } from 'node:crypto'
import type { Segment } from '@shared/types'
import { Cutter, RATE, type CutOptions, type Stretch } from './cutter'
import { assignSpeakers, HOP, WINDOW, type Print, type Voice } from './diarize'
import type { FromWorker, JobOptions } from './protocol'
import type { Queue } from './queue'
import { joinShort, type Piece } from './text'

/** What a session needs from the engine; tests bring their own. */
export interface Tools {
  recognize(samples: Float32Array, offset: number, language: string, dictionary: string[]): Promise<{ pieces: Piece[]; language?: string }>
  print(samples: Float32Array): Print
  detect: (frame: Float32Array) => boolean
}

const fileCuts: CutOptions = { hang: 1, enough: 16, longest: 28 }
const liveCuts: CutOptions = { hang: 0, enough: 10, longest: 18 }

const RANK = { final: 0, file: 1, partial: 2 }

/** One recording or one live microphone. Shares the engine with others through the queue. */
export class Session {
  private readonly cutter: Cutter
  private readonly voices: Voice[] = []
  private readonly pending = new Set<Promise<void>>()
  private readonly languages = new Map<string, number>()
  private readonly language: string
  private received = 0
  private cancelled = false
  private failed: unknown
  private partialAt = 0
  private partialBusy = false
  private partialWait = 1000
  /** Rises with every finished stretch, so that a late partial of an old one is dropped */
  private turn = 0

  constructor(
    private readonly tools: Tools, private readonly queue: Queue, private readonly options: JobOptions,
    private readonly job: number, private readonly send: (m: FromWorker) => void, private readonly now = Date.now
  ) {
    this.language = options.language && options.language !== 'auto' ? options.language.slice(0, 2).toLowerCase() : ''
    this.cutter = new Cutter(tools.detect, options.live ? liveCuts : fileCuts, (s) => this.finishStretch(s))
  }

  async audio(pcm: Float32Array): Promise<void> {
    this.received += pcm.length
    this.cutter.push(pcm)
    if (this.options.live) {
      if (this.options.partials) this.partial()
      return
    }
    // Answering only now keeps the sender from filling the memory with a long recording.
    await Promise.all(this.pending)
    if (this.failed) throw this.failed
    this.send({ type: 'ack', job: this.job, progress: this.options.total ? Math.min(1, this.received / this.options.total) : 0 })
  }

  async end(): Promise<void> {
    this.cutter.flush()
    await Promise.all(this.pending)
    if (this.cancelled) return
    if (this.failed) throw this.failed
    const pieces: (Piece & { speaker?: string })[] = this.options.diarize ? assignSpeakers(this.voices, this.options.speakers) : this.voices
    const language = this.language || [...this.languages].sort((a, b) => b[1] - a[1])[0]?.[0]
    this.send({ type: 'done', job: this.job, segments: this.options.live ? [] : joinShort(pieces).map(toSegment), language })
  }

  cancel(): void {
    this.cancelled = true
  }

  private finishStretch({ start, samples }: Stretch): void {
    this.turn++
    const task = this.queue
      .add(this.options.live ? RANK.final : RANK.file, async () => {
        if (this.cancelled || this.failed) return
        const { pieces, language } = await this.tools.recognize(samples, start / RATE, this.language, this.options.dictionary)
        if (this.cancelled) return
        if (language) this.languages.set(language, (this.languages.get(language) ?? 0) + samples.length)
        if (this.options.live) this.send({ type: 'segments', job: this.job, segments: joinShort(pieces).map(toSegment), until: start + samples.length })
        else this.voices.push(...pieces.map((p) => (this.options.diarize && this.options.speakers !== 1 ? this.listen(p, start, samples) : p)))
      })
      .catch((error: unknown) => {
        this.failed ??= error
        // A live session hears about it at once; a file hears with the next piece.
        if (this.options.live && !this.cancelled) this.send({ type: 'error', job: this.job, message: String((error as Error)?.message ?? error) })
      })
      .finally(() => this.pending.delete(task))
    this.pending.add(task)
  }

  /** Takes the voice prints while the audio is still here. */
  private listen(piece: Piece, start: number, samples: Float32Array): Voice {
    const cut = (from: number, to: number): Float32Array =>
      samples.slice(Math.max(0, Math.round(from * RATE) - start), Math.max(0, Math.round(to * RATE) - start))
    const seconds = piece.end - piece.start
    if (seconds < 0.3) return piece
    const voice: Voice = { ...piece, print: this.tools.print(cut(piece.start, piece.end)) }
    if (piece.words && seconds > WINDOW + 3 * HOP) {
      voice.windows = []
      for (let at = piece.start; at + WINDOW <= piece.end; at += HOP) voice.windows.push({ at, print: this.tools.print(cut(at, at + WINDOW)) })
    }
    return voice
  }

  /** What is being said right now, about once a second. Slower on a slow computer; never in the way of finished speech. */
  private partial(): void {
    if (this.partialBusy || !this.cutter.speaking || this.cutter.seconds < 0.6 || this.now() - this.partialAt < this.partialWait || this.queue.waiting) return
    const stretch = this.cutter.current()!
    const turn = this.turn
    this.partialBusy = true
    this.partialAt = this.now()
    void this.queue
      .add(RANK.partial, async () => {
        if (this.cancelled || turn !== this.turn) return
        const began = this.now()
        const { pieces } = await this.tools.recognize(stretch.samples, stretch.start / RATE, this.language, this.options.dictionary)
        const took = this.now() - began
        this.partialWait = took > 3000 ? 30_000 : Math.max(1000, took * 3)
        if (!this.cancelled && turn === this.turn) this.send({ type: 'partial', job: this.job, text: pieces.map((p) => p.text).join(' ') })
      })
      .catch(() => {})
      .finally(() => (this.partialBusy = false))
  }
}

const round = (n: number): number => Math.round(n * 1000) / 1000
const toSegment = (p: Piece & { speaker?: string }): Segment => ({
  id: randomUUID(),
  start: round(p.start),
  end: round(p.end),
  text: p.text,
  ...(p.speaker ? { speaker: p.speaker } : {}),
  ...(p.words ? { words: p.words.map((w) => ({ text: w.text, start: round(w.start), end: round(w.end) })) } : {})
})
