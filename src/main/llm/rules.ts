import type { DictationStyle } from '@shared/types'

/**
 * Tidies dictated text with plain rules. Instant, and always there.
 * The guiding idea: a rule fires only where it cannot change what was meant. When in doubt, the words stay as spoken.
 */
export function polishWithRules(raw: string, options: { style: DictationStyle; dictionary?: string[] }): string {
  const { style, dictionary = [] } = options
  let text = raw.replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').trim()
  if (!text) return ''
  if (style === 'verbatim') return spellDictionary(text, dictionary)
  // "um" and "er" are ordinary words in German and Portuguese, so the word rules are for English only.
  if (looksEnglish(text)) {
    text = removeFillers(text)
    text = removeRepeats(text)
    text = spokenPunctuation(text)
    text = applyCorrections(text)
    text = tidy(text)
    text = makeLists(text)
    if (style === 'formal') text = formalWords(text)
  }
  text = spellDictionary(tidy(text), dictionary)
  return finish(capitals(text), style)
}

const set = (words: string): Set<string> => new Set(words.split(/\s+/))
const lower = (s: string | undefined): string => (s ?? '').toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
const lastWords = (s: string, n: number): string[] => s.trim().split(/\s+/).slice(-n).map(lower)

const ENGLISH = set("the a an i i'm i'll you we he she it they is are was were be to of and in on at for that this with have has had do does did not but or so if can could will would should my your our me us them there what when how no yes please just let's it's don't about from by as all get got go")
const OTHER = set('ich nicht und der das ist ein eine wir sie mit auf für não uma que você para com está los las una pero por muy est les des une pas avec dans sur nous vous il elle di che non sono het een niet ik')

