import { allWords, keyWords } from './passages'

const DIGITS: Record<string, string> = Object.fromEntries('zero one two three four five six seven eight nine ten eleven twelve'.split(' ').map((w, i) => [w, String(i)]))
const NEGATIVE = /^(?:not|no|never|none|nobody|nothing|cannot|without|(?:do|does|did|is|are|was|were|ca|wo|could|would|should|has|have|had|must|need)nt)$/
const plain = (text: string): string[] => allWords(text.replace(/(\d),(?=\d{3})/g, '$1')).map((w) => w.replace(/'/g, '')).map((w) => DIGITS[w] ?? w)
const share = (some: string[], of: Set<string>): number => (some.length ? some.filter((w) => !of.has(w)).length / some.length : 0)

/**
 * Whether the model's version still says the same as the dictated text. A model may answer a dictated question,
 * leave out half or change a number; then the plain rules are the better result.
 */
export function saysTheSame(raw: string, ruled: string, written: string, dictionary: string[] = []): boolean {
  if (!written.trim()) return false
  const before = plain(ruled)
  const after = plain(written)
  if (after.length > before.length * 1.3 + 2 || after.length < before.length * 0.5) return false
  const known = new Set([...plain(raw), ...before, ...dictionary.flatMap(plain)])
  const now = new Set(after)
  if (after.some((w) => /\d/.test(w) && !known.has(w)) || before.some((w) => /\d/.test(w) && !now.has(w))) return false
  if (before.filter((w) => NEGATIVE.test(w)).length !== after.filter((w) => NEGATIVE.test(w)).length) return false
  const stems = new Set(keyWords([...known].join(' ')))
  return share(after, known) <= 0.2 && share(before, now) <= 0.3 && share([...new Set(keyWords(written))], stems) <= 0.15
}

const loose = (s: string): string => allWords(s).join(' ')
/** Whether these words were said in this order */
export const wasSaid = (quote: string, text: string): boolean => {
  const q = loose(quote)
  return q.length > 0 && ` ${loose(text)} `.includes(` ${q} `)
}
