import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Segment } from '@shared/types'
import { writeSafely } from './store'

/** Somebody talked, in seconds of the recording */
export interface Span { name: string; start: number; end: number }
const FILE = 'speaking.json'

/** Keeps who talked when, as the call page showed it. */
export class Speaking {
  private spans: Span[] = []
  private now = new Map<string, number>()

  constructor(private readonly folder: string) {}

  set(name: string, on: boolean, t: number): void {
    const start = this.now.get(name)
    if (on) {
      if (start === undefined && this.now.size < 100) this.now.set(name, t)
      return
    }
    if (start === undefined) return
    this.now.delete(name)
    if (t <= start || this.spans.length >= 20_000) return
    this.spans.push({ name, start, end: t })
    try {
      writeSafely(join(this.folder, FILE), JSON.stringify(this.spans))
    } catch (error) {
      console.error('Names could not be saved:', error)
    }
  }

  end(t: number): void {
    for (const name of [...this.now.keys()]) this.set(name, false, t)
  }
}

export function readSpeaking(folder: string): Span[] {
  try {
    const file = join(folder, FILE)
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Span[]) : []
  } catch {
    return []
  }
}

/** The name that was shown during most of what a voice said. A doubtful voice gets none. */
export function nameByPage(segments: Segment[], spans: Span[]): Record<string, string> {
  const names: Record<string, string> = {}
  for (const voice of new Set(segments.map((s) => s.speaker ?? ''))) {
    const said = segments.filter((s) => (s.speaker ?? '') === voice)
    const shown = new Map<string, number>()
    for (const s of said) for (const p of spans) {
      const both = Math.min(s.end, p.end) - Math.max(s.start, p.start)
      if (both > 0) shown.set(p.name, (shown.get(p.name) ?? 0) + both)
    }
    const [first, second] = [...shown].sort((a, b) => b[1] - a[1])
    const length = said.reduce((n, s) => n + s.end - s.start, 0)
    if (voice && first && first[1] >= Math.max(1, length * 0.4) && first[1] >= 1.5 * (second?.[1] ?? 0)) names[voice] = first[0]
  }
  return names
}
