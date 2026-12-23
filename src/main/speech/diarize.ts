import type { Piece } from './text'

/** One voice print, length 1 */
export type Print = Float32Array

export interface Voice extends Piece {
  /** Print of the whole sentence; none when it is too short to tell */
  print?: Print
  /** Prints of short windows inside a long sentence, to find a change of voice in it */
  windows?: { at: number; print: Print }[]
}

export const WINDOW = 1.6
export const HOP = 0.8

const dot = (a: Print, b: Print): number => {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}
export const unit = (v: ArrayLike<number>): Print => {
  let sum = 0
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i]
  const length = Math.sqrt(sum) || 1
  return Float32Array.from(v, (x) => x / length)
}

interface Group {
  members: number[]
  seconds: number
}

/** Joins the most alike groups (average likeness of all pairs) until none is alike enough, or `count` are left. */
function group(prints: Print[], seconds: number[], alike: number, count?: number): Group[] {
  const n = prints.length
  const likeness = Array.from({ length: n }, () => new Float32Array(n))
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) likeness[i][j] = likeness[j][i] = dot(prints[i], prints[j])
  const groups: (Group | null)[] = prints.map((_, i) => ({ members: [i], seconds: seconds[i] }))
  const nearest = (i: number): number => {
    let best = -1
    for (let j = 0; j < n; j++) if (j !== i && groups[j] && (best < 0 || likeness[i][j] > likeness[i][best])) best = j
    return best
  }
  const near = prints.map((_, i) => nearest(i))
  let left = n
  while (left > (count ?? 1)) {
    let a = -1
    for (let i = 0; i < n; i++) if (groups[i] && near[i] >= 0 && (a < 0 || likeness[i][near[i]] > likeness[a][near[a]])) a = i
    if (a < 0) break
    const b = near[a]
    if (count === undefined && likeness[a][b] < alike) break
    const ga = groups[a]!
    const gb = groups[b]!
    const [na, nb] = [ga.members.length, gb.members.length]
    for (let j = 0; j < n; j++) {
      if (!groups[j] || j === a || j === b) continue
      likeness[a][j] = likeness[j][a] = (likeness[a][j] * na + likeness[b][j] * nb) / (na + nb)
    }
    groups[a] = { members: [...ga.members, ...gb.members], seconds: ga.seconds + gb.seconds }
    groups[b] = null
    left--
    near[a] = nearest(a)
    for (let j = 0; j < n; j++) if (groups[j] && j !== a && (near[j] === a || near[j] === b)) near[j] = nearest(j)
  }
  return groups.filter((g): g is Group => !!g)
}

const centre = (prints: Print[], g: Group): Print => {
  const sum = new Float32Array(prints[0].length)
  for (const i of g.members) for (let k = 0; k < sum.length; k++) sum[k] += prints[i][k]
  return unit(sum)
}

/**
 * Who says each sentence: "s1", "s2" and so on, in order of appearance. A sentence in which the voice changes is cut there.
 */
