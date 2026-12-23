import type { Meeting, Segment } from '@shared/types'

export interface Sentence { text: string; at: number; speaker?: string }
/** A few sentences by one voice; long turns are split */
export interface Passage { meetingId: string; at: number; speaker?: string; text: string; sentences: Sentence[] }

const STOP = new Set("a an the and or but if so of to in on at for from with by as is are was were be been being am do does did done have has had having i you he she it we they me him her us them my your his its our their this that these those there here what which who whom when where why how not no yes yeah okay ok well just really very can could will would should shall may might must about into over than then too also up down out i'm i'll i've it's that's we're we'll you're don't didn't let's gonna um uh like know think say said tell told got get go going one some any all more thing things".split(' '))

/** \p{M}: vowel signs of Hindi, Kannada and others belong to their word */
export const allWords = (text: string): string[] => text.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}']*/gu) ?? []

const stem = (w: string): string => {
  w = w.replace(/'s$|'$/, '')
  if (!/^[a-z]{5,}$/.test(w)) return w.length > 3 ? w.replace(/(?<=[a-rt-z])s$/, '') : w
  return w.replace(/ies$/, 'y').replace(/(?<=[^s])s$/, '').replace(/(?:ing|ed)$/, '').replace(/([bdfgmnprt])\1$/, '$1').replace(/e$/, '')
}
/** Words that carry meaning, in a form that matches "invoices" with "invoice" */
export const keyWords = (text: string): string[] => allWords(text).filter((w) => !STOP.has(w)).map(stem).filter(Boolean)

export const nameOf = (meeting: Pick<Meeting, 'speakers'>, key?: string): string | undefined => (key ? meeting.speakers[key]?.trim() || undefined : undefined)

const splitter = new Intl.Segmenter(undefined, { granularity: 'sentence' })

/** Sentences with their times. One sentence can run over several segments. */
export function sentences(segments: Segment[]): Sentence[] {
  const out: Sentence[] = []
  let i = 0
  while (i < segments.length) {
    const first = segments[i]!
    let text = ''
    const marks: { from: number; segment: Segment }[] = []
    for (; i < segments.length && segments[i]!.speaker === first.speaker && (!text || segments[i]!.start - segments[i - 1]!.end < 5); i++) {
      if (text) text += ' '
      marks.push({ from: text.length, segment: segments[i]! })
      text += segments[i]!.text.trim()
    }
    for (const { segment, index } of splitter.segment(text)) {
      const own = segment.trim()
      if (!own) continue
      const mark = marks.findLast((m) => m.from <= index)!
      const { start, end, text: said } = mark.segment
      const part = said.length ? Math.min(1, (index - mark.from) / said.length) : 0
      out.push({ text: own, at: Math.round((start + part * Math.max(0, end - start)) * 10) / 10, speaker: first.speaker })
    }
  }
  return out
}

export function passages(meeting: Meeting, size = 60): Passage[] {
  const out: Passage[] = []
  let open: Passage | null = null
  let count = 0
  for (const s of sentences(meeting.transcript.segments)) {
    if (!open || open.speaker !== s.speaker || count >= size) {
      open = { meetingId: meeting.id, at: s.at, speaker: s.speaker, text: '', sentences: [] }
      out.push(open)
      count = 0
    }
    open.text = open.text ? `${open.text} ${s.text}` : s.text
    open.sentences.push(s)
    count += allWords(s.text).length
  }
  return out
}

/** BM25: rare words count more, long texts count less. Best first; texts without any of the words are left out. */
export function rank<T extends { text: string }>(query: string, items: T[]): { item: T; score: number }[] {
  const wanted = [...new Set(keyWords(query))]
  if (!wanted.length || !items.length) return []
  const docs = items.map((item) => {
    const words = keyWords(item.text)
    const counts = new Map<string, number>()
    for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1)
    return { item, length: words.length, counts }
  })
  const average = docs.reduce((n, d) => n + d.length, 0) / docs.length || 1
  const idf = new Map(wanted.map((w) => {
    const n = docs.filter((d) => d.counts.has(w)).length
    return [w, Math.log(1 + (docs.length - n + 0.5) / (n + 0.5))]
  }))
  return docs
    .map(({ item, length, counts }) => ({
      item,
      score: wanted.reduce((sum, w) => {
        const f = counts.get(w) ?? 0
        return sum + (idf.get(w)! * f * 2.2) / (f + 1.2 * (0.25 + (0.75 * length) / average))
      }, 0)
    }))
    .filter((d) => d.score > 0)
    .sort((a, b) => b.score - a.score)
}
