import type { Segment, Transcript, VideoClip, VideoProject, Word } from '@shared/types'
import { isCut, outAt, type Range } from './edit'

/** Editing the video by its words. Pure: takes a transcript and clips, gives ranges to cut. */
export interface Proposal extends Range {
  id: string
  kind: 'filler' | 'pause'
  label: string
}

/** Only sounds of hesitation. Words such as "like" often carry meaning. */
const fillers = new Set(['um', 'umm', 'ummm', 'uh', 'uhh', 'uhm', 'er', 'err', 'erm', 'eh', 'hm', 'hmm', 'mm', 'mmm', 'äh', 'ähm', 'öh', 'euh', 'ehm'])
const bare = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}'’-]/gu, '')
export const isFiller = (text: string): boolean => fillers.has(bare(text))

/** Words of a segment. Without word times they are spread over it by length. */
export function wordsOf(segment: Segment): Word[] {
  if (segment.words?.length) return segment.words
  const parts = segment.text.split(/\s+/).filter(Boolean)
  const total = parts.reduce((n, p) => n + p.length + 1, 0)
  let at = segment.start
  return parts.map((text) => {
    const start = at
    at += ((text.length + 1) / total) * (segment.end - segment.start)
    return { text, start, end: at }
  })
}

export const allWords = (transcript: Transcript): Word[] => transcript.segments.flatMap(wordsOf)

/** What to cut for words first..last, without touching their neighbours */
export function rangeOfWords(words: Word[], first: number, last: number): Range {
  const before = words[first - 1]?.end ?? 0
  const after = words[last + 1]?.start ?? Infinity
  const start = Math.max(Math.min(before, words[first].start), words[first].start - 0.04)
  const end = Math.min(Math.max(after, words[last].end), words[last].end + 0.12)
  return { start, end }
}

/** Fillers and long pauses that are still in the video */
export function propose(transcript: Transcript, clips: VideoClip[], options: { fillers: boolean; pauses: boolean; minPause?: number }): Proposal[] {
  const words = allWords(transcript)
  const minPause = options.minPause ?? 1
  const found: Proposal[] = []
  words.forEach((word, i) => {
    if (options.fillers && isFiller(word.text) && !isCut(clips, (word.start + word.end) / 2)) {
      found.push({ id: `f${i}`, kind: 'filler', label: bare(word.text), ...rangeOfWords(words, i, i) })
    }
    const next = words[i + 1]
    if (options.pauses && next && next.start - word.end >= minPause) {
      // A short breath stays, so that the sentences don't run together.
      const range = { start: word.end + 0.15, end: next.start - 0.15 }
      if (!isCut(clips, (range.start + range.end) / 2)) {
        found.push({ id: `p${i}`, kind: 'pause', label: `${(next.start - word.end).toFixed(1)} s pause`, ...range })
      }
    }
  })
  return found
}

export interface Cue extends Range {
  text: string
}

/** Captions in time of the finished video, without the words that were cut */
export function captionCues(transcript: Transcript, clips: VideoClip[], maxLength = 42): Cue[] {
  const cues: Cue[] = []
  const add = (line: Word[]): void => {
    const start = outAt(clips, line[0].start)
    const end = Math.max(outAt(clips, line.at(-1)!.end), start + 0.3)
    const last = cues.at(-1)
    if (last && last.end > start) last.end = start
    cues.push({ start, end, text: line.map((w) => w.text.trim()).join(' ') })
  }
  const size = (words: Word[]): number => words.reduce((n, w) => n + w.text.trim().length + 1, -1)
  for (const segment of transcript.segments) {
    const words = wordsOf(segment).filter((w) => !isCut(clips, (w.start + w.end) / 2))
    const sentences: Word[][] = []
    words.forEach((word, i) => {
      if (!i || /[.!?…。！？]$/.test(words[i - 1].text.trim())) sentences.push([])
      sentences.at(-1)!.push(word)
    })
    for (const sentence of sentences) {
      // Lines of about the same length, so that no word is left alone at the end.
      const wanted = size(sentence) / Math.ceil(size(sentence) / maxLength)
      let line: Word[] = []
      for (const [i, word] of sentence.entries()) {
        const next = size([...line, word])
        if (line.length && (next > maxLength || next - wanted > wanted - size(line)) && size(sentence.slice(i)) > 5) {
          add(line)
          line = []
        }
        line.push(word)
      }
      add(line)
    }
  }
  return cues
}

/** The project as it should be drawn: captions leave out the words that were cut. */
export function withShownWords(p: VideoProject): VideoProject {
  if (!p.transcript || !p.style.captions.visible) return p
  const segments = p.transcript.segments.flatMap((s) => {
    const all = wordsOf(s)
    const words = all.filter((w) => !isCut(p.clips, (w.start + w.end) / 2))
    if (words.length === all.length) return [s]
    return words.length ? [{ ...s, words, text: words.map((w) => w.text.trim()).join(' '), start: words[0].start, end: words.at(-1)!.end }] : []
  })
  return { ...p, transcript: { ...p.transcript, segments } }
}

const stamp = (seconds: number): string => {
  const ms = Math.round(seconds * 1000)
  const pad = (n: number, size = 2): string => String(n).padStart(size, '0')
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`
}
export const toSrt = (cues: Cue[]): string => cues.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join('\n')
