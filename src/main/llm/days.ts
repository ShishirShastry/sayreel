import { allWords } from './passages'

/** Days in a sentence and their translation. A wrong day is the worst mistake a translation of a meeting can make, so days are looked up, not trusted to the model. */

type Named = { weekday: string[][]; month: string[][] }
const known = new Map<string, Named>()
/** Names of the days (Sunday first) and months in a language, in the forms that are written in a sentence and alone */
export function calendar(code: string): Named {
  const found = known.get(code)
  if (found) return found
  const forms = (count: number, options: Intl.DateTimeFormatOptions[], date: (i: number) => Date): string[][] =>
    Array.from({ length: count }, (_, i) => [...new Set(options.flatMap((o) => new Intl.DateTimeFormat(code, { ...o, timeZone: 'UTC', numberingSystem: 'latn' }).formatToParts(date(i)).filter((p) => p.type in o && !/\d/.test(p.value)).map((p) => p.value)))])
  const made = {
    weekday: forms(7, [{ weekday: 'long' }], (i) => new Date(Date.UTC(2024, 0, 7 + i))), // 7 January 2024 was a Sunday
    month: forms(12, [{ month: 'long' }, { month: 'long', day: 'numeric' }], (i) => new Date(Date.UTC(2024, i, 15)))
  }
  if (code === 'hi') {
    made.weekday[0]!.push('इतवार')
    made.weekday[4]!.push('गुरूवार', 'बृहस्पतिवार', 'वीरवार')
  }
  if (code === 'kn') made.weekday[0]!.push('ರವಿವಾರ', 'ಆದಿತ್ಯವಾರ')
  if (code === 'zh') made.weekday = [...'日一二三四五六'].map((d) => [`星期${d}`, `周${d}`, `週${d}`, `礼拜${d}`]).map((w, i) => (i ? w : [...w, '星期天', '周天']))
  known.set(code, made)
  return made
}

const WHOLE = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]/u
/** Endings change a word, so its beginning decides when loose */
export const mentions = (text: string, forms: string[], loose: boolean): boolean => {
  const words = allWords(text)
  return forms.some((form) => {
    const f = form.toLowerCase()
    if (WHOLE.test(f)) return text.includes(f)
    const first = f.split(/[\s-]/)[0]!
    if (loose) return words.some((w) => w.startsWith(first.length > 5 ? first.slice(0, -2) : first.length > 3 ? first.slice(0, -1) : first))
    // Indian languages add endings: ಗುರುವಾರದೊಳಗೆ is "by Thursday".
    return words.some((w) => w === first || w === `${first}s` || (/[^\p{Script=Latin}\p{M}]/u.test(first) && w.startsWith(first)))
  })
}
const daysIn = (text: string, code: string): number[] => calendar(code).weekday.flatMap((forms, i) => (mentions(text, forms, false) ? [i] : []))

/** Words for days counted from today. The first one is what the model is told to write. */
const RELATIVE: Record<string, Record<string, string[]>> = {
  en: { today: ['today', 'tonight'], tomorrow: ['tomorrow'], yesterday: ['yesterday'], nextWeek: ['next week'], nextMonth: ['next month'] },
  hi: { today: ['आज'], tomorrow: ['कल'], yesterday: ['कल'], nextWeek: ['अगले हफ़्ते', 'अगले सप्ताह', 'अगला हफ़्ता', 'अगला सप्ताह'], nextMonth: ['अगले महीने', 'अगले माह', 'अगला महीना'] },
  kn: { today: ['ಇಂದು', 'ಇಂದಿನ', 'ಇವತ್ತ', 'ಈ ದಿನ'], tomorrow: ['ನಾಳೆ'], yesterday: ['ನಿನ್ನೆ'], nextWeek: ['ಮುಂದಿನ ವಾರ', 'ಮುಂದಿನವಾರ'], nextMonth: ['ಮುಂದಿನ ತಿಂಗಳ'] },
  mr: { today: ['आज'], tomorrow: ['उद्या'], yesterday: ['काल'], nextWeek: ['पुढच्या आठवड', 'पुढील आठवड'], nextMonth: ['पुढच्या महिन', 'पुढील महिन'] },
  ta: { today: ['இன்று', 'இன்றைக்கு', 'இன்றைய', 'இன்னைக்கு'], tomorrow: ['நாளை'], yesterday: ['நேற்று'], nextWeek: ['அடுத்த வார'], nextMonth: ['அடுத்த மாத'] },
  te: { today: ['ఈరోజు', 'ఈ రోజు', 'నేడు', 'ఇవాళ'], tomorrow: ['రేపు', 'రేపటి'], yesterday: ['నిన్న'], nextWeek: ['వచ్చే వార', 'తదుపరి వార', 'తర్వాతి వార'], nextMonth: ['వచ్చే నెల', 'తదుపరి నెల'] },
  es: { today: ['hoy', 'esta noche'], tomorrow: ['mañana'], yesterday: ['ayer'], nextWeek: ['la próxima semana', 'próxima semana', 'semana que viene', 'semana próxima'], nextMonth: ['el próximo mes', 'próximo mes', 'mes que viene', 'mes próximo'] }
}
/** "Tonight" and "this morning" are said for today as well. */
const ALSO: Record<string, string> = { en: 'this morning|this afternoon|this evening|this day', es: 'esta mañana|esta tarde' }
/** The dot under some Hindi letters is often left out. */
const plain = (text: string): string => text.normalize('NFD').replace(/\u093c/g, '').normalize('NFC').toLowerCase()
const says = (text: string, forms: string[] | undefined): RegExpExecArray | null =>
  (forms?.length ? new RegExp(`(?<![\\p{L}\\p{M}])(?<!day after |antes de |pasado )(?:${forms.map(plain).join('|')})${/^[a-z]/.test(forms[0]!) ? '(?!\\p{L})' : ''}`, 'iu').exec(plain(text)) : null)

