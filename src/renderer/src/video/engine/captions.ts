import type { Transcript, Word } from '@shared/types'

export interface CaptionWord {
  text: string
  start: number
  end: number
  x: number
  width: number
}
export interface CaptionLine {
  words: CaptionWord[]
  width: number
  rtl: boolean
}
export interface CaptionPage {
  start: number
  end: number
  lines: CaptionLine[]
}
type Measure = (text: string) => number
type Token = { text: string; start: number; end: number; gap: boolean }

// Scripts written without spaces: Chinese, Japanese, Thai, Lao, Khmer, Burmese
const unspaced = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\u0e00-\u0eff\u1780-\u17ff\u1000-\u109f]/
const closing = /^[\s.,!?;:%)\]}»”’…、。！？，：；」』）]+$/
const rightToLeft = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/
const sentenceEnd = /[.!?…。！？]["'”’»)]?$/

function split(text: string): string[] {
  const out: string[] = []
  for (const part of text.trim().split(/\s+/)) {
    if (unspaced.test(part) && typeof Intl.Segmenter === 'function') {
      for (const s of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(part)) out.push(s.segment)
    } else if (part) out.push(part)
  }
  return out
}

const squash = (s: string): string => s.replace(/\s+/g, '')

function tokens(segment: { start: number; end: number; text: string; words?: Word[] }): Token[] {
  let words = (segment.words ?? []).map((w) => ({ ...w, text: w.text.trim() })).filter((w) => w.text)
  if (!words.length || squash(words.map((w) => w.text).join('')) !== squash(segment.text)) {
    // No word times, or the text was edited: spread the words over the segment by their length
    const parts = split(segment.text)
    const total = parts.reduce((n, p) => n + p.length + 1, 0) || 1
    let at = segment.start
    words = parts.map((text) => {
      const start = at
      at += ((text.length + 1) / total) * (segment.end - segment.start)
      return { text, start, end: at }
    })
  }
  const out: Token[] = []
  for (const w of words) {
    const last = out.at(-1)
    if (last && closing.test(w.text)) {
      last.text += w.text
      last.end = w.end
    } else {
      const gap = !!last && !(unspaced.test(last.text.at(-1) ?? '') && unspaced.test(w.text[0]))
      out.push({ text: w.text, start: w.start, end: w.end, gap })
    }
  }
  return out
}

/** Cuts the transcript into captions of at most two lines of about the same length. */
export function captionPages(transcript: Transcript, measure: Measure, maxWidth: number): CaptionPage[] {
  const space = measure(' ')
  const pages: CaptionPage[] = []
  const widthOf = (list: Token[], widths: number[], from: number, to: number): number => {
    let w = 0
    for (let i = from; i < to; i++) w += widths[i] + (i > from && list[i].gap ? space : 0)
    return w
  }
  for (const segment of [...transcript.segments].sort((a, b) => a.start - b.start)) {
    const list = tokens(segment)
    const widths = list.map((t) => measure(t.text))
    let from = 0
    while (from < list.length) {
      let to = from
      let lines = 1
      let width = 0
      while (to < list.length) {
        const w = widths[to] + (width > 0 && list[to].gap ? space : 0)
        if (width > 0 && width + w > maxWidth) {
          if (lines === 2) break
          lines = 2
          width = widths[to]
        } else width += w
        to++
        if (to < list.length && list[to].start - list[to - 1].end > 0.9) break
        if (sentenceEnd.test(list[to - 1].text) && (lines === 2 || width > maxWidth * 0.55)) break
      }
      let cut = to
      if (lines === 2) {
        let best = Infinity
        for (let i = from + 1; i < to; i++) {
          const w = Math.max(widthOf(list, widths, from, i), widthOf(list, widths, i, to))
          if (w < best) {
            best = w
            cut = i
          }
        }
      }
      const line = (a: number, b: number): CaptionLine => {
        const rtl = rightToLeft.test(list.slice(a, b).map((t) => t.text).join(''))
        const total = widthOf(list, widths, a, b)
        let x = 0
        const words = list.slice(a, b).map((t, i): CaptionWord => {
          if (i > 0 && t.gap) x += space
          const word = { text: t.text, start: t.start, end: t.end, x: rtl ? total - x - widths[a + i] : x, width: widths[a + i] }
          x += widths[a + i]
          return word
        })
        return { words, width: total, rtl }
      }
      pages.push({
        start: list[from].start,
        end: list[to - 1].end,
        lines: cut < to ? [line(from, cut), line(cut, to)] : [line(from, to)]
      })
      from = to
    }
  }
  // Leave a caption up for a moment, or until the next one if that comes soon
  pages.forEach((p, i) => {
    const next = pages[i + 1]?.start ?? Infinity
    p.end = next - p.end < 0.8 ? next : p.end + 0.5
  })
  return pages
}
