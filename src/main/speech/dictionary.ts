import type { Word } from '@shared/types'

/**
 * Puts the person's own words right after recognition. Careful on purpose: a wrong "correction" is worse than a missed one.
 *  - same letters: takes the dictionary's capitals and spacing ("git hub" -> "GitHub")
 *  - nearly the same: only for a word that the model itself wrote as a name (capital letter inside a sentence), that sounds alike
 */
export interface FixOptions {
  /** Allow nearly the same words. Off for languages where every noun has a capital letter. */
  fuzzy?: boolean
}

interface Entry {
  text: string
  key: string
  sound: string
  parts: number
}

const plain = (s: string): string => s.normalize('NFKD').replace(/\p{Mn}(?<=[\u0300-\u036f])/gu, '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}+#]/gu, '')

/** Rough sound of a word: consonants that are often mixed up become one letter, vowels go. */
export function soundOf(key: string): string {
  const s = key
    .replace(/^(kn|gn|pn)/, 'n').replace(/^wr/, 'r').replace(/ph/g, 'f').replace(/gh(?=t)/g, '').replace(/sch|sh|tch|ch/g, 'x')
    .replace(/th/g, 't').replace(/ck|qu|q/g, 'k').replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/z/g, 's').replace(/d/g, 't')
    .replace(/g(?=[eiy])/g, 'j').replace(/v/g, 'f').replace(/w/g, 'f').replace(/b/g, 'p')
  const first = /^[aeiouy]/.test(s) ? 'a' : ''
  return first + s.replace(/[aeiouyh]/g, '').replace(/(.)\1+/g, '$1')
}

export function distance(a: string, b: string): number {
  let before: number[] = []
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1)
    }
    before = row
    row = next
  }
  return row[b.length]
}

const entriesOf = (dictionary: string[]): Entry[] =>
  [...new Set(dictionary.map((d) => d.trim().replace(/\s+/g, ' ')))]
    .map((text) => ({ text, key: plain(text), sound: soundOf(plain(text)), parts: text.split(' ').length }))
    .filter((e) => e.key.length >= 2)

const edges = /^([^\p{L}\p{M}\p{N}]*)(.*?)((?:['’]s)?[^\p{L}\p{M}\p{N}+#]*)$/su
const hasEnd = (text: string): boolean => /[.!?。？！।]["'”’)]*$/.test(text)

/** Which dictionary entry the words mean, if any */
function match(words: string[], entries: Entry[], startsSentence: boolean, fuzzy: boolean): Entry | undefined {
  // A mark between two words means they are not one name.
  if (words.slice(0, -1).some((w) => /[^\p{L}\p{M}\p{N}'’-]$/u.test(w))) return
  const cores = words.map((w) => edges.exec(w)?.[2] ?? w)
  const key = plain(cores.join(''))
  if (key.length < 2) return
  const same = entries.find((e) => e.key === key && (words.length <= e.parts || e.key.length >= 5))
  if (same) return same
  if (!fuzzy || key.length < 5) return
  // Only what the model took for a name. The first word of a sentence always has a capital, so it says nothing.
  if (startsSentence || !cores.every((c) => /^\p{Lu}/u.test(c))) return
  const sound = soundOf(key)
  if (sound.length < 2) return
  let best: Entry | undefined
  let bestDistance = Infinity
  for (const e of entries) {
    if (e.key.length < 5 || Math.abs(e.parts - words.length) > 2 || e.sound !== sound) continue
    const d = distance(e.key, key)
    // Five consonants in a row hardly match by chance, so the spelling may differ more ("Cooper Netties").
    if (d <= Math.max(1, Math.floor(e.key.length * (sound.length >= 5 ? 0.6 : 0.34))) && d < bestDistance) [best, bestDistance] = [e, d]
  }
  return best
}

export function fixWords(words: Word[], dictionary: string[], options: FixOptions = {}): Word[] {
  const entries = entriesOf(dictionary)
  if (!entries.length) return words
  const most = Math.min(5, Math.max(...entries.map((e) => e.parts)) + 2)
  const out: Word[] = []
  for (let i = 0; i < words.length; ) {
    let taken = 1
    let replaced: Word | undefined
    for (let n = Math.min(most, words.length - i); n >= 1; n--) {
      const group = words.slice(i, i + n)
      const texts = group.map((w) => w.text)
      const entry = match(texts, entries, i === 0 || hasEnd(words[i - 1].text), !!options.fuzzy)
      if (!entry) continue
      const before = edges.exec(texts[0])?.[1] ?? ''
      const after = edges.exec(texts[n - 1])?.[3] ?? ''
      replaced = { text: before + entry.text + after, start: group[0].start, end: group[n - 1].end }
      taken = n
      break
    }
    out.push(replaced ?? words[i])
    i += taken
  }
  return out
}

export function fixText(text: string, dictionary: string[], options: FixOptions = {}): string {
  if (!dictionary.length) return text
  return fixWords(text.split(/\s+/).filter(Boolean).map((t) => ({ text: t, start: 0, end: 0 })), dictionary, options).map((w) => w.text).join(' ')
}

/** The dictionary in the form the recognizer takes. One word it can't spell would switch all of them off, so those are left out. */
export function toHotwords(dictionary: string[], letters: Set<string>): string {
  return [...new Set(dictionary.map((d) => d.replace(/[/:\0]+/g, ' ').replace(/\s+/g, ' ').trim()))]
    .filter((d) => d.length >= 3 && d.length <= 60 && [...d].every((c) => c === ' ' || letters.has(c)))
    .slice(0, 300)
    .join('/')
}
