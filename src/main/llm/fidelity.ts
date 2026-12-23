import { allWords } from './passages'

/** Finds signs that a translation lost or changed something. It can't judge style, only what can be counted. */

const SCRIPTS: Record<string, RegExp> = {
  hi: /\p{Script=Devanagari}/gu, mr: /\p{Script=Devanagari}/gu, kn: /\p{Script=Kannada}/gu, ta: /\p{Script=Tamil}/gu, te: /\p{Script=Telugu}/gu,
  ml: /\p{Script=Malayalam}/gu, bn: /\p{Script=Bengali}/gu, gu: /\p{Script=Gujarati}/gu, ur: /\p{Script=Arabic}/gu, ar: /\p{Script=Arabic}/gu,
  zh: /\p{Script=Han}/gu, ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, ko: /\p{Script=Hangul}/gu,
  ru: /\p{Script=Cyrillic}/gu, uk: /\p{Script=Cyrillic}/gu
}
const LATIN = /\p{Script=Latin}/gu
const scriptOf = (code: string): RegExp => SCRIPTS[code] ?? LATIN
const count = (text: string, what: RegExp): number => text.match(what)?.length ?? 0
export const hasLetters = (text: string): boolean => /\p{L}/u.test(text)

/** Digits of every script as 0 to 9. In Unicode each script's ten digits stand in a row that starts at a multiple of 16 or at +6. */
const western = (text: string): string => text.normalize('NFKC').replace(/\p{Nd}/gu, (c) => {
  const n = c.codePointAt(0)!
  if (n < 128) return c
  let zero = n
  while (zero > n - 9 && /\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--
  return String(n - zero)
})
/** 1,00,000 and 100.000 are one number, 3.5 and 3,5 as well; 3:30 is two. */
export const numbers = (text: string): string[] =>
  (western(text).match(/\d+(?:[.,'’\u00a0\u202f ]\d+)*/g) ?? []).flatMap((n) => (/^\d+(?: \d+)+$/.test(n) && !/^\d{1,3}(?: \d{3})+$/.test(n) ? n.split(' ') : [n.replace(/\D/g, '')]))
    .map((n) => n.replace(/^0+(?=\d)/, ''))

const ENGLISH_NUMBER = /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|lakh|crore|million|billion|half|quarter|dozen|first|second|third|\w+th|once|twice|noon|midnight|couple|double|both|pair|single)\b/i

type Named = { weekday: string[][]; month: string[][] }
const known = new Map<string, Named>()
/** Names of the days and months in a language, in the forms that are written in a sentence and alone */
function calendar(code: string): Named {
  const found = known.get(code)
  if (found) return found
  const forms = (count: number, options: Intl.DateTimeFormatOptions[], date: (i: number) => Date): string[][] =>
    Array.from({ length: count }, (_, i) => [...new Set(options.flatMap((o) => new Intl.DateTimeFormat(code, { ...o, timeZone: 'UTC', numberingSystem: 'latn' }).formatToParts(date(i)).filter((p) => p.type in o && !/\d/.test(p.value)).map((p) => p.value.toLowerCase())))])
  const made = {
    weekday: forms(7, [{ weekday: 'long' }], (i) => new Date(Date.UTC(2024, 0, 7 + i))), // 7 January 2024 was a Sunday
    month: forms(12, [{ month: 'long' }, { month: 'long', day: 'numeric' }], (i) => new Date(Date.UTC(2024, i, 15)))
  }
  if (code === 'hi') made.weekday[4]!.push('बृहस्पति', 'वीरवार')
  if (code === 'zh') made.weekday = [...'日一二三四五六'].map((d) => [`星期${d}`, `周${d}`, `週${d}`, `礼拜${d}`]).map((w, i) => (i ? w : [...w, '星期天', '周天']))
  known.set(code, made)
  return made
}
/** Endings change a word, so its beginning decides */
const mentions = (text: string, forms: string[], loose: boolean): boolean => {
  const words = allWords(text)
  return forms.some((f) => {
    if (/[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]/u.test(f)) return text.includes(f)
    const first = f.split(/[\s-]/)[0]!
    return loose ? words.some((w) => w.startsWith(first.length > 5 ? first.slice(0, -2) : first.length > 3 ? first.slice(0, -1) : first)) : words.includes(first)
  })
}

const SCRIPT_GUESS: [string, RegExp][] = [['hi', SCRIPTS.hi!], ['kn', SCRIPTS.kn!], ['ta', SCRIPTS.ta!], ['te', SCRIPTS.te!], ['ml', SCRIPTS.ml!], ['bn', SCRIPTS.bn!], ['gu', SCRIPTS.gu!], ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu], ['zh', SCRIPTS.zh!], ['ko', SCRIPTS.ko!], ['ru', SCRIPTS.ru!], ['ar', SCRIPTS.ar!]]
/** The language a line is most likely in: people mix languages, so the script of the line counts for more than that of the meeting. */
export function languageOf(text: string, from?: string): string | undefined {
  const letters = count(text, /\p{L}/gu)
  if (from && count(text, scriptOf(from)) > letters * 0.4) return from
  const guess = SCRIPT_GUESS.find(([, s]) => count(text, s) > letters * 0.4)?.[0]
  return guess ?? (from && scriptOf(from) !== LATIN && count(text, LATIN) > letters * 0.6 ? 'en' : from ? undefined : count(text, LATIN) ? 'en' : undefined)
}

/** How much a text says, roughly, whatever the script */
const weight = (text: string): number => count(text, /[\p{L}\p{N}]/gu) + 1.6 * count(text, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)
const flat = (text: string): string => text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim()

/** Null when nothing looks wrong, else one plain sentence. */
export function doubt(source: string, result: string, o: { to: string; from?: string; dictionary?: string[]; names?: string[] }): string | null {
  const text = result.trim()
  if (!text) return 'No translation came back.'
  const from = languageOf(source, o.from)
  const same = from === o.to
  if (from && !same && flat(source) === flat(text) && allWords(source).length > 3) return 'It may not be translated.'

  // Names and terms may stay in their own letters.
  const terms = (o.dictionary ?? []).filter((t) => t.trim() && ` ${flat(source)} `.includes(` ${flat(t)} `))
  let rest = text
  for (const t of terms) rest = rest.replaceAll(t, ' ')
  const letters = count(rest, /\p{L}/gu)
  const right = count(rest, scriptOf(o.to))
  if (letters > 3 && right < letters * (scriptOf(o.to) === LATIN ? 0.8 : allWords(source).length > 3 ? 0.45 : 0) && !same) return 'Part of it may not be translated.'

  const [before, after] = [weight(source), weight(text)]
  if (after > before * 3 + 40 || (before > 25 && after > before * 2.6)) return 'It is much longer than what was said.'
  if (before > 25 && after < before * 0.4) return 'It is much shorter than what was said.'

  const left = numbers(text)
  const pm = /\b(?:p\.?m|afternoon|evening|tonight)\b/i.test(source)
  const said = numbers(source)
  for (const n of said) {
    const i = left.findIndex((x) => x === n || (pm && Number(n) < 12 && Number(x) === Number(n) + 12))
    if (i < 0) return `The number ${n} is missing or different.`
    left.splice(i, 1)
  }
  const extra = left.find((n) => !said.includes(n))
  if (extra && from === 'en' && !ENGLISH_NUMBER.test(source) && !/\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(source)) return `The number ${extra} was not said.`

  for (const t of terms) if (!text.toLowerCase().includes(t.toLowerCase().trim())) return `“${t}” is missing or written differently.`
  for (const link of source.match(/\b[\w.+-]+@[\w-]+\.[\w.]+\b|https?:\/\/[^\s,]+/g) ?? []) if (!text.includes(link.replace(/[.?!]$/, ''))) return `“${link}” is missing or different.`
  if (scriptOf(o.to) === LATIN) {
    for (const n of (o.names ?? []).map((x) => x.trim().split(/\s+/)[0]!)) {
      if (n.length > 2 && /^\p{Script=Latin}+$/u.test(n) && !/^(?:Me|Speaker|Others?)$/.test(n) && new RegExp(`(?<!\\p{L})${n}(?!\\p{L})`, 'u').test(source) && !flat(text).includes(flat(n).slice(0, -1))) return `The name “${n}” is missing.`
    }
  }
  if (from && !same) {
    const [a, b] = [calendar(from), calendar(o.to)]
    const day = a.weekday.findIndex((w, i) => mentions(source, w, false) && !mentions(text, b.weekday[i]!, true))
    if (day >= 0) return 'The day of the week may be missing or different.'
    // "may" and "march" are ordinary words too.
    const month = a.month.findIndex((w, i) => mentions(from === 'en' ? (source.match(/\b\p{Lu}\p{L}+/gu) ?? []).filter((x, j) => j || !/^(?:May|March)$/.test(x)).join(' ') : source, w, false) && !mentions(text, b.month[i]!, true) && !numbers(text).includes(String(i + 1)))
    if (month >= 0) return 'The month may be missing or different.'
  }
  return null
}
