import { calendar, dayDoubt, mentions } from './days'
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
/** 25 हज़ार is 25,000 and 1 lakh 25 thousand is 1,25,000. The dot under Hindi letters (\u093c) is often left out. */
const SCALES: [string, number][] = [
  ['crores?(?!\\p{L})|करोड\u093c?|ಕೋಟಿ|கோடி|కోట్ల?ు?', 1e7],
  ['millions?(?!\\p{L})|mill[oó]n(?:es)?(?!\\p{L})|मिलियन|ಮಿಲಿಯನ್', 1e6],
  ['lakhs?(?!\\p{L})|lacs?(?!\\p{L})|लाख|ಲಕ್ಷ|லட்ச|లక్ష', 1e5],
  ['thousands?(?!\\p{L})|k(?!\\p{L})|mil(?!\\p{L})|हज\u093c?ार|ಸಾವಿರ|ஆயிர|వేల?ు?', 1e3],
  ['hundreds?(?!\\p{L})|सौ|ನೂರ', 100]
]
const SCALE = SCALES.map(([w]) => w).join('|')
const SCALED = new RegExp(`(\\d+(?:[.,]\\d+)*)\\s?(${SCALE})[\\p{L}\\p{M}]*`, 'giu')
const factors = SCALES.map(([w, by]) => [new RegExp(`^(?:${w})`, 'iu'), by] as const)
const inFull = (text: string): string => {
  const parts = [...text.matchAll(SCALED)].map((m) => {
    const by = factors.find(([w]) => w.test(m[2]!))?.[1] ?? 1
    const n = /^\d+[.,]\d{1,2}$/.test(m[1]!) ? Number(m[1]!.replace(',', '.')) : Number(m[1]!.replace(/\D/g, ''))
    return { from: m.index, to: m.index + m[0].length, by, value: Math.round(n * by) }
  })
  let out = ''
  let at = 0
  for (let i = 0; i < parts.length; i++) {
    const { from, by } = parts[i]!
    let { to, value } = parts[i]!
    for (let last = by; parts[i + 1] && parts[i + 1]!.by < last && !text.slice(to, parts[i + 1]!.from).trim(); i++) {
      last = parts[i + 1]!.by
      value += parts[i + 1]!.value
      to = parts[i + 1]!.to
    }
    out += `${text.slice(at, from)}${value} `
    at = to
  }
  return out + text.slice(at)
}
/** 1,00,000 and 100.000 are one number, 3.5 and 3,5 as well; 3:30 is two. */
export const numbers = (text: string): string[] =>
  (inFull(western(text)).match(/\d+(?:[.,'’\u00a0\u202f ]\d+)*/g) ?? []).flatMap((n) => (/^\d+(?: \d+)+$/.test(n) && !/^\d{1,3}(?: \d{3})+$/.test(n) ? n.split(' ') : [n.replace(/\D/g, '')]))
    .map((n) => n.replace(/^0+(?=\d)/, ''))

const ENGLISH_NUMBER = /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|lakh|crore|million|billion|half|quarter|dozen|first|second|third|\w+th|once|twice|noon|midnight|couple|double|both|pair|single)\b/i

/** Words that say "not". Only looked for in languages where that is reliable; what is looked for in a translation is wider. */
const NOT: Record<string, { said: RegExp; written: RegExp }> = {
  en: { said: /\b(?:not|never|nobody|nothing|cannot|without|\w+n['’]t)\b(?! only)/i, written: /\b(?:not|no|never|none|nobody|nothing|neither|nor|cannot|without|unless|unable|impossible|fail\w*|\w+n['’]t)\b/i },
  hi: { said: /नहीं|(?<!\p{L})मत(?![\p{L}\p{M}])/u, written: /नह|(?<!\p{L})(?:मत|न|ना|बिना|बग|असफल|विफल|अ)/u },
  kn: { said: /(?<!ಎ)ಲ್ಲ(?!\p{M})|ಬೇಡ/u, written: /ಲ್ಲ(?!\p{M})|ಬೇಡ|ಬಾರದ|ಗದ|ಲಾರ|ದಿದ್ದ|ದಂತೆ|ದಿರ|ದೆ(?![\p{L}\p{M}])|ವಿಫಲ/u }
}

/** "By Friday" is not "on Friday", and "over 40" is not "40". */
const LIMITS: { said: RegExp; written: Record<string, RegExp>; lost: string }[] = [
  { said: /\bby (?:the end|(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|tonight|next|\d)/i, written: { hi: /तक|पहले|भीतर|अंदर/, kn: /ೊಳಗ|ಒಳಗ|ವರೆಗ|ಮೊದಲ|ಮುನ್ನ|ಮುಂಚ|ವೇಳೆಗ|ಹೊತ್ತಿಗ/ }, lost: 'The deadline (“by”) may be missing.' },
  { said: /\b(?:over|above|more than|at least) [^\p{L}]?\d/iu, written: { hi: /अधिक|ज\u093c?्यादा|ऊपर|कम से कम|पार/, kn: /ಗಿಂತ|ಹೆಚ್ಚ|ಮೀರ|ಮೇಲ|ಕನಿಷ್ಠ/ }, lost: 'The limit (“over”) may be missing.' },
  { said: /\b(?:under|below|less than|at most) [^\p{L}]?\d/iu, written: { hi: /कम|नीचे|अधिकतम|ज\u093c?्यादा से/, kn: /ಗಿಂತ|ಕಡಿಮೆ|ಒಳಗ|ಗರಿಷ್ಠ/ }, lost: 'The limit (“under”) may be missing.' }
]
const BOUNDS: { said: RegExp; hi: string; kn: string }[] = [
  { said: /\b(?:over|above|more than) (?=[^\p{L}]?\d)/iu, hi: 'से ज़्यादा', kn: 'ಗಿಂತ ಹೆಚ್ಚು' },
  { said: /\b(?:under|below|less than) (?=[^\p{L}]?\d)/iu, hi: 'से कम', kn: 'ಗಿಂತ ಕಡಿಮೆ' },
  { said: /\bat least (?=[^\p{L}]?\d)/iu, hi: 'कम से कम', kn: 'ಕನಿಷ್ಠ' },
  { said: /\bat most (?=[^\p{L}]?\d)/iu, hi: 'ज़्यादा से ज़्यादा', kn: 'ಗರಿಷ್ಠ' }
]
/** The words for the limits a line sets ("over 40"), which small models tend to leave out */
export const limitWords = (source: string, from: string | undefined, to: string): { said: string; write: string }[] =>
  from !== 'en' || (to !== 'hi' && to !== 'kn') ? [] : BOUNDS.flatMap((b) => { const said = b.said.exec(source)?.[0].trim(); return said ? [{ said, write: b[to] }] : [] })

/** "3,500" is three and a half in much of Europe. Spanish writes four digits together and longer numbers with a space. */
const THOUSANDS: Record<string, string> = { de: '.', it: '.', pt: '.', nl: '.', id: '.', vi: '.', tr: '.', da: '.', fr: '\u202f', es: '\u202f', pl: '\u202f', cs: '\u202f', ru: '\u202f', uk: '\u202f', sv: '\u202f' }
export function mendNumbers(source: string, text: string, from: string | undefined, to: string): string {
  const sign = THOUSANDS[to]
  if (from !== 'en' || !sign) return text
  return text.replace(/(?<![\d.,])\d{1,3}(?:,\d{3})+(?![\d]|[.,]\d)/g, (n) => (!source.includes(n) ? n : n.replaceAll(',', to === 'es' && n.length === 5 ? '' : sign)))
}

/** First names of the speakers that a line mentions. "Me" and "Speaker 2" are none. */
export const peopleIn = (source: string, names: string[] = []): string[] => [...new Set(names.map((n) => n.trim().split(/\s+/)[0]!))]
  .filter((n) => n.length > 1 && /^\p{Lu}/u.test(n) && !/^(?:Me|Speaker|Others?)$/.test(n) && new RegExp(`(?<!\\p{L})${n.replace(/[^\p{L}\p{N}]/gu, '\\$&')}(?!\\p{L})`, 'u').test(source))

/** First and last letter of the alphabets that need only one block of Unicode */
const BLOCKS: Record<string, [string, string]> = { hi: ['0900', '097F'], mr: ['0900', '097F'], bn: ['0980', '09FF'], gu: ['0A80', '0AFF'], ta: ['0B80', '0BFF'], te: ['0C00', '0C7F'], kn: ['0C80', '0CFF'], ml: ['0D00', '0D7F'] }
/** For languages of India: a grammar without the letters of any third alphabet. Small models mix them up in the middle of a word. */
export function lettersOf(code: string): string | undefined {
  const block = BLOCKS[code]
  // Latin for names, the full stop of Hindi, and signs such as quotes, joiners and ₹
  return block && `root ::= [\\u0020-\\u024F\\u0964\\u0965\\u${block[0]}-\\u${block[1]}\\u2000-\\u22FF]+`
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
  for (const t of [...terms, ...(BLOCKS[o.to] ? peopleIn(source, o.names) : [])]) rest = rest.replaceAll(t, ' ')
  // Vowel signs are marks, not letters. They belong to a script as well, so both sides count them.
  const letters = count(rest, /[\p{L}\p{M}]/gu)
  const right = count(rest, scriptOf(o.to))
  if (letters > 3 && right < letters * (scriptOf(o.to) === LATIN ? 0.8 : allWords(source).length > 3 ? 0.45 : 0) && !same) return 'Part of it may not be translated.'

  // Three English words in a row, not all of them written like a name: a sentence was left as it was.
  if (BLOCKS[o.to] && !same && (rest.match(/\p{Script=Latin}+(?:[\s,'’-]+\p{Script=Latin}+){2,}/gu) ?? []).some((run) => /(?<!\p{L})\p{Ll}{2,}/u.test(run))) return 'Part of it may not be translated.'

  // Small models sometimes slip into another alphabet in the middle of a word.
  if ([...text.matchAll(/\p{L}/gu)].some(([c]) => !count(c, scriptOf(o.to)) && !count(c, LATIN) && !source.includes(c))) return 'Some letters are from another alphabet.'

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
  // In the languages of India names keep the letters they have beside the lines: written by sound, Anna is also Kannada for "elder brother".
  if (BLOCKS[o.to]) for (const n of peopleIn(source, o.names)) if (!text.includes(n)) return `The name “${n}” is missing or written differently.`
  if (scriptOf(o.to) === LATIN) {
    for (const n of (o.names ?? []).map((x) => x.trim().split(/\s+/)[0]!)) {
      if (n.length > 2 && /^\p{Script=Latin}+$/u.test(n) && !/^(?:Me|Speaker|Others?)$/.test(n) && new RegExp(`(?<!\\p{L})${n}(?!\\p{L})`, 'u').test(source) && !flat(text).includes(flat(n).slice(0, -1))) return `The name “${n}” is missing.`
    }
  }
  if (from && !same) {
    const [a, b] = [calendar(from), calendar(o.to)]
    const day = dayDoubt(source, text, from, o.to)
    if (day) return day
    if (NOT[from]?.said.test(source) && NOT[o.to] && !NOT[o.to]!.written.test(text)) return 'A “not” may be missing.'
    const limit = from === 'en' && LIMITS.find((l) => l.said.test(source) && l.written[o.to]?.test(text) === false)
    if (limit) return limit.lost
    // "may" and "march" are ordinary words too.
    const month = a.month.findIndex((w, i) => mentions(from === 'en' ? (source.match(/\b\p{Lu}\p{L}+/gu) ?? []).filter((x, j) => j || !/^(?:May|March)$/.test(x)).join(' ') : source, w, false) && !mentions(text, b.month[i]!, true) && !numbers(text).includes(String(i + 1)))
    if (month >= 0) return 'The month may be missing or different.'
  }
  return null
}
