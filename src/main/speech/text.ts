import type { Word } from '@shared/types'

/** What one stretch of audio became, before it is cut into segments. Times in seconds. */
export interface Piece {
  text: string
  start: number
  end: number
  words?: Word[]
}

const mark = /^[\p{P}\p{Sk}]+$/u

/** Joins the model's word parts. A part that begins with a space begins a word. */
export function tokensToWords(tokens: string[], times: number[], durations: number[], offset = 0): Word[] {
  const words: Word[] = []
  let spaced = false
  tokens.forEach((token, i) => {
    const text = token.replaceAll('▁', ' ')
    const bare = text.trim()
    // Before a number the space is a part of its own.
    if (!bare) return void (spaced = true)
    const begins = spaced || text.startsWith(' ')
    spaced = false
    const start = offset + (times[i] ?? 0)
    const end = start + (durations[i] ?? 0.08)
    const last = words.at(-1)
    const isMark = mark.test(bare)
    // "pay" "$" "12" comes without a space
    const price = /^[$€£₹]/.test(bare) && !!last && /\p{L}$/u.test(last.text)
    if (!last || ((begins || price) && !(isMark && !/^[("“¿¡[{#@&-]/.test(bare)))) words.push({ text: bare, start, end })
    else {
      last.text += bare
      if (!isMark) last.end = end
    }
  })
  words.forEach((w, i) => {
    const next = words[i + 1]
    if (next && w.end > next.start) w.end = Math.max(w.start, next.start)
  })
  return words
}

const short = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'vs', 'etc', 'e.g', 'i.e', 'no', 'approx', 'inc', 'ltd', 'dept', 'fig', 'bzw', 'ca', 'nr', 'z.b', 'sr', 'jr'])
const endsSentence = (word: string, next?: string): boolean => {
  const bare = word.replace(/["'”’)\]]+$/, '')
  if (/[?!。？！।…]$/.test(bare)) return true
  if (!bare.endsWith('.')) return false
  const stem = bare.slice(0, -1).toLowerCase()
  if (/^\p{L}$/u.test(stem) && stem !== 'i') return false
  // "no." is mostly the answer; it is "number" only before a digit.
  if (stem === 'no') return !next || !/^\d/.test(next)
  return !short.has(stem)
}

const LONGEST = 20
const asPiece = (words: Word[]): Piece => ({ text: words.map((w) => w.text).join(' '), start: words[0].start, end: words.at(-1)!.end, words })

/** Sentences, also cut at long pauses. Sentences longer than 20 s are cut at the best place inside. */
export function wordsToSentences(words: Word[], pause = 1.2): Piece[] {
  const out: Piece[] = []
  let current: Word[] = []
  const close = (part: Word[]): void => {
    if (!part.length) return
    if (part.at(-1)!.end - part[0].start <= LONGEST || part.length < 8) return void out.push(asPiece(part))
    let best = part.length >> 1
    let bestScore = -Infinity
    for (let i = 3; i < part.length - 3; i++) {
      const gap = part[i].start - part[i - 1].end
      const score = Math.min(gap, 1) + (/[,;:–—]$/.test(part[i - 1].text) ? 0.5 : 0) - Math.abs(i / part.length - 0.5) * 0.6
      if (score > bestScore) [best, bestScore] = [i, score]
    }
    close(part.slice(0, best))
    close(part.slice(best))
  }
  words.forEach((word, i) => {
    current.push(word)
    const next = words[i + 1]
    if (!next || endsSentence(word.text, next.text) || next.start - word.end > pause) {
      close(current)
      current = []
    }
  })
  return out
}

/** For models without word times: sentences, with the time shared out by length. */
export function textToSentences(piece: Piece): Piece[] {
  const parts: string[] = []
  let current = ''
  // Languages written without spaces end a sentence with their own marks.
  const bits = piece.text.trim().split(/(?<=[。？！])|\s+/u).filter(Boolean)
  const spaced = /\s/.test(piece.text.trim())
  bits.forEach((bit, i) => {
    current += (current && spaced ? ' ' : '') + bit
    if (endsSentence(bit, bits[i + 1])) {
      parts.push(current)
      current = ''
    }
  })
  if (current) parts.push(current)
  const all = parts.reduce((n, p) => n + p.length, 0)
  let at = piece.start
  return parts.map((text) => {
    const start = at
    at += ((piece.end - piece.start) * text.length) / all
    return { text, start, end: at }
  })
}

/** Puts very short sentences ("Yes.") with their neighbour when the same person goes straight on. */
export function joinShort<T extends Piece & { speaker?: string }>(pieces: T[]): T[] {
  const out: T[] = []
  for (const piece of pieces) {
    const last = out.at(-1)
    if (
      last && last.speaker === piece.speaker && piece.start - last.end < 0.6 &&
      (last.end - last.start < 1.2 || piece.end - piece.start < 0.8) && piece.end - last.start < 12
    ) {
      out[out.length - 1] = {
        ...last,
        text: `${last.text} ${piece.text}`,
        end: piece.end,
        ...(last.words && piece.words ? { words: [...last.words, ...piece.words] } : {})
      }
    } else out.push(piece)
  }
  return out
}

/** Whisper writes these over noise or silence. */
export const isNoise = (text: string): boolean => !/[\p{L}\p{N}]/u.test(text.replace(/[[(（][^\])）]*[\])）]/gu, ''))
