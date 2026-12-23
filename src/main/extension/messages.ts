import type { BrowserCall } from '../context'

/** Everything the extension may ask for. Anything else is dropped. */
export type FromBrowser =
  | { type: 'call'; page: number; call: Omit<BrowserCall, 'page'> | null }
  | { type: 'speaking'; page: number; name: string; on: boolean }
  | { type: 'record' | 'stop' | 'open' | 'screen' | 'screenshot' }

export type ToBrowser =
  | { type: 'state'; recording: { seconds: number; paused: boolean } | null }
  | { type: 'error'; text: string }

const apps = ['meet', 'zoom', 'teams'] as const
const actions = ['record', 'stop', 'open', 'screen', 'screenshot'] as const

/** Names and titles come from a web page: one short line of plain text. */
const line = (v: unknown, length: number): string =>
  typeof v === 'string' ? v.slice(0, length * 4).replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, length).trim() : ''

export function parse(text: string): FromBrowser | null {
  let m: Record<string, unknown>
  try { m = JSON.parse(text) as Record<string, unknown> } catch { return null }
  if (typeof m !== 'object' || m === null) return null
  const action = actions.find((a) => a === m.type)
  if (action) return { type: action }
  const page = m.page
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 0) return null
  if (m.type === 'speaking') {
    const name = line(m.name, 60)
    return name && typeof m.on === 'boolean' ? { type: 'speaking', page, name, on: m.on } : null
  }
  if (m.type !== 'call') return null
  if (m.call === null) return { type: 'call', page, call: null }
  if (typeof m.call !== 'object') return null
  const { app, title, joined } = m.call as Record<string, unknown>
  const known = apps.find((a) => a === app)
  return known && typeof joined === 'boolean' ? { type: 'call', page, call: { app: known, title: line(title, 120) || undefined, joined } } : null
}
