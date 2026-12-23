import type { Word } from '@shared/types'
import { FRAME, RATE, type Stretch } from './cutter'
import type { Piece } from './text'

export const UNCLEAR = '[unclear]'

/** Sentences that Whisper and its relatives write over silence, music and noise. They learned them from video subtitles. */
const madeUp = [
  /^(thank you|thanks)( very much| so much)?( for (watching|listening|viewing))[.! ]*$/i, /^(please )?(like and )?subscribe\b.*$/i, /^(don't forget to )(like|subscribe)\b.*$/i,
  /\b(subtitles?|captions?|transcri(bed|ption)|translated) (by|provided by)\b/i, /\bamara\.org\b/i, /^(see|i'll see) you (in the )?next (time|video)[.! ]*$/i,
  /^untertitel\b.*(zdf|ard|wdr|swr|community)/i, /^sous-titr\w+ .*(amara|société|st'? ?501)/i, /^(देखने के लिए धन्यवाद|सब्सक्राइब\b.*)[।. ]*$/, /^ご視聴ありがとうございました[。 ]*$/, /^(请不吝点赞|字幕由).*/
]
/** These are often really said, so they only go when nobody was speaking. */
const maybeMadeUp = /^(thank you|thanks|you|bye|bye[- ]bye|okay|ok|oh|so|hmm|yeah|धन्यवाद|शुक्रिया)[.!।… ]*$/i

export const isMadeUp = (text: string, spoken: number): boolean => {
  const t = text.trim()
  return madeUp.some((r) => r.test(t)) || (spoken < 0.25 && maybeMadeUp.test(t))
}

const bare = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '')

/** Models can get stuck: the same words again and again. Keeps one. People say things two or three times, so that stays. */
export function withoutLoops<T extends { text: string }>(words: T[]): T[] {
  const keys = words.map((w) => bare(w.text))
  const out: T[] = []
  for (let i = 0; i < words.length;) {
    let skip = 0
    for (let size = 1; size <= 12 && !skip; size++) {
      let times = 1
      while (i + size * (times + 1) <= words.length && keys.slice(i, i + size).every((k, j) => k && k === keys[i + size * times + j])) times++
      // A row of the same digits can be a phone number.
      if (times >= (size === 1 ? 6 : 4) && !/^\p{N}+$/u.test(keys.slice(i, i + size).join(''))) {
        out.push(...words.slice(i, i + size))
        skip = size * times
      }
    }
    if (!skip) out.push(words[i])
    i += skip || 1
  }
  return out
}

export interface Span {
  start: number
  end: number
}

/** Where the stretch has speech, in seconds. `pause`: how late the detector says that it is over. Too quiet or too short does not count. */
export function spokenSpans(s: Stretch, pause: number): Span[] {
  const loud = s.speech.map((_, i) => {
    let sum = 0
    for (let j = i * FRAME; j < (i + 1) * FRAME && j < s.samples.length; j++) sum += s.samples[j] * s.samples[j]
    return Math.sqrt(sum / FRAME)
  })
  const sorted = [...loud].sort((a, b) => a - b)
  const floor = sorted[Math.floor(sorted.length * 0.1)] ?? 0
  const top = sorted[Math.floor(sorted.length * 0.95)] ?? 0
  const least = Math.max(0.0004, floor + (top - floor) * 0.12)
  const out: Span[] = []
  const late = Math.floor((pause * RATE) / FRAME)
  let begin = -1
  for (let i = 0; i <= s.speech.length; i++) {
    const on = !!s.speech[i]
    if (on && begin < 0) begin = i
    if (on || begin < 0) continue
    let from = begin
    let to = i === s.speech.length ? i : Math.max(begin, i - late)
    begin = -1
    while (from < to && loud[from] < least) from++
    while (to > from && loud[to - 1] < least) to--
    if (to > from) out.push({ start: (s.start + from * FRAME) / RATE, end: (s.start + to * FRAME) / RATE })
  }
  return out
}

/** Speech without words. `slack`: a model's word times are not exact. */
export function gaps(spans: Span[], words: Span[], least: number, slack = 0.35): Span[] {
  const out: Span[] = []
  const sorted = [...words].sort((a, b) => a.start - b.start)
  for (const span of spans) {
    let at = span.start
    for (const w of [...sorted, { start: Infinity, end: Infinity }]) {
      if (w.end + slack < at) continue
      const until = Math.min(span.end, w.start - slack)
      if (until - at >= least) out.push({ start: at, end: until })
      at = Math.max(at, w.end + slack)
      if (at >= span.end) break
    }
  }
  return out
}

export const seconds = (spans: Span[]): number => spans.reduce((n, s) => n + s.end - s.start, 0)

/** Letters per second of speech below which a text without word times is too short for what was said. Normal speech has 12 to 16. */
export const tooShort = (text: string, spoken: number): boolean => spoken > 1.2 && [...text.replace(/[\s\p{P}]/gu, '')].length / spoken < 4

export const unclear = (gap: Span): Piece => ({ text: UNCLEAR, start: gap.start, end: gap.end })
export const inside = (w: Word, from: number, to: number): boolean => {
  const middle = (w.start + w.end) / 2
  return middle >= from && middle < to
}