/** What a day in the source has to be called in the translation */
export function dayWords(source: string, from: string | undefined, to: string): { said: string; write: string }[] {
  if (!from || from === to) return []
  const days = daysIn(source, from).map((i) => {
    const said = calendar(from).weekday[i]!.find((f) => source.toLowerCase().includes(f.toLowerCase()))
    return { said: said ?? '', write: calendar(to).weekday[i]![0]! }
  })
  const [a, b] = [RELATIVE[from], RELATIVE[to]]
  // Hindi has one word for tomorrow and yesterday; only the sentence tells which.
  const others = a && b ? Object.keys(a).filter((k) => a[k]!.length && !(from === 'hi' && /yesterday|tomorrow/.test(k)) && says(source, a[k])).map((k) => ({ said: a[k]!.find((f) => plain(source).includes(plain(f))) ?? '', write: b[k]![0]! })) : []
  return [...days, ...others].filter((d) => d.said)
}

/** Days named in the translation but not in the source */
export function wrongDays(source: string, text: string, from: string | undefined, to: string): number[] {
  if (!from || from === to) return []
  return daysIn(text, to).filter((i) => !mentions(source, calendar(from).weekday[i]!, false))
}

/** In these languages all days take the same endings and articles, so one name can stand in for another. */
const ALIKE = new Set(['hi', 'mr', 'kn', 'te', 'ta', 'bn', 'gu', 'en', 'es', 'fr', 'de'])
/** Days in the order in which they are named */
const inOrder = (text: string, code: string): number[] =>
  daysIn(text, code).map((day) => ({ day, at: Math.min(...calendar(code).weekday[day]!.map((f) => text.toLowerCase().indexOf(f.toLowerCase())).filter((i) => i >= 0)) })).sort((a, b) => a.at - b.at).map((x) => x.day)
/** One day is missing and one was written that nobody said: only one thing can be meant, so the right name is put in. The days must then come in the same order as in the source. */
export function mendDay(source: string, text: string, from: string | undefined, to: string): string {
  if (!from || from === to || !ALIKE.has(to)) return text
  const [said, written] = [inOrder(source, from), inOrder(text, to)]
  const [missing, extra] = [said.filter((d) => !written.includes(d)), written.filter((d) => !said.includes(d))]
  if (missing.length !== 1 || extra.length !== 1 || written.map((d) => (d === extra[0] ? missing[0] : d)).join() !== said.join()) return text
  const forms = [...calendar(to).weekday[extra[0]!]!].sort((a, b) => b.length - a.length)
  return text.replace(new RegExp(forms.join('|'), 'giu'), calendar(to).weekday[missing[0]!]![0]!)
}

/** Null when every day of the source is there and no other */
export function dayDoubt(source: string, text: string, from: string, to: string): string | null {
  const [a, b] = [calendar(from), calendar(to)]
  if (a.weekday.some((w, i) => mentions(source, w, false) && !mentions(text, b.weekday[i]!, true))) return 'The day of the week may be missing or different.'
  if (wrongDays(source, text, from, to).length) return 'A day of the week was not said.'
  const [r, s] = [RELATIVE[from], RELATIVE[to]]
  if (r && s) {
    const has = (k: string): boolean => !!says(text, [...s[k]!, ...(k === 'today' ? ALSO[to]?.split('|') ?? [] : [])])
    const missing = Object.keys(r).find((k) => says(source, r[k]) && !(from === 'hi' && /yesterday|tomorrow/.test(k) ? has('yesterday') || has('tomorrow') : has(k)))
    if (missing) return `“${says(source, r[missing])![0]}” may be missing or different.`
  }
  return null
}
