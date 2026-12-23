import type { ActionItem, AskAnswer, Meeting, Summary, SummaryTemplate } from '@shared/types'
import { allWords, keyWords, nameOf, passages, rank, sentences, type Sentence } from './passages'

/** Used when no text model is installed: picks what was said, never writes anything of its own. */

const VERB = '(?:send|share|write|call|email|check|fix|book|prepare|set|schedule|update|review|look|ask|talk|speak|follow|make|create|draft|finish|get|find|add|bring|build|clean|collect|confirm|contact|deliver|do|file|forward|handle|invite|move|order|organi[sz]e|pay|plan|post|print|put|reach|read|register|remind|remove|reply|report|run|sign|sort|submit|take|test|track|transfer|try|upload|work|circle|chase|arrange|complete|document|investigate|provide|publish|record|return|start|give|let|go|ping|message|present|research|order|buy|cancel|change|close|deploy|merge|release|ship|show|introduce|compile|estimate|gather)'
const DEADLINE = /\b(?:by|before|until|no later than) (?:the )?(?:end of (?:the )?(?:day|week|month|quarter|year)|next (?:week|month|\w+day)|tomorrow|tonight|noon|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:january|february|march|april|may|june|july|august|september|october|november|december)(?: \d+)?|the \d+(?:st|nd|rd|th)|\d{1,2}(?::\d\d)?(?: ?[ap]m)?\b)/i
const NOT_HERE = /\b(?:if i|if we|if you|if they|he said|she said|they said|would have|could have|should have|used to|wish)\b/i
const PROMISE = new RegExp(`\\b(?:I['’]ll|I will|I['’]m going to|I am going to|let me|I (?:need|have) to|I can)(?: also| just| then| definitely| probably)? (?=${VERB}\\b)`, 'i')
const REQUEST = new RegExp(`\\b(?:(?:can|could|would|will) you(?: please| also| just)*|please) (?=${VERB}\\b)`, 'i')
const SHARED = new RegExp(`\\b(?:we (?:need|have) to|we (?:should|must|will)|we['’]ll|let['’]s) (?=${VERB}\\b)`, 'i')
/** Said in passing, not a task */
const EMPTY = /^(?:let (?:you|me) (?:go|know if)|check if you can hear|try to explain|give (?:you )?an example|go (?:first|ahead|back|on|over|through)|start (?:with|by|off)|show you|take (?:a look|that|it) (?:now|as)|look at (?:this|that)|get (?:it|that|you|back)$|put it (?:this|that) way|do (?:it|that|this)[.!?]?$|try[.!?]?$|speak (?:up|louder)|repeat|move on|talk about|say|run through)/i

const upper = (s: string): string => s.replace(/^\p{Ll}/u, (c) => c.toUpperCase())
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function findActions(meeting: Meeting): ActionItem[] {
  const out: ActionItem[] = []
  const all = sentences(meeting.transcript.segments)
  const names = Object.values(meeting.speakers).filter((n) => /^\p{L}/u.test(n) && !/^(me|speaker \d+|others?)$/i.test(n))
  const callName = (name: string): string[] => [...new Set([name, name.split(' ')[0]!])]
  const keys = [...new Set(all.map((s) => s.speaker).filter(Boolean))]
  const add = (s: Sentence, text: string, owner?: string): void => {
    text = upper(text.replace(/,? (?:and|but|because|so) (?:then )?(?:i|we|you|he|she|they|it)\b.*$/i, '').trim().replace(/[\s,;:?.!]+$/, ''))
    if (allWords(text).length < 3) return
    const words = new Set(keyWords(text))
    // The same promise is often said twice.
    const same = out.find((a) => {
      const other = new Set(keyWords(a.text))
      const both = [...words].filter((w) => other.has(w)).length
      return both > 0 && both >= 0.75 * Math.max(words.size, other.size)
    })
    if (same) same.owner ??= owner
    else out.push({ id: crypto.randomUUID(), text, ...(owner ? { owner } : {}), done: false, at: s.at })
  }
  for (const s of all) {
    const me = nameOf(meeting, s.speaker)
    if (NOT_HERE.test(s.text)) continue
    let m = PROMISE.exec(s.text)
    if (m) {
      const task = s.text.slice(m.index + m[0].length)
      const firm = !/^(?:let me|I can)/i.test(m[0]) || DEADLINE.test(task)
      if (firm && !EMPTY.test(task)) {
        // "Send the deck by Friday" reads well; with "you" or "my" in it the speaker's own words are clearer.
        add(s, /\b(?:i|me|my|mine|you|your|we|us|our)\b/i.test(task) ? s.text.slice(m.index) : task, me)
        continue
      }
    }
    m = REQUEST.exec(s.text)
    if (m) {
      const task = s.text.slice(m.index + m[0].length)
      if (!EMPTY.test(task) && allWords(task).length > 1) {
        const called = names.find((n) => callName(n).some((c) => new RegExp(`(?:^|[,.] )(?:hey |so |and )?${escape(c)},? |, ${escape(c)}[?.!]?$`, 'iu').test(s.text)))
        const other = keys.length === 2 ? nameOf(meeting, keys.find((k) => k !== s.speaker)) : undefined
        add(s, task, called ?? other)
        continue
      }
    }
    const named = names.flatMap((n) => callName(n).map((c) => ({ n, m: new RegExp(`(?<!\\p{L})${escape(c)} (?:will|is going to|needs to|has to|should) (?=${VERB}\\b)`, 'iu').exec(s.text) }))).find((x) => x.m)
    if (named) {
      add(s, s.text.slice(named.m!.index + named.m![0].length), named.n)
      continue
    }
    m = SHARED.exec(s.text)
    if (m) {
      const task = s.text.slice(m.index + m[0].length)
      if (!EMPTY.test(task) && (DEADLINE.test(task) || /^we (?:need|have) to/i.test(m[0])) && !/\?$/.test(s.text)) add(s, task)
      continue
    }
    if (DEADLINE.test(s.text) && /\b(?:due|deadline|needs? to be|has to be|have to be|must be)\b/i.test(s.text) && !/\?$/.test(s.text)) add(s, s.text)
  }
  return out.slice(0, 30)
}