export function looksEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/[\p{L}'’]+/gu) ?? []
  const latin = words.filter((w) => /^[a-z'’]+$/.test(w)).length
  if (words.length && latin < words.length * 0.6) return false
  let english = 0
  let other = 0
  for (const w of words) {
    if (ENGLISH.has(w.replace('’', "'"))) english++
    else if (OTHER.has(w)) other++
  }
  return other <= english || (other === 1 && english > 0)
}

// ---------- Fillers ----------
const LEAD_WORDS = set('yes no yeah okay ok well hi hello hey sure right thanks')

function removeFillers(text: string): string {
  // "ER" and "UM" in capitals are abbreviations; "uh-huh" is an answer.
  const filler = '(?:[Uu]m+|[Uu]h+|[Uu]hm+|[Ee]rm+|er|Er(?=,)|[Hh]mm+|[Mm]mm+)'
  const one = new RegExp(`(^|[\\s,.!?;:—-]*)(?<![\\p{L}\\p{N}'’-])${filler}(?![\\p{L}\\p{N}'’-])(\\.{3}|…|[,.;—]*)`, 'gu')
  text = text.replace(one, (_all, before: string, after: string, at: number, whole: string) => {
    const mark = /[.!?;:]/.exec(before)?.[0]
    const line = before.includes('\n') ? '\n' : ' '
    if (mark) return before.replace(/[\s,—-]+$/, '') + line
    if (/^\.$/.test(after) && at > 0) return '. '
    if (before.includes(',') && LEAD_WORDS.has(lastWords(whole.slice(0, at), 1)[0]!)) return `,${line}`
    return at === 0 && !before ? '' : line
  })
  text = text.trim()
  // "you know" is a filler when it stands between pauses. "Do you know", "you know that" never match.
  text = text.replace(/, you know,? (?=\p{L})(?!(?:that|what|how|who|why|where|when|if|the|it|him|her|them)\b)/giu, (m, at: number, whole: string) =>
    /, $/.test(m) || LEAD_WORDS.has(lastWords(whole.slice(0, at), 1)[0]!) ? ' ' : m)
  text = text.replace(/,? you know,(?= )/gi, (m) => (m.startsWith(',') ? '' : m))
  text = text.replace(/, you know(?=[.!]|$)/gi, '')
  text = text.replace(/(^|[.!?] )You know, (?=\p{L})/gu, '$1')
  text = text.replace(/\b(was|is|it's|were|are) you know (?=(?:really|just|like|kind of|sort of|very|pretty|quite)\b)/gi, '$1 ')
  return text
}

// ---------- Repeats ----------
/** Words that people double on purpose, or that can stand twice in a correct sentence ("what it is is", "come in in time") */
const KEEP_DOUBLE = set('that had is in on it you her was do did very really so no yes yeah please bye ha far many much long more way big never ever always knock blah chop hush night win hey there now well okay ok go again too up out for his old deep same little thank hot good bad new high low extra super boo tut there pom choo wait stop help run one two three four five six seven eight nine ten zero oh double hundred thousand')
const FUNCTION = set("the a an i we he she they to of and but or so if my your our this with from can will would should could have has be as by i'm i'll we're we'll it's what when where they're at are were then because just")
const EMPHATIC = set('thank please no yes bye again over more on and by very really up down never wait')

function removeRepeats(text: string): string {
  // "w- we"
  text = text.replace(/(?<![\p{L}-])(\p{L}{1,4})[-–—] (?=\1)/giu, '')
  for (let size = 5; size >= 2; size--) {
    const phrase = new RegExp(`(?<![\\p{L}\\p{N}'’-])((?:[\\p{L}'’]+ ){${size - 1}}[\\p{L}'’]+)(?:,? \\1)+(?![\\p{L}\\p{N}'’-])`, 'giu')
    text = text.replace(phrase, (all, first: string) => {
      const words = first.toLowerCase().split(' ')
      if (words.some((w) => EMPHATIC.has(w)) || !words.some((w) => FUNCTION.has(w))) return all
      if (/^(i know|i see|you know|come on|oh my|i am|we are|so it|as it)$/.test(first.toLowerCase())) return all
      return first
    })
  }
  return text.replace(/(?<![\p{L}\p{N}'’-])([\p{L}'’]+)((?:,? \1)+)(?![\p{L}\p{N}'’-])/giu, (all, word: string, rest: string) => {
    const w = word.toLowerCase().replace('’', "'")
    if (KEEP_DOUBLE.has(w)) return all
    if (FUNCTION.has(w)) return word
    // Names ("Duran Duran") and pauses ("work, work, work") are kept.
    const same = rest.trim().split(' ').every((r) => r === word)
    return same && word === w && w.length > 2 && !rest.includes(',') && rest.trim().split(' ').length === 1 ? word : all
  })
}

// ---------- Spoken punctuation ----------
const DETERMINERS = set("a an the this that these those my your our his her its their another each every any one per some no which whose of brand whole entire with")
const PERIOD_KINDS = set('trial time grace notice waiting long short brief probation probationary holiday week weeks month months year years day days hour hours first last second third final same free transition cooling-off quiet busy festive summer winter lunch class school victorian edwardian medieval colonial classical romantic ice pay two-week three-month interim rest warranty payment election recovery missed late early')
const COMMA_VERBS = set('add insert remove use put missing extra oxford serial delete need forgot')

function spokenPunctuation(text: string): string {
  const prev = (whole: string, at: number, n = 1): string[] => lastWords(whole.slice(0, at), n)

  // Lines first, because they end sentences.
  text = text.replace(/[,;]?(^|\s*)\b(new|next) (line|paragraph)\b[.,;:!]*(?:\s+|$)/gi, (all, _space, adjective: string, what: string, at: number, whole: string) => {
    const before = prev(whole, at)[0] ?? ''
    const next = lower(whole.slice(at + all.length).split(/\s/)[0])
    if (DETERMINERS.has(before) || /'s$|’s$/.test(before)) return all
    if (/^(of|in|item|items|manager|managers|for|up|is|was|has|and|or|to|from|by|about|break|breaks|height)$/.test(next)) return all
    // "Next line" is too common in normal speech unless there is a pause around it.
    if (adjective.toLowerCase() === 'next' && !(/^[,;]/.test(all) || at === 0 || /[.!?]$/.test(whole.slice(0, at).trim()))) return all
    return what.toLowerCase() === 'line' ? '\n' : '\n\n'
  })

  // Pairs only
  text = text.replace(/\b(?:open|begin) quotes?\b,? (.+?),? \b(?:close|end) quotes?\b/gi, '“$1”')
  text = text.replace(/\bquote,? ([^“”\n]+?),? unquote\b/gi, '“$1”')
  text = text.replace(/\bopen (?:bracket|parenthes[ie]s|paren)s?\b,? (.+?),? \bclose (?:bracket|parenthes[ie]s|paren)s?\b/gi, '($1)')

  const marks = (text.match(/\b(comma|full stop|question mark|exclamation (?:mark|point)|semicolon|period)\b/gi) ?? []).length + (text.includes('\n') ? 1 : 0)
  text = text.replace(/[,.]?(\s*)\b(comma|full stop|period|question mark|exclamation (?:mark|point)|semicolon|colon)\b([.,?!]*)(?=\s|$)/gi, (all, _s, name: string, _after: string, at: number, whole: string) => {
    if (!whole.slice(0, at).trim()) return all
    const [before] = prev(whole, at)
    const rest = whole.slice(at + all.length)
    const next = lower(rest.trim().split(/\s/)[0])
    const kind = name.toLowerCase()
    if (DETERMINERS.has(before!) || /'s$|’s$/.test(before!)) return all
    if (/^(big|huge|giant|real|small|single|double)$/.test(before!)) return all
    if (kind === 'comma') {
      if (COMMA_VERBS.has(before!) || /^(splice|splices|separated|delimited|between|here|before|after|key|and)$/.test(next)) return all
      return ','
    }
    if (kind === 'colon') {
      if (marks === 0 && !/^\s*\n|^\s*\p{Lu}/u.test(rest)) return all
      if (!next || /^(cancer|surgery|polyps?|health|cleanse|screening|and|is|was|problems?)$/.test(next)) return all
      return ':'
    }
    if (kind === 'semicolon') return next ? ';' : all
    if (kind === 'period') {
      if (PERIOD_KINDS.has(before!) || /ing$/.test(before!) || /^\d+$/.test(before!)) return all
      if (rest.trim() && !/^\s*(\n|\p{Lu})/u.test(rest) && marks < 2) return all
      if (/^(of|is|was|in|for|between|ends?|starts?|drama|piece|furniture|before|after|when|from|and)$/.test(next)) return all
      if (marks < 2 && prev(whole, at, 3).some((w) => DETERMINERS.has(w) || w === 'during')) return all
      return '.'
    }
    if (kind === 'full stop') return /^(at|to|before|after)$/.test(next) || /^(came|come|to|screeched)$/.test(before!) ? all : '.'
    if (kind === 'question mark') return '?'
    return '!'
  })
  return text
}

// ---------- Self-corrections ----------
const NUMBER_WORD = '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine|thirty|fifteen|hundred|thousand|million))?'
const NUMBER = `(?:[$€£₹]?\\d+(?:,\\d{3})*(?:[.:]\\d+)?(?:%| percent)?|${NUMBER_WORD})(?: ?(?:[ap]\\.?m\\b\\.?|o'clock))?`
const DAY = '(?:(?:next |this )?(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|today|tomorrow|tonight|next week|next month)'
const MONTH = '(?:January|February|March|April|May|June|July|August|September|October|November|December)(?: \\d{1,2}(?:st|nd|rd|th)?)?'
const NAME = '\\p{Lu}[\\p{L}’\']+(?: \\p{Lu}[\\p{L}’\']+)?'
/** A clear "I said that wrong" */
const STRONG = "(?:no,? wait|wait,? no|oh wait|no,? sorry|sorry,? no|sorry,? I mean|no,? I mean|I mean|I meant|or rather|make that|scratch that|strike that|no,? actually|actually,? no)"
const VERB_NEXT = /^\s*(is|are|was|were|have|has|had|would|will|can|might|could|should|did|do|does|came|dropped|left|went|said|seems?|failed|broke|of (them|those|these|which|the|us))\b/i
const TIME_BEFORE = /\b(at|by|around|before|after|until|till|from|since)$/i
const TIME_NEXT = /^\s*($|[.,;!?\n]|(on|in|at|for|tomorrow|today|tonight|and|but|so|because|with|to|if|works?|would|please|instead|or|then|(mon|tues|wednes|thurs|fri|satur|sun)day)\b)/i

function applyCorrections(text: string): string {
  for (const [value, kind] of [[NUMBER, 'number'], [DAY, 'day'], [MONTH, 'month']] as const) {
    const cue = `(?:,? ${STRONG},?|,? actually,?|, no,?|,? sorry,?|, or,? actually,?|\\. (?:No,? wait|Wait,? no|Scratch that|Actually|Sorry|No)[,.]?)`
    const re = new RegExp(`(?<![\\p{L}\\p{N}$€£₹.:-])(${value})( [\\p{Ll}]+)?${cue} (?:(at|on|by|in|to) )?(${value})(?![\\p{N}]|[\\p{L}]|[.:]\\d)`, 'giu')
    // Twice, for "at 2, actually 3, no wait, 4"
    for (let round = 0; round < 3; round++) {
      const before = text
      text = text.replace(re, (all, a: string, noun: string | undefined, preposition: string | undefined, b: string, at: number, whole: string) => {
        const head = whole.slice(0, at).trimEnd()
        const tail = whole.slice(at + all.length)
        if (VERB_NEXT.test(tail)) return all
        if (preposition && !new RegExp(`\\b${preposition}$`, 'i').test(head)) return all
        if (noun) {
          // "10 people, actually 12 people": only when the same noun comes again
          return tail.toLowerCase().startsWith(noun.toLowerCase()) && !/^\p{L}/u.test(tail.slice(noun.length)) ? b : all
        }
        if (kind === 'number') {
          if (isYear(a) !== isYear(b)) return all
          if (/^[$€£₹]/.test(b) && !/^[$€£₹]/.test(a)) return all
          const half = / ?([ap]\.?m\b\.?|o'clock)$/i
          const timeLike = half.test(a) || TIME_BEFORE.test(head)
          if (timeLike && !half.test(b) && !TIME_NEXT.test(tail)) return all
          const symbol = /^[$€£₹]/.exec(a)?.[0]
          const percent = /(%| percent)$/i.exec(a)?.[0]
          if (percent && !/(%| percent)$/i.test(b)) b += percent
          if (symbol && !/^[$€£₹]/.test(b) && /^\d/.test(b)) b = symbol + b
          if (half.test(a) && !half.test(b)) b += half.exec(a)![0]
        }
        return b
      })
      if (text === before) break
    }
  }
  text = text.replace(new RegExp(`(${NAME}),? ${STRONG.replace(/\(\?:/, '(?:sorry|')},? (?:(to|with|for|from|by) )?(${NAME})(?![\\p{L}])`, 'gu'), (all, a: string, preposition: string | undefined, b: string, at: number, whole: string) => {
    if (preposition && !new RegExp(`\\b${preposition} $`, 'i').test(whole.slice(0, at))) return all
    if (/^(I|I'm|I'll|I’m|I’ll|We|The|It|You|He|She|They|This|That|Send|Let|No|Yes)\b/.test(b) || /^(I|No|Yes|Yeah|Oh|Okay|Well)$/.test(a)) return all
    return b
  })

  return restartedClauses(text)
}

const isYear = (s: string): boolean => /^(19|20)\d\d$/.test(s)

/** "send it to Bob, no wait, send it to Alice" and "scratch that" */
function restartedClauses(text: string): string {
  const cue = /[,.]?\s*(?<![\p{L}'’])(no,? wait|wait,? no|scratch that|strike that)(?![\p{L}'’])([,.!]*)\s*/giu
  let from = 0
  for (;;) {
    cue.lastIndex = from
    const m = cue.exec(text)
    if (!m) return text
    from = m.index + m[0].length
    const before = text.slice(0, m.index)
    const after = text.slice(from)
    const erase = /that$/i.test(m[1]!)
    const previous = lastWords(before, 1)[0] ?? ''
    const next = lower(after.split(/\s/)[0])
    const paused = /^[,.]/.test(m[0]) || m[2] !== ''
    if (erase) {
      if (!paused && /^(itch|itches|off|from|out|surface|one|part|line|item|paint|and|or|with|when|because|list|idea|car)$/.test(next)) continue
      if (/^(to|don't|don’t|not|never|you|can|could|should|would|will|let's|let’s|must|i|we|they|cat|dog|please|did|didn't|and|just)$/.test(previous)) continue
    } else {
      if (/^(time|times|list|lists|for|until|till|staff|period|is|at|here)$/.test(next) && !paused) continue
      if (/^(is|was|there's|there’s|has|have|with|had|said|say|says|a|the|be|almost|virtually|practically)$/.test(previous) && !/^[,.]/.test(m[0])) continue
    }
    // Where the sentence before the cue begins. "Send it Monday. Scratch that." counts back past the full stop.
    const body = before.replace(/[\s,.!?;]+$/, '')
    const start = Math.max(body.lastIndexOf('. '), body.lastIndexOf('! '), body.lastIndexOf('? '), body.lastIndexOf('\n') - 1) + 1
    const offset = start > 0 ? start + 1 : 0
    const sentence = body.slice(offset)
    const cut = repeatedStart(sentence, after)
    if (cut !== null) text = body.slice(0, offset + cut) + matchCase(after, sentence.slice(cut))
    else if (erase) text = body.slice(0, offset) + (offset === 0 || /\s$/.test(body.slice(0, offset)) ? '' : ' ') + upperFirst(after)
    else continue
    from = Math.min(from, offset)
    if (!after.trim()) return text.trim()
  }
}

/** Finds the last place in `sentence` that starts with the same words as `after` does. */
function repeatedStart(sentence: string, after: string): number | null {
  const words = [...sentence.matchAll(/[\p{L}\p{N}'’]+/gu)]
  const next = [...after.matchAll(/[\p{L}\p{N}'’]+/gu)].slice(0, 2).map((w) => w[0].toLowerCase())
  if (!next.length) return null
  for (const size of [2, 1]) {
    if (next.length < size) continue
    for (let i = words.length - size; i >= Math.max(0, words.length - 10); i--) {
      if (next.slice(0, size).every((w, k) => words[i + k]![0].toLowerCase() === w)) return words[i]!.index
    }
  }
  return null
}

const matchCase = (after: string, model: string): string => (/^\p{Lu}/u.test(model) ? upperFirst(after) : /^(I\b|I['’])/.test(after) ? after : after.replace(/^\p{Lu}(?=\p{Ll}+\b)/u, (c) => c.toLowerCase()))
const upperFirst = (s: string): string => s.replace(/^\s*\p{Ll}/u, (c) => c.toUpperCase())

// ---------- Lists ----------
const ORDINALS = [['first', 'firstly', 'first of all'], ['second', 'secondly'], ['third', 'thirdly'], ['fourth', 'fourthly'], ['fifth'], ['sixth'], ['seventh'], ['eighth'], ['ninth'], ['tenth']]
const CARDINALS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const NOT_AN_ITEM = /^(time|times|of|thing|things|place|half|quarter|week|day|month|year|half|one|person|step|floor|class|name|draft|version|round|phase|part|was|is|are|were|came|priority|choice|attempt|half|part|to|or|and|in|reason|meeting|call|page|point|option|question|item|hand|party|largest|biggest|best|most|\d)\b/i

interface Marker { at: number; end: number }

function makeLists(text: string): string {
  return text.split('\n\n').map((part) => (part.includes('\n') ? part : listIn(part))).join('\n\n')
}

function listIn(text: string): string {
  const bullets = [...text.matchAll(/(?:^|[,.:;]?\s+)(?:and )?bullet point\b[,:.]?\s*/gi)].map((m) => ({ at: m.index, end: m.index + m[0].length }))
  if (bullets.length >= 2 && !/\b(a|the|this|that|each|every|last|first)$/i.test(text.slice(0, bullets[0]!.at))) return build(text, bullets, () => '- ')

  const styles: { words: (n: number) => string[] | undefined; least: number; comma: boolean }[] = [
    { words: (n) => CARDINALS[n] ? [`number ${CARDINALS[n]}`, `number ${n + 1}`] : undefined, least: 2, comma: false },
    { words: (n) => ORDINALS[n], least: 3, comma: false },
    { words: (n) => ORDINALS[n], least: 2, comma: true },
    { words: (n) => CARDINALS[n] ? [CARDINALS[n]!, `${n + 1}`] : undefined, least: 3, comma: true }
  ]
  for (const style of styles) {
    const found: Marker[] = []
    let from = 0
    for (let n = 0; ; n++) {
      const words = style.words(n)
      if (!words) break
      const marker = findMarker(text, words, from, style.comma)
      if (!marker) break
      found.push(marker)
      from = marker.end
    }
    if (found.length < style.least) continue
    const items = found.map((m, i) => text.slice(m.end, found[i + 1]?.at ?? text.length).trim())
    if (items.every((item) => /\p{L}/u.test(item))) return build(text, found, (i) => `${i + 1}. `)
  }
  return text
}

function findMarker(text: string, words: string[], from: number, comma: boolean): Marker | null {
  const options = [...words].sort((a, b) => b.length - a.length).join('|')
  const re = new RegExp(`(?:^|[,.;:!?]?\\s+)(?:and |then |and then )?(?<![\\p{L}\\p{N}-])(?:${options})(?![\\p{L}\\p{N}-])(,|:|\\.(?=\\s))?\\s*`, 'giu')
  re.lastIndex = from
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = m.index + m[0].length
    const paused = m[1] !== undefined
    const clauseStart = m.index === 0 || /^[,.;:!?]/.test(m[0]) || /^\s+(and|then)/i.test(m[0])
    const before = lastWords(text.slice(0, m.index), 1)[0] ?? ''
    if (comma && !(paused && clauseStart)) continue
    if (DETERMINERS.has(before) && !clauseStart) continue
    if (/^(at|in|on|came|come|finished|be|is|was|go|goes|went)$/.test(before) && !clauseStart) continue
    if (!paused && NOT_AN_ITEM.test(text.slice(end))) continue
    return { at: m.index, end }
  }
  return null
}

function build(text: string, markers: Marker[], label: (i: number) => string): string {
  let intro = text.slice(0, markers[0]!.at).trim().replace(/[,;]$/, '')
  if (intro && !/[.!?:]$/.test(intro)) intro += ':'
  let rest = ''
  const items = markers.map((m, i) => {
    let item = text.slice(m.end, markers[i + 1]?.at ?? text.length).trim()
    if (i === markers.length - 1) {
      // What follows the last item's sentence is ordinary text again.
      const stop = /[.!?]\s+(?=\p{Lu})/u.exec(item)
      if (stop) {
        rest = item.slice(stop.index + stop[0].length)
        item = item.slice(0, stop.index + 1)
      }
    }
    item = item.replace(/[\s,;]*(\band( then)?)?[\s,;]*$/i, '')
    // One short sentence needs no full stop in a list.
    if (!/[.!?]\s/.test(item)) item = item.replace(/\.$/, '')
    return label(i) + upperFirst(item)
  })
  return [intro, ...items].filter(Boolean).join('\n') + (rest ? `\n\n${rest}` : '')
}

// ---------- Dictionary ----------
/** Names that are also everyday words: only the person's own capitals can tell them apart. */
const EVERYDAY = set('will mark bill may rose grace hope joy art frank jack grant chase drew pat rob sue dean miles apple slack notion linear teams word excel meet zoom target gap visa ford shell delta oracle signal square stripe arc cursor go swift rust march august june april chat home numbers pages outlook access edge windows office drive docs sheets slides june summer dawn faith harry nick ray gene max')

export function spellDictionary(text: string, dictionary: string[]): string {
  // Longest first, so that "Asha Verma" wins over "Asha"
  for (const entry of [...new Set(dictionary.map((d) => d.trim()).filter(Boolean))].sort((a, b) => b.length - a.length)) {
    if (EVERYDAY.has(entry.toLowerCase())) continue
    const parts = [...entry.replace(/[\s\-‐]+/g, '')].map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))
    if (parts.length < 2) continue
    // "git hub" and "Git-Hub" both become "GitHub". Short entries must match without gaps.
    const gap = parts.length >= 5 ? '[ -]?' : ''
    const body = gap ? parts.join(gap) : entry.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/[\s-]+/g, '[ -]?')
    const re = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}@/._-])${body}(?![\\p{L}\\p{N}\\p{M}@/_-]|\\.\\p{L})`, 'giu')
    text = text.replace(re, (found) => {
      // At most two gaps, so that spelled-out letters or odd word breaks are left alone
      const gaps = (found.match(/[ -]/g) ?? []).length - (entry.match(/[ -]/g) ?? []).length
      return gaps > 2 ? found : entry
    })
  }
  return text
}

// ---------- Style ----------
const FORMAL: [RegExp, string][] = [
  [/\bgonna\b/gi, 'going to'], [/\bwanna\b/gi, 'want to'], [/\bgotta\b/gi, 'have to'], [/\bkinda\b/gi, 'somewhat'], [/\b(?:yeah|yep|yup)\b/gi, 'yes'],
  [/\bwon['’]t\b(?! (?:you|we|i|he|she|it|they)\b)/gi, 'will not'],
  [/\bcan['’]t\b(?! (?:you|we|i|he|she|it|they)\b)/gi, 'cannot'],
  [/\b(do|does|did|is|are|was|were|has|have|had|would|should|could)n['’]t\b(?! (?:you|we|i|he|she|it|they)\b)/gi, '$1 not'],
  [/\bI['’]m\b/gi, 'I am'], [/\b(you|we|they)['’]re\b/gi, '$1 are'], [/\b(I|you|we|they)['’]ve\b/gi, '$1 have'],
  [/\b(I|you|we|he|she|it|they)['’]ll\b/gi, '$1 will'], [/\blet['’]s\b/gi, 'let us']
]

function formalWords(text: string): string {
  // "I've got to" -> "I have to"
  text = text.replace(/\b(I|you|we|they)['’]ve gotta\b/gi, '$1 have to')
  for (const [re, to] of FORMAL) {
    text = text.replace(re, (found, ...groups) => {
      const out = to.replace('$1', typeof groups[0] === 'string' ? groups[0] : '')
      return /^\p{Lu}/u.test(found) ? upperFirst(out) : out
    })
  }
  return text
}

function tidy(text: string): string {
  return text
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ +([,.;:!?…)”])/g, '$1')
    .replace(/([(“]) +/g, '$1')
    .replace(/,(?:\s*,)+/g, ',')
    .replace(/,([.!?;:])/g, '$1')
    .replace(/([!?;:]),/g, '$1')
    .replace(/([.!?])\.(?!\.)(?<!\.\.\.)/g, '$1')
    .replace(/ *\n */g, '\n')
    .replace(/(^|\n)[,;.] */g, '$1')
    .replace(/[,;]$/, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function capitals(text: string): string {
  return text
    .replace(/(?<![\p{L}\p{N}'’.@/_-])i(?=(?:['’](?:m|ll|ve|d))?(?![\p{L}\p{N}'’@/_.-]|['’]))/gu, 'I')
    .replace(/(?<![\p{L}\p{N}'’.@/_-])i(?=['’](?:m|ll|ve|d)\b|[.](?:\s|$))/gu, 'I')
    .replace(/(^|\n)((?:\d+\. |- )?["“(]?)(\p{Ll})(?![\p{L}\p{N}]*(?:\p{Lu}|[@/]|\.\p{L}))/gu, (_m, a: string, b: string, c: string) => a + b + c.toUpperCase())
    .replace(/(?<!\b(?:e\.g|i\.e|etc|vs|approx|[Mm]r|[Mm]rs|[Mm]s|[Dd]r|[Ss]t|[Aa]\.m|[Pp]\.m)|\.\.)([.!?]["”)]? )(\p{Ll})(?![\p{L}\p{N}]*(?:\p{Lu}|[@/]|\.\p{L}))/gu, (_m, a: string, b: string) => a + b.toUpperCase())
}

const QUESTION = /^(what|how|when|where|why|who|which)(?:['’]s| (?:is|are|was|were|do|does|did|can|could|should|would|will|have|has)) |^how (?:much|many|long|often) |^(can|could|would|will|do|does|did|are|is|have|has|should) (?:you|we|i|he|she|it|they|there|this|that|the) /i

function finish(text: string, style: DictationStyle): string {
  const last = text.split('\n').at(-1)!
  const words = last.split(/\s+/).filter(Boolean).length
  const isItem = /^(\d+\.|-) /.test(last)
  if (style === 'casual') {
    // A chat message of one sentence reads friendlier without its full stop.
    if (/^[^.!?\n]+\.$/.test(text)) return text.slice(0, -1)
    return text
  }
  if (isItem || !/[\p{L}\p{N}\p{M}%]$/u.test(text) || /\S*[@/]\S*$/.test(last)) return text
  // Two or three words are often a search or a field in a form, not a sentence.
  if (words < (style === 'formal' ? 4 : 5)) return text
  const sentence = last.split(/[.!?] /).at(-1)!
  const danda = /[\u0900-\u097F]$/u.test(text)
  return text + (QUESTION.test(sentence) && !/[,;]/.test(sentence) ? '?' : danda ? '।' : '.')
}
