import { randomUUID } from 'node:crypto'
import type { Segment, Word } from '@shared/types'
import { gaps, inside, isMadeUp, seconds, spokenSpans, tooShort, unclear, withoutLoops, type Span } from './check'
import { Cutter, join, RATE, type CutOptions, type Stretch } from './cutter'
import { assignSpeakers, HOP, WINDOW, type Print, type Voice } from './diarize'
import type { FromWorker, JobOptions } from './protocol'
import type { Queue } from './queue'
import { joinShort, wordsToSentences, type Piece } from './text'

/** What a session needs from the engine; tests bring their own. */
export interface Tools {
  recognize(samples: Float32Array, offset: number, language: string, dictionary: string[]): Promise<{ pieces: Piece[]; language?: string }>
  print(samples: Float32Array): Print
  detect: (frame: Float32Array) => boolean
}

/** Seconds of silence after which the detector says that speech is over */
export const PAUSE = { live: 0.55, file: 0.35 }
/** Long stretches: the model hears more of the context. */
const fileCuts: CutOptions = { pause: PAUSE.file, hang: 1, enough: 16, longest: 27 }
/** The model says which language each stretch is in, so a change of language should begin a new one. */
const mixedCuts: CutOptions = { ...fileCuts, hang: 0.6, enough: 8 }
const liveCuts: CutOptions = { pause: PAUSE.live, hang: 0, enough: 10, longest: 18 }

const RANK = { final: 0, file: 1, partial: 2 }

/** One recording or one live microphone. Shares the engine with others through the queue. */
export class Session {
  private readonly cutter: Cutter
  private readonly voices: Voice[] = []
  private readonly pending = new Set<Promise<void>>()
  private readonly languages = new Map<string, number>()
  private readonly language: string
  private readonly pause: number
  /** The sound before the stretch that is being worked on */
  private past: { end: number; samples: Float32Array } = { end: 0, samples: new Float32Array(0) }
  /** The end of the last word: what comes again from before it was heard twice */
  private heardTo = 0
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
    this.pause = options.live ? PAUSE.live : PAUSE.file
    this.cutter = new Cutter(tools.detect, options.live ? liveCuts : options.byLanguage && !this.language ? mixedCuts : fileCuts, (s) => this.finishStretch(s))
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

