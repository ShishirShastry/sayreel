import type { Segment } from '@shared/types'

export const plain = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
export const wordsOf = (text: string): string[] => plain(text).match(/[\p{L}\p{N}]+/gu) ?? []

/** How much of `a` appears in `b` in the same order, 0..1 */
function covered(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0
  let row = new Uint16Array(b.length + 1)
  for (const word of a) {
    const next = new Uint16Array(b.length + 1)
    for (let j = 1; j <= b.length; j++) next[j] = word === b[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1])
    row = next
  }
  return row[b.length] / a.length
}

const SLACK = 1.5

/** The microphone also heard this from the loudspeakers: the same words, at the same time. */
export function isEcho(mic: Segment, system: Segment[]): boolean {
  const said = wordsOf(mic.text)
  const around = system.filter((s) => s.end > mic.start - SLACK && s.start < mic.end + SLACK)
  if (!around.length) return false
  const heard = around.flatMap((s) =>
    s.words?.length
      ? s.words.filter((w) => w.end > mic.start - SLACK && w.start < mic.end + SLACK).flatMap((w) => wordsOf(w.text))
      : wordsOf(s.text))
  // Two people can both say "yes" at once; short answers are kept unless they match fully and at the same moment.
  if (said.length < 3) {
    return around.some((s) => Math.abs(s.start - mic.start) < 0.6 && wordsOf(s.text).join(' ') === said.join(' '))
  }
  return covered(said, heard) >= 0.75
}

export function mergeStreams(mic: Segment[], system: Segment[]): Segment[] {
  const sorted = [...system].sort((a, b) => a.start - b.start)
  const kept = mic.filter((m) => m.text.trim() && !isEcho(m, sorted))
  return [...kept, ...sorted.filter((s) => s.text.trim())].sort((a, b) => a.start - b.start || a.end - b.end)
}

/** Renames whatever the speech service called the voices to s1, s2... in order of appearance. */
export function nameVoices(segments: Segment[], first = 1): { segments: Segment[]; keys: string[] } {
  const names = new Map<string, string>()
  const out = segments.map((s) => {
    const voice = s.speaker ?? ''
    if (!names.has(voice)) names.set(voice, `s${first + names.size}`)
    return { ...s, speaker: names.get(voice)! }
  })
  return { segments: out, keys: [...names.values()] }
}

export const shift = (s: Segment, by: number): Segment => ({
  ...s, start: s.start + by, end: s.end + by, words: s.words?.map((w) => ({ ...w, start: w.start + by, end: w.end + by }))
})
