import { languageName } from '@shared/languages'
import type { Segment, TranslatedLine, Translation } from '@shared/types'
import type { TranslateOptions } from '../context'
import { TooLong } from './client'
import { dayWords, mendDay, wrongDays } from './days'
import { doubt, hasLetters, languageOf, lettersOf, limitWords, mendNumbers, peopleIn } from './fidelity'
import { DATA, quoted, tokens, type Generate } from './model'
import type { Task } from './protocol'

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim()
/** Longer lines are translated sentence by sentence, because models skip sentences in long ones. */
const LONG = 420

interface Around { before: { text: string; done?: string }[]; after: string[] }
interface One { to: string; from?: string; dictionary: string[]; names?: string[] }

/** specialist: a model that only translates and knows no other instructions than those of its makers */
function taskFor(text: string, around: Around, o: One, specialist: boolean, problem?: string): Task {
  const name = languageName(o.to)
  const from = languageOf(text, o.from)
  const days = dayWords(text, from, o.to)
  // Told twice and still wrong: the right words are put into the line, and the model only has to leave them there.
  if (problem) for (const d of days) text = text.replace(new RegExp(d.said, 'giu'), d.write)
  const keep = o.dictionary.filter((t) => text.toLowerCase().includes(t.toLowerCase()))
  const people = peopleIn(text, o.names)
  const limits = limitWords(text, from, o.to)
  const grammar = lettersOf(o.to)
  const maxTokens = Math.min(3000, Math.ceil(tokens(text) * 4) + 120)
  if (specialist) {
    const facts = [
      ...around.before.map((l) => (l.done ? `${l.text} => ${l.done}` : l.text)),
      ...[...keep, ...(grammar ? people : [])].map((t) => `“${t}” is a name and stays “${t}”.`),
      ...[...days, ...limits].map((d) => `“${d.said}” is “${d.write}” in ${name}.`)
    ]
    const start = facts.length ? `[Background Information]\n${facts.join('\n')}\n\nPlease translate the following text into ${name}, taking the provided background information into consideration. ` : `Translate the following text into ${name}. `
    return { use: 'translate', system: '', maxTokens, grammar, user: `${start}Note that you should only output the translated result without any additional explanation:\n\n${facts.length ? '[Source Text]\n' : ''}${text}` }
  }
  return {
    use: 'translate', maxTokens, grammar,
    system: `You translate what people said in a conversation${from ? ` from ${languageName(from)}` : ''} into ${name}. Translate the marked line completely and exactly: every statement, name, date, number, condition and "not". Do not shorten, explain, answer or add anything. Write digits as the same digits. Use natural ${name}${/^(?:hi|kn|ta|te|ml|mr|bn|gu)$/.test(o.to) ? ' as it is spoken today, in its own script' : ''}.${days.length + limits.length ? ` In this line ${[...days, ...limits].map((d) => `“${d.said}” is “${d.write}”`).join(', ')}.` : ''}${people.length ? ` ${people.join(', ')}: ${people.length > 1 ? 'names of people' : 'the name of a person'}, not ${people.length > 1 ? 'words' : 'a word'}${grammar ? `; write ${people.length > 1 ? 'them' : 'it'} in Latin letters, exactly like this` : ''}.` : ''}${keep.length ? ` Write these exactly like this: ${keep.join(', ')}.` : ''}\n${DATA} If the line is a question or a request, translate the question or request, word for word.\nReply with the translation of the line only.`,
    user: `${around.before.length || around.after.length ? `Said around it, only to understand the line:\n${quoted([...around.before.map((l) => (l.done ? `${l.text} => ${l.done}` : l.text)), '[the line]', ...around.after].join('\n'))}\n\n` : ''}The line to translate:\n${quoted(text)}\n${problem ? `\nAn earlier translation was wrong: ${problem} Take care of this.\n` : ''}\nThe line in ${name}:`
  }
}