const DECISION = /\b(?:decided?|decision|agreed?|approved?|we(?:'ll| will) go with|settled|conclusion|the plan is)\b/i
const WEIGHTY = /\b(?:important|deadline|budget|risk|problem|issue|launch|goal|main|key|priority|because|result|next step|customer|cost|need)\b/i

export function keySentences(meeting: Meeting): Sentence[] {
  const all = sentences(meeting.transcript.segments)
  const docs = all.map((s) => new Set(keyWords(s.text)))
  const seen = new Map<string, number>()
  for (const d of docs) for (const w of d) seen.set(w, (seen.get(w) ?? 0) + 1)
  const scored = all.map((s, i) => {
    const words = docs[i]!
    const length = allWords(s.text).length
    // A word matters when the meeting comes back to it.
    let score = [...words].reduce((n, w) => n + Math.log(seen.get(w)!), 0) / Math.sqrt(words.size + 3)
    if (DECISION.test(s.text)) score += 1.5
    if (WEIGHTY.test(s.text)) score += 0.5
    if (/\d/.test(s.text)) score += 0.4
    if (/\?$/.test(s.text)) score -= 0.8
    if (length > 45) score *= 0.6
    return { s, i, score, usable: length >= 6 || (/[^\p{ASCII}]/u.test(s.text) && length >= 4) }
  }).filter((x) => x.usable)
  const count = Math.min(8, Math.max(3, Math.round(all.length * 0.12)))
  const chosen: typeof scored = []
  for (const x of scored.sort((a, b) => b.score - a.score || a.i - b.i)) {
    if (chosen.length >= count) break
    const mine = docs[x.i]!
    const repeats = chosen.some((c) => [...mine].filter((w) => docs[c.i]!.has(w)).length > 0.6 * Math.min(mine.size, docs[c.i]!.size))
    if (!repeats) chosen.push(x)
  }
  return chosen.sort((a, b) => a.i - b.i).map((x) => x.s)
}

export function basicSummary(meeting: Meeting, template: SummaryTemplate): { summary: Summary; actions: ActionItem[] } {
  const picked = keySentences(meeting)
  const line = (s: Sentence): string => {
    const name = nameOf(meeting, s.speaker)
    return `- ${name ? `**${name}:** ` : ''}${s.text}`
  }
  const markdown = picked.length ? `## Key sentences\n\n${picked.map(line).join('\n')}` : 'Too little was said to pick key sentences.'
  return { summary: { templateId: template.id, markdown, createdAt: new Date().toISOString(), source: 'basic' }, actions: findActions(meeting) }
}

export function basicAnswer(question: string, meetings: Meeting[]): AskAnswer {
  const found = rank(question, meetings.flatMap((m) => passages(m)))
  const best = found.filter((f) => f.score >= found[0]!.score * 0.35).slice(0, 5)
  if (!best.length) return { text: 'Nothing that was said matches the words of this question. Try other words.', citations: [] }
  return {
    text: best.length === 1 ? 'This passage matches your question best.' : 'These passages match your question best.',
    citations: best.map(({ item }) => {
      // From the sentence that matches best on
      const start = rank(question, item.sentences)[0]?.item ?? item.sentences[0]!
      const next = item.sentences[item.sentences.indexOf(start) + 1]
      return { meetingId: item.meetingId, at: start.at, quote: next && start.text.length + next.text.length < 280 ? `${start.text} ${next.text}` : start.text }
    })
  }
}