export function assignSpeakers(voices: Voice[], speakers?: number, alike = 0.55): (Piece & { speaker: string })[] {
  const length = (v: Piece): number => v.end - v.start
  // Longer sentences give surer prints. At most 700 of them, so that long meetings stay quick.
  let base = voices.filter((v) => v.print && length(v) >= 1.5)
  if (base.length < 2) base = voices.filter((v) => v.print)
  base = [...base].sort((a, b) => length(b) - length(a)).slice(0, 700).sort((a, b) => a.start - b.start)
  const prints = base.map((v) => v.print!)
  if (speakers === 1 || base.length < 2) return voices.map((v) => bare(v, 's1'))

  let groups = group(prints, base.map(length), alike, speakers)
  let centres = groups.map((g) => centre(prints, g))
  if (speakers === undefined) {
    // A small group is mostly a cough, a laugh or two people at once. It stays only when it is like nobody else.
    const total = groups.reduce((sum, g) => sum + g.seconds, 0)
    const keep = groups.map((g, i) => {
      if (g.seconds >= Math.max(5, total * 0.02)) return true
      const like = Math.max(...centres.map((c, j) => (i === j || groups[j].seconds < g.seconds ? -1 : dot(c, centres[i]))))
      return g.seconds >= 2 && like < 0.35
    })
    if (keep.some(Boolean)) {
      groups = groups.filter((_, i) => keep[i])
      centres = centres.filter((_, i) => keep[i])
    }
  }

  const pick = (print: Print): { who: number; lead: number } => {
    const scores = centres.map((c) => dot(c, print))
    let who = 0
    scores.forEach((s, i) => { if (s > scores[who]) who = i })
    return { who, lead: centres.length < 2 ? 1 : scores[who] - Math.max(...scores.filter((_, i) => i !== who)) }
  }

  const labels: (number | undefined)[] = voices.map((v) => {
    if (!v.print) return undefined
    const { who, lead } = pick(v.print)
    return length(v) < 1 && lead < 0.1 ? undefined : who
  })
  // What is too short to tell goes with the neighbour that is closer in time.
  voices.forEach((v, i) => {
    if (labels[i] !== undefined) return
    let before = i - 1
    while (before >= 0 && labels[before] === undefined) before--
    let after = i + 1
    while (after < voices.length && labels[after] === undefined) after++
    const toBefore = before >= 0 ? v.start - voices[before].end : Infinity
    const toAfter = after < voices.length ? voices[after].start - v.end : Infinity
    labels[i] = toBefore === Infinity && toAfter === Infinity ? 0 : labels[toBefore <= toAfter ? before : after]
  })

  const parts = voices.flatMap((v, i) => cutAtChanges(v, labels[i]!, pick))
  const names = new Map<number, string>()
  return parts.map(({ piece, who }) => {
    if (!names.has(who)) names.set(who, `s${names.size + 1}`)
    return bare(piece, names.get(who)!)
  })
}

const bare = (p: Piece, speaker: string): Piece & { speaker: string } => ({
  text: p.text, start: p.start, end: p.end, ...(p.words ? { words: p.words } : {}), speaker
})

function cutAtChanges(v: Voice, who: number, pick: (p: Print) => { who: number; lead: number }): { piece: Piece; who: number }[] {
  const windows = v.windows ?? []
  if (!v.words || windows.length < 4) return [{ piece: v, who }]
  const heard = windows.map((w) => {
    const p = pick(w.print)
    return p.lead > 0.12 ? p.who : who
  })
  // One window alone is not enough to believe in a change.
  for (let i = 0; i < heard.length; i++) {
    if (heard[i] !== heard[i - 1] && heard[i] !== heard[i + 1]) heard[i] = heard[i - 1] ?? heard[i + 1]
  }
  if (new Set(heard).size < 2) return [{ piece: v, who: heard[0] }]
  const cuts: { word: number; who: number }[] = [{ word: 0, who: heard[0] }]
  for (let i = 1; i < heard.length; i++) {
    if (heard[i] === heard[i - 1]) continue
    // The change is between the middles of the two windows; the longest pause near it is the likeliest place.
    const at = (windows[i - 1].at + windows[i].at + WINDOW) / 2
    let best = -1
    let bestScore = -Infinity
    for (let k = cuts.at(-1)!.word + 1; k < v.words.length; k++) {
      const score = Math.min(0.6, v.words[k].start - v.words[k - 1].end) * 2 - Math.abs(v.words[k].start - at)
      if (score > bestScore) [best, bestScore] = [k, score]
    }
    if (best > 0) cuts.push({ word: best, who: heard[i] })
  }
  return cuts.map((c, i) => {
    const words = v.words!.slice(c.word, cuts[i + 1]?.word)
    return { piece: { text: words.map((w) => w.text).join(' '), start: words[0].start, end: words.at(-1)!.end, words }, who: c.who }
  })
}