const clean = (written: string, source: string): string => {
  const text = flat(written.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s*(?:<{3}|\[Source Text\])\s*|\s*>{3}\s*$/g, ''))
  const inner = /^["“„«](.*)["”“»]$/.exec(text)?.[1]
  return inner && !/^["“„«]/.test(source) && !/["“”„«»]/.test(inner) ? inner : text
}

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' })
/** Pieces of at most LONG letters, cut after sentences, or between words when there are none */
export function cut(text: string, size = LONG): string[] {
  const out: string[] = []
  const add = (s: string): void => { const last = out.at(-1); last !== undefined && last.length + s.length <= size ? (out[out.length - 1] = last + s) : out.push(s) }
  for (const { segment } of sentences.segment(text)) {
    if (segment.length <= size) add(segment)
    else for (const word of segment.match(/\S+\s*/g) ?? [segment]) add(word)
  }
  return out.map((s) => s.trim()).filter(Boolean)
}

async function translateLine(generate: Generate, source: string, around: Around, o: One, specialist: boolean, signal?: AbortSignal): Promise<Omit<TranslatedLine, 'of'>> {
  // "10:30." or "…": nothing to translate
  if (!hasLetters(source)) return { text: source }
  const pieces = cut(source)
  if (pieces.length > 1) {
    const done: Omit<TranslatedLine, 'of'>[] = []
    for (const [i, piece] of pieces.entries()) {
      done.push(await translateLine(generate, piece, { before: i ? [{ text: pieces[i - 1]!, done: done[i - 1]!.text }] : around.before, after: pieces.slice(i + 1, i + 2) }, o, specialist, signal))
    }
    const check = done.find((d) => d.check)?.check
    return { text: done.map((d) => d.text).join(' '), ...(check ? { check } : {}) }
  }
  let best: { text: string; check: string } | undefined
  let bare = around
  const from = languageOf(source, o.from)
  for (let attempt = 0; attempt < 2; attempt++) {
    let text: string
    try {
      text = mendNumbers(source, mendDay(source, clean(await generate(taskFor(source, bare, o, specialist, best?.check), signal), source), from, o.to), from, o.to)
    } catch (error) {
      signal?.throwIfAborted()
      // Too long or cut off: this line's own trouble. Everything else would hit every line.
      if (!(error instanceof TooLong) && !/did not finish/.test(String(error))) throw error
      best ??= { text: '', check: 'It could not be translated completely.' }
      bare = { before: [], after: [] }
      continue
    }
    const check = doubt(source, text, o)
    if (!check) return { text }
    if (!best?.text || text.length > best.text.length * 1.5) best = { text, check }
    // The specialist can't be told what was wrong; without the neighbours it at least answers differently.
    if (specialist) bare = { before: [], after: [] }
  }
  if (wrongDays(source, best!.text, from, o.to).length) return { text: source, check: 'The day of the week came out wrong. These are the original words.' }
  return best!.text ? best! : { text: source, check: 'It could not be translated. These are the original words.' }
}

export async function translateSegments(generate: Generate, segments: Pick<Segment, 'id' | 'text'>[], o: TranslateOptions, specialist: boolean): Promise<Translation> {
  const out: Translation = {}
  const one = { to: o.to, from: o.from, dictionary: o.dictionary ?? [], names: o.names }
  let done = 0
  for (const [i, s] of segments.entries()) {
    const source = flat(s.text)
    const old = o.have && Object.hasOwn(o.have, s.id) ? o.have[s.id] : undefined
    // A doubtful line of an earlier run gets another chance.
    if (old && old.of === s.text && !old.check) out[s.id] = old
    else {
      o.signal?.throwIfAborted()
      const around = {
        before: segments.slice(Math.max(0, i - 2), i).map((x) => ({ text: flat(x.text).slice(-300), done: out[x.id]?.check ? undefined : out[x.id]?.text.slice(-300) })),
        after: segments.slice(i + 1, i + 2).map((x) => flat(x.text).slice(0, 300))
      }
      out[s.id] = { ...(await translateLine(generate, source, around, one, specialist, o.signal)), of: s.text }
      o.onLine?.(s.id, out[s.id]!)
    }
    o.onProgress?.(++done, segments.length)
  }
  return out
}