  private finishStretch(stretch: Stretch): void {
    const { start, samples } = stretch
    this.turn++
    const task = this.queue
      .add(this.options.live ? RANK.final : RANK.file, async () => {
        if (this.cancelled || this.failed) return
        const { pieces, language } = await this.read(stretch)
        if (this.cancelled) return
        this.past = { end: start + samples.length, samples: samples.slice(-4 * RATE) }
        if (language) this.languages.set(language, (this.languages.get(language) ?? 0) + samples.length)
        if (this.options.live) this.send({ type: 'segments', job: this.job, segments: joinShort(pieces).map(toSegment), until: stretch.to })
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

  /** Recognizes a stretch, then looks for speech that has no words and listens to it again. */
  private async read(s: Stretch): Promise<{ pieces: Piece[]; language?: string }> {
    const listen = (from: number, to: number, louder = false): Promise<{ pieces: Piece[]; language?: string }> => {
      const { start, samples } = this.around(s, from, to)
      return this.tools.recognize(louder ? loud(samples) : samples, start / RATE, this.language, this.options.dictionary)
    }
    const [from, to] = [s.from / RATE, s.to / RATE]
    const spans = spokenSpans(s, this.pause).map((x) => ({ start: Math.max(x.start, from), end: Math.min(x.end, to) })).filter((x) => x.end > x.start)
    const spoken = seconds(spans)
    const first = await this.tools.recognize(s.samples, s.start / RATE, this.language, this.options.dictionary)
    const { language } = first
    const own = (pieces: Piece[]): Word[] => withoutLoops(pieces.flatMap((p) => p.words ?? []).filter((w) => inside(w, from, to) && (w.start + w.end) / 2 >= this.heardTo))

    if (first.pieces.length && first.pieces.every((p) => p.words)) {
      const words = own(first.pieces)
      const missing: Piece[] = []
      for (const gap of gaps(spans, words, 0.6).flatMap(inParts).slice(0, 8)) {
        let found: Word[] = []
        for (const [room, louder] of [[3, false], [0.7, true]] as const) {
          const again = await listen(gap.start - room, gap.end + room, louder)
          found = own(again.pieces).filter((w) => inside(w, gap.start - 0.2, gap.end + 0.2) && !words.some((o) => o.start < w.end && w.start < o.end))
          if (found.length) break
        }
        if (found.length) words.push(...found)
        else if (!this.options.live && gap.end - gap.start >= 0.8) missing.push(unclear(gap))
      }
      words.sort((a, b) => a.start - b.start)
      this.heardTo = Math.max(this.heardTo, words.at(-1)?.end ?? 0)
      const text = words.map((w) => w.text).join(' ')
      if (isMadeUp(text, spoken)) return { pieces: missing, language }
      return { pieces: [...wordsToSentences(words), ...missing].sort((a, b) => a.start - b.start), language }
    }

    // Models without word times: too little text for the time spoken means that something was left out.
    const clean = (pieces: Piece[]): Piece[] =>
      pieces.filter((p) => !isMadeUp(p.text, spoken)).map((p) => (p.words ? p : { ...p, text: withoutLoops(p.text.split(/\s+/).map((text) => ({ text }))).map((w) => w.text).join(' ') }))
    const letters = (pieces: Piece[]): number => pieces.reduce((n, p) => n + p.text.length, 0)
    let pieces = clean(first.pieces)
    if (spoken >= 0.5 && (!pieces.length || tooShort(pieces.map((p) => p.text).join(' '), spoken))) {
      const cut = middlePause(spans)
      const again = clean(
        cut ? [...(await listen(from, cut)).pieces, ...(await listen(cut, to)).pieces] : (await listen(from - 2, to + 0.5, true)).pieces
      ).filter((p) => cut || p.end > from)
      if (letters(again) > letters(pieces) * 1.3) pieces = again
      if (!pieces.length && spoken >= 0.8 && !this.options.live) pieces = [unclear({ start: spans[0].start, end: spans.at(-1)!.end })]
    }
    return { pieces, language }
  }

  /** The sound between two times, also from before the stretch where it is still known */
  private around(s: Stretch, from: number, to: number): { start: number; samples: Float32Array } {
    const a = Math.max(0, Math.round(from * RATE))
    const b = Math.min(s.start + s.samples.length, Math.round(to * RATE))
    const old = this.past
    const begin = old.end - old.samples.length
    if (a >= s.start || old.end < s.start) return { start: Math.max(a, s.start), samples: s.samples.slice(Math.max(0, a - s.start), b - s.start) }
    const start = Math.max(a, begin)
    return { start, samples: join([old.samples.slice(start - begin, s.start - begin), s.samples.slice(0, b - s.start)]) }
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

/** A long gap is heard again in parts: a model that wrote nothing the first time would do so again. */
function inParts(gap: Span): Span[] {
  const count = Math.ceil((gap.end - gap.start) / 8)
  const each = (gap.end - gap.start) / count
  return Array.from({ length: count }, (_, i) => ({ start: gap.start + i * each, end: gap.start + (i + 1) * each }))
}

/** The longest pause that is not near an end */
function middlePause(spans: Span[]): number | undefined {
  let best: number | undefined
  let longest = 0.15
  for (let i = 1; i < spans.length; i++) {
    const pause = spans[i].start - spans[i - 1].end
    if (pause > longest) [best, longest] = [spans[i - 1].end + pause / 2, pause]
  }
  return best
}

function loud(samples: Float32Array): Float32Array {
  let peak = 0
  for (const x of samples) peak = Math.max(peak, Math.abs(x))
  return peak > 0 && peak < 0.5 ? samples.map((x) => (x * 0.6) / peak) : samples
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
