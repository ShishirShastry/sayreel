import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Meeting, MeetingListItem } from '@shared/types'
import { plain } from './segments'

interface Entry {
  item: MeetingListItem
  /** Change time of meeting.json when this was read */
  mtime: number
}

const isId = (id: string): boolean => /^[\w-]{1,80}$/.test(id)

export function writeSafely(file: string, text: string): void {
  writeFileSync(`${file}.new`, text)
  renameSync(`${file}.new`, file)
}

function itemOf(m: Meeting): MeetingListItem {
  const lines = (m.summary?.markdown ?? '').split('\n').filter((l) => stripMarks(l))
  const summary = stripMarks(lines.find((l) => !/^\s*#/.test(l)) ?? lines[0] ?? '')
  const preview = summary || m.transcript.segments.slice(0, 4).map((s) => s.text).join(' ') || m.notes
  return {
    id: m.id, title: m.title, createdAt: m.createdAt, duration: m.duration, app: m.app, status: m.status, statusText: m.statusText,
    preview: preview.replace(/\s+/g, ' ').trim().slice(0, 200)
  }
}

export const stripMarks = (line: string): string =>
  line.replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+|>\s+)/, '').replace(/\*\*|__|`/g, '').trim()

const textOf = (m: Meeting): string =>
  [m.title, m.notes, m.summary?.markdown ?? '', ...m.actions.map((a) => a.text), ...Object.values(m.speakers), ...m.transcript.segments.map((s) => s.text),
    ...Object.values(m.translations ?? {}).flatMap((t) => Object.values(t).map((l) => l.text))].join('\n')

function lineWith(lines: string[], terms: string[]): string | undefined {
  const line = lines.find((l) => plain(l).includes(terms.join(' '))) ?? lines.find((l) => plain(l).includes(terms[0]))
  if (!line) return undefined
  const clean = stripMarks(line)
  const start = Math.max(0, plain(clean).indexOf(terms[0]) - 60)
  return `${start ? '…' : ''}${clean.slice(start, start + 200)}`
}

/** One folder per meeting. A small index makes the list quick; texts for searching are read on first use. */
export class MeetingStore {
  private entries = new Map<string, Entry>()
  private texts = new Map<string, string>()
  private recent = new Map<string, Meeting>()
  private indexFile: string
  private indexTimer: NodeJS.Timeout | undefined
  private filling: Promise<void> | undefined

  constructor(readonly root: string) {
    this.indexFile = join(root, 'index.json')
  }

  async load(): Promise<void> {
    let known: Record<string, Entry> = {}
    try {
      known = JSON.parse(readFileSync(this.indexFile, 'utf8')) as Record<string, Entry>
    } catch { /* none yet, or damaged: it is made again */ }
    const names = (await readdir(this.root, { withFileTypes: true })).filter((d) => d.isDirectory() && isId(d.name)).map((d) => d.name)
    await inParallel(names, 16, async (id) => {
      try {
        const mtime = (await stat(this.file(id))).mtimeMs
        if (known[id]?.mtime === mtime) this.entries.set(id, known[id])
        else {
          const m = JSON.parse(await readFile(this.file(id), 'utf8')) as Meeting
          this.entries.set(id, { item: itemOf(m), mtime })
        }
      } catch (error) {
        console.error(`Meeting ${id} could not be read:`, error)
      }
    })
    this.saveIndex()
  }

  folder(id: string): string {
    if (!isId(id)) throw new Error('No such meeting.')
    return join(this.root, id)
  }
  private file(id: string): string {
    return join(this.folder(id), 'meeting.json')
  }
  has(id: string): boolean {
    return this.entries.has(id)
  }
  ids(status?: Meeting['status']): string[] {
    return [...this.entries.values()].filter((e) => !status || e.item.status === status).map((e) => e.item.id)
  }

  create(first: Partial<Meeting>): Meeting {
    const m: Meeting = {
      id: randomUUID(), title: 'Meeting', createdAt: new Date().toISOString(), duration: 0, status: 'recording',
      speakers: {}, transcript: { segments: [] }, actions: [], highlights: [], notes: '', ...first
    }
    mkdirSync(this.folder(m.id), { recursive: true })
    this.save(m)
    return m
  }

  get(id: string): Meeting {
    const kept = this.recent.get(id)
    if (kept) return kept
    if (!existsSync(this.file(id))) throw new Error('This meeting is no longer there.')
    const m = JSON.parse(readFileSync(this.file(id), 'utf8')) as Meeting
    this.keep(m)
    return m
  }

  update(id: string, patch: Partial<Meeting>): Meeting {
    const m = { ...this.get(id), ...patch, id }
    this.save(m)
    return m
  }

  private keep(m: Meeting): void {
    this.recent.delete(m.id)
    this.recent.set(m.id, m)
    if (this.recent.size > 8) this.recent.delete(this.recent.keys().next().value!)
  }

  private save(m: Meeting): void {
    writeSafely(this.file(m.id), JSON.stringify(m))
    this.keep(m)
    this.entries.set(m.id, { item: itemOf(m), mtime: statSync(this.file(m.id)).mtimeMs })
    this.texts.set(m.id, plain(textOf(m)))
    clearTimeout(this.indexTimer)
    this.indexTimer = setTimeout(() => this.saveIndex(), 2000)
    this.indexTimer.unref?.()
  }

  saveIndex(): void {
    clearTimeout(this.indexTimer)
    try {
      writeSafely(this.indexFile, JSON.stringify(Object.fromEntries(this.entries)))
    } catch (error) {
      console.error('The list of meetings could not be saved:', error)
    }
  }

  forget(id: string): void {
    this.entries.delete(id)
    this.texts.delete(id)
    this.recent.delete(id)
    this.saveIndex()
  }

  /** Reads the texts that are not in memory yet */
  private async fill(): Promise<void> {
    while (this.filling) await this.filling
    const missing = [...this.entries.keys()].filter((id) => !this.texts.has(id))
    if (!missing.length) return
    this.filling = inParallel(missing, 16, async (id) => {
      try {
        const text = plain(textOf(JSON.parse(await readFile(this.file(id), 'utf8')) as Meeting))
        if (this.entries.has(id) && !this.texts.has(id)) this.texts.set(id, text)
      } catch {
        this.texts.set(id, '')
      }
    }).finally(() => (this.filling = undefined))
    await this.filling
  }

  async list(query = ''): Promise<MeetingListItem[]> {
    const newest = [...this.entries.values()].map((e) => e.item).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const terms = plain(query).split(/\s+/).filter(Boolean)
    if (!terms.length) return newest
    await this.fill()
    const found = newest.filter((item) => {
      const text = this.texts.get(item.id) ?? ''
      return terms.every((t) => text.includes(t))
    })
    // The rows on the first screens show the line in which the words appear.
    const lines = new Map<string, string>()
    await inParallel(found.slice(0, 40), 16, async ({ id }) => {
      const m = this.recent.get(id) ?? (JSON.parse(await readFile(this.file(id), 'utf8').catch(() => 'null')) as Meeting | null)
      const line = m && lineWith(textOf(m).split('\n').slice(1), terms)
      if (line) lines.set(id, line)
    })
    return found.map((item) => (lines.has(item.id) ? { ...item, preview: lines.get(item.id)! } : item))
  }

  /** Meetings that say most about a question, best first */
  async relevant(question: string, count: number): Promise<Meeting[]> {
    await this.fill()
    const terms = [...new Set(plain(question).match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
    const found = terms.map((t) => [...this.texts.values()].filter((x) => x.includes(t)).length)
    const total = this.texts.size
    const scored = [...this.entries.values()].map(({ item }) => {
      const text = this.texts.get(item.id) ?? ''
      let score = 0
      terms.forEach((t, i) => {
        if (!text.includes(t)) return
        // Rare words count for more than words that are in every meeting.
        const times = Math.min(20, text.split(t).length - 1)
        score += Math.log(1 + total / found[i]) * (1 + Math.log(times))
      })
      return { id: item.id, score, createdAt: item.createdAt }
    })
    scored.sort((a, b) => b.score - a.score || b.createdAt.localeCompare(a.createdAt))
    const out: Meeting[] = []
    for (const s of scored.slice(0, count)) {
      try { out.push(this.get(s.id)) } catch { /* removed meanwhile */ }
    }
    return out
  }
}

export async function inParallel<T>(list: T[], width: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(width, list.length) }, async () => {
    while (next < list.length) await fn(list[next++])
  }))
}

export const removeQuietly = (file: string): void => rmSync(file, { force: true })
