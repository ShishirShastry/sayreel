import type { ActionItem, Highlight, Meeting, MeetingListItem, Segment, TranslatedLine, Word } from '@shared/types'

export const uid = (): string => crypto.randomUUID().slice(0, 12)

/** Electron wraps errors from the main process; keep only the sentence meant for people. */
export const message = (error: unknown): string =>
  String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']*': /, '').replace(/^\w*Error: /, '')

// ---------- Dates ----------
export interface Day { key: string; label: string; detail: string; items: MeetingListItem[] }

export function byDay(items: MeetingListItem[], now = new Date(), locale?: string): Day[] {
  const days = new Map<string, Day>()
  for (const item of [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const d = new Date(item.createdAt)
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    let day = days.get(key)
    if (!day) {
      const start = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
      const ago = Math.round((start(now) - start(d)) / 86_400_000)
      const date = d.toLocaleDateString(locale, { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) })
      const weekday = d.toLocaleDateString(locale, { weekday: 'long' })
      day = { key, label: ago === 0 ? 'Today' : ago === 1 ? 'Yesterday' : weekday, detail: date, items: [] }
      days.set(key, day)
    }
    day.items.push(item)
  }
  return [...days.values()]
}

export const lasting = (seconds: number): string => {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`
  const m = Math.round(seconds / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

export const appNames = { zoom: 'Zoom', meet: 'Google Meet', teams: 'Teams', slack: 'Slack', other: 'Call' } as const

// ---------- Transcript ----------
/** Index of the last segment that starts at or before t, or -1. Segments are in order of start. */
export function segmentAt(segments: Segment[], t: number): number {
  let lo = 0
  let hi = segments.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (segments[mid].start <= t) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

/** Where each word sits in the text, or null when the words don't match it. */
export function wordSpans(text: string, words: Word[] | undefined): [number, number][] | null {
  if (!words?.length) return null
  const spans: [number, number][] = []
  let at = 0
  for (const w of words) {
    const word = w.text.trim()
    if (!word) return null
    const from = text.indexOf(word, at)
    if (from < 0 || text.slice(at, from).trim()) return null
    at = from + word.length
    spans.push([from, at])
  }
  return text.slice(at).trim() ? null : spans
}

/** Gives corrected text its timings back: unchanged words keep theirs, changed ones share the time between them. */
export function retime(segment: Segment, text: string): Segment {
  const next = text.replace(/\s+/g, ' ').trim()
  const { words: old, ...rest } = segment
  if (!old?.length || !next) return { ...rest, text: next }
  const tokens = next.split(' ')
  const same = (a: Word | undefined, b: string | undefined): boolean => a !== undefined && a.text.trim() === b
  let head = 0
  while (head < Math.min(old.length, tokens.length) && same(old[head], tokens[head])) head++
  let tail = 0
  while (tail < Math.min(old.length, tokens.length) - head && same(old[old.length - 1 - tail], tokens[tokens.length - 1 - tail])) tail++
  const from = head < old.length - tail ? old[head].start : head ? old[head - 1].end : segment.start
  const to = head < old.length - tail ? old[old.length - 1 - tail].end : tail ? old[old.length - tail].start : segment.end
  const middle = tokens.slice(head, tokens.length - tail)
  const letters = middle.join('').length || 1
  let t = from
  const words = [
    ...old.slice(0, head),
    ...middle.map((w) => {
      const start = t
      t += ((to - from) * w.length) / letters
      return { text: w, start, end: t }
    }),
    ...old.slice(old.length - tail, old.length)
  ]
  return { ...rest, text: next, words }
}

export interface Match { row: number; from: number; to: number }
export function findAll(segments: Segment[], query: string): Match[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const out: Match[] = []
  segments.forEach((s, row) => {
    const text = s.text.toLowerCase()
    for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) out.push({ row, from: i, to: i + q.length })
  })
  return out
}

/** Live pieces may be new, or a better version of one already shown. */
export function mergeSegments(old: Segment[], incoming: Segment[]): Segment[] {
  if (!incoming.length) return old
  const byId = new Map(old.map((s) => [s.id, s]))
  for (const s of incoming) byId.set(s.id, s)
  return [...byId.values()].sort((a, b) => a.start - b.start)
}

export const speakerName = (speakers: Record<string, string>, key: string | undefined): string => {
  if (!key) return 'Unknown'
  const given = speakers[key]?.trim()
  if (given) return given
  const n = /^s(\d+)$/.exec(key)
  return key === 'me' ? 'Me' : key === 'them' ? 'Others' : n ? `Speaker ${n[1]}` : key
}

/** Everyone in the meeting: those with a name and those only heard. "me" comes first. */
export function speakerKeys(m: Pick<Meeting, 'speakers' | 'transcript'>): string[] {
  const keys = new Set(Object.keys(m.speakers))
  for (const s of m.transcript.segments) if (s.speaker) keys.add(s.speaker)
  return [...keys].sort((a, b) => (a === 'me' ? -1 : b === 'me' ? 1 : a.localeCompare(b, undefined, { numeric: true })))
}

export const newSpeakerKey = (keys: string[]): string => {
  let n = 1
  while (keys.includes(`s${n}`)) n++
  return `s${n}`
}

/** Stretches where nobody speaks, long enough to be worth jumping over. Only within the known length. */
export function silences(segments: Segment[], duration: number, longest = 1.2, keep = 0.25): [number, number][] {
  if (!segments.length) return []
  const out: [number, number][] = []
  let end = 0
  for (const s of segments) {
    if (s.start - end > longest) out.push([end === 0 ? 0 : end + keep, s.start - keep])
    end = Math.max(end, s.end)
  }
  if (duration - end > longest) out.push([end + keep, duration])
  return out
}

/** The stretch of time around a moment the person marked: what was just said, and the sentence going on. */
export const markAt = (elapsed: number): Highlight => ({ id: uid(), start: Math.max(0, elapsed - 20), end: elapsed + 5 })

// ---------- Lists with rows of unequal height ----------
export function offsets(count: number, height: (i: number) => number): Float64Array {
  const out = new Float64Array(count + 1)
  for (let i = 0; i < count; i++) out[i + 1] = out[i] + height(i)
  return out
}
export function visibleRange(tops: Float64Array, scroll: number, view: number, over = 400): [number, number] {
  const count = tops.length - 1
  const find = (y: number): number => {
    let lo = 0
    let hi = count
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (tops[mid + 1] <= y) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return count ? [find(scroll - over), Math.min(count, find(scroll + view + over) + 1)] : [0, 0]
}

// ---------- Levels ----------
/** Notices when a side has been silent for long. Feed it levels with the time in seconds. */
export class SilenceWatch {
  private last: number | null = null
  constructor(private after: number, private threshold = 0.012) {}
  feed(level: number, now: number): number {
    if (this.last === null || level > this.threshold) this.last = now
    const silent = now - this.last
    return silent >= this.after ? silent : 0
  }
  reset(): void { this.last = null }
}

/** The shown translation of a segment or an action. Null: none yet, or its words were corrected since. */
export function translationOf(m: Pick<Meeting, 'translations' | 'translateTo'>, x: { id: string; text: string }): TranslatedLine | null {
  const line = m.translateTo ? m.translations?.[m.translateTo]?.[x.id] : undefined
  return line?.of === x.text ? line : null
}

// ---------- Edits that survive a refresh ----------
export type Patch = Partial<Pick<Meeting, 'title' | 'notes' | 'speakers' | 'actions' | 'highlights' | 'summary' | 'transcript' | 'translateTo'>>
type Op = { key: string; apply: (m: Meeting) => Patch }

/**
 * Holds the stored meeting plus edits not stored yet. Edits are functions, so when the meeting changes
 * underneath (new transcript, new summary) they are applied again on top and nothing typed is lost.
 */
export class Draft {
  meeting: Meeting | null = null
  error: string | null = null
  loadError: string | null = null
  private stored: Meeting | null = null
  private pending: Op[] = []
  private sending: Op[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private flight: Promise<void> | null = null
  private epoch = 0
  private listeners = new Set<() => void>()

  constructor(
    readonly id: string,
    private io: { get: (id: string) => Promise<Meeting>; update: (id: string, patch: Patch) => Promise<Meeting> },
    private delay = 700
  ) {}

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  get dirty(): boolean { return this.pending.length + this.sending.length > 0 }

  private refresh(): void {
    let m = this.stored
    if (m) for (const op of [...this.sending, ...this.pending]) m = { ...m, ...op.apply(m) }
    this.meeting = m
    this.listeners.forEach((fn) => fn())
  }

  async load(): Promise<void> {
    const epoch = ++this.epoch
    try {
      const got = await this.io.get(this.id)
      // A save or a later load started meanwhile knows better than this answer.
      if (epoch !== this.epoch) return
      this.stored = got
      this.loadError = null
    } catch (error) {
      if (epoch !== this.epoch) return
      this.loadError = message(error)
    }
    this.refresh()
  }

  /** Take a meeting that main just returned */
  accept(m: Meeting): void {
    this.epoch++
    this.stored = m
    this.refresh()
  }

  /** key names the edited thing: a later edit with the same key replaces the earlier one. */
  edit(key: string, apply: (m: Meeting) => Patch): void {
    const i = this.pending.findIndex((op) => op.key === key)
    if (i >= 0) this.pending.splice(i, 1)
    this.pending.push({ key, apply })
    this.refresh()
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), this.delay)
  }

  /** Stores everything now. Resolves when stored, or when storing failed (see error). */
  async flush(): Promise<void> {
    clearTimeout(this.timer)
    if (this.flight) {
      await this.flight
      return this.error ? undefined : this.flush()
    }
    if (!this.pending.length || !this.stored) return
    this.sending = this.pending
    this.pending = []
    let m = this.stored
    const patch: Patch = {}
    for (const op of this.sending) {
      const part = op.apply(m)
      Object.assign(patch, part)
      m = { ...m, ...part }
    }
    this.flight = (async () => {
      try {
        const saved = await this.io.update(this.id, patch)
        this.epoch++
        this.stored = saved
        this.sending = []
        this.error = null
      } catch (error) {
        const newer = new Set(this.pending.map((op) => op.key))
        this.pending = [...this.sending.filter((op) => !newer.has(op.key)), ...this.pending]
        this.sending = []
        this.error = message(error)
        clearTimeout(this.timer)
        this.timer = setTimeout(() => void this.flush(), 5000)
      }
      this.flight = null
      this.refresh()
    })()
    return this.flight
  }

  stop(): void {
    clearTimeout(this.timer)
    this.epoch++
    this.pending = []
  }
}

const put = <T extends { id: string }>(list: T[], item: T): T[] =>
  list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item]

/** The new name also goes where the old one was written down: in the summary and beside the action items. */
function renamed(m: Meeting, key: string, name: string): Patch {
  const speakers = { ...m.speakers, [key]: name }
  const old = speakerName(m.speakers, key)
  // Two people with one name: nobody can tell who was meant.
  if (old === name || speakerKeys(m).some((k) => k !== key && speakerName(m.speakers, k) === old)) return { speakers }
  const safe = old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Names like "Speaker 1" mean one person wherever they are. "Me" or "Mark" may be a word, so only the label before a sentence changes.
  const where = /^Speaker \d+$/.test(old) ? new RegExp(`\\b${safe}\\b`, 'g') : new RegExp(`(?<=\\*\\*)${safe}(?=:?\\*\\*)`, 'g')
  return {
    speakers,
    ...(m.summary && { summary: { ...m.summary, markdown: m.summary.markdown.replace(where, () => name) } }),
    ...(m.actions.some((a) => a.owner === old) && { actions: m.actions.map((a) => (a.owner === old ? { ...a, owner: name } : a)) })
  }
}

export const edits = {
  title: (d: Draft, title: string) => d.edit('title', () => ({ title })),
  translateTo: (d: Draft, translateTo: string | null) => d.edit('translateTo', () => ({ translateTo })),
  notes: (d: Draft, notes: string) => d.edit('notes', () => ({ notes })),
  summary: (d: Draft, markdown: string) => d.edit('summary', (m) => (m.summary ? { summary: { ...m.summary, markdown } } : {})),
  action: (d: Draft, item: ActionItem) => d.edit(`action:${item.id}`, (m) => ({ actions: put(m.actions, item) })),
  removeAction: (d: Draft, id: string) => d.edit(`action:${id}`, (m) => ({ actions: m.actions.filter((a) => a.id !== id) })),
  restoreAction: (d: Draft, item: ActionItem, index: number) =>
    d.edit(`action:${item.id}`, (m) => ({ actions: m.actions.some((a) => a.id === item.id) ? put(m.actions, item) : m.actions.toSpliced(index, 0, item) })),
  highlight: (d: Draft, item: Highlight) =>
    d.edit(`highlight:${item.id}`, (m) => ({ highlights: put(m.highlights, item).sort((a, b) => a.start - b.start) })),
  removeHighlight: (d: Draft, id: string) => d.edit(`highlight:${id}`, (m) => ({ highlights: m.highlights.filter((h) => h.id !== id) })),
  rename: (d: Draft, key: string, name: string) => d.edit(`speaker:${key}`, (m) => renamed(m, key, name)),
  text: (d: Draft, id: string, text: string) =>
    d.edit(`text:${id}`, (m) => ({
      transcript: { ...m.transcript, segments: m.transcript.segments.map((s) => (s.id === id && s.text !== text ? retime(s, text) : s)) }
    })),
  reassign: (d: Draft, ids: string[], speaker: string) =>
    d.edit(`who:${ids.join()}`, (m) => ({
      transcript: { ...m.transcript, segments: m.transcript.segments.map((s) => (ids.includes(s.id) ? { ...s, speaker } : s)) }
    }))
}
