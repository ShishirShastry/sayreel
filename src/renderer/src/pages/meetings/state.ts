import { useEffect, useState, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import type { Events } from '@shared/api'
import type { AskAnswer, Meeting, ModelInfo } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { go } from '@/lib/route'
import { toast } from '@/ui/overlays'
import { Draft, message, type Patch } from './logic'

// ---------- The open meeting ----------
const drafts = new Map<string, { draft: Draft; users: number }>()
const io = {
  get: (id: string) => invoke('meetings:get', id),
  update: (id: string, patch: Patch) => invoke('meetings:update', id, patch)
}

function open(id: string): Draft {
  const entry = drafts.get(id) ?? { draft: new Draft(id, io), users: 0 }
  entry.users++
  drafts.set(id, entry)
  return entry.draft
}
async function leave(id: string): Promise<void> {
  const entry = drafts.get(id)
  if (!entry) return
  entry.users--
  await entry.draft.flush()
  // When storing failed the draft stays and keeps trying.
  if (!entry.users && !entry.draft.dirty) drafts.delete(id)
}
export const dropDraft = (id: string): void => {
  drafts.get(id)?.draft.stop()
  drafts.delete(id)
}

/** Unsaved text also goes out when the window closes or is hidden. */
export function flushAll(): void {
  for (const { draft } of drafts.values()) void draft.flush()
}

export function useDraft(id: string): { draft: Draft; meeting: Meeting | null } {
  const [draft] = useState(() => drafts.get(id)?.draft ?? new Draft(id, io))
  const meeting = useSyncExternalStore(draft.subscribe, () => draft.meeting)
  useEffect(() => {
    if (!drafts.has(id)) drafts.set(id, { draft, users: 0 })
    open(id)
    void draft.load()
    const off = on('meetings:changed', (e) => e.id === id && void draft.load())
    window.addEventListener('pagehide', flushAll)
    document.addEventListener('visibilitychange', flushAll)
    return () => {
      off()
      window.removeEventListener('pagehide', flushAll)
      document.removeEventListener('visibilitychange', flushAll)
      void leave(id)
    }
  }, [draft, id])
  return { draft, meeting }
}

// ---------- Models ----------
export function useModels(): { models: ModelInfo[] | null; has: (kind: ModelInfo['kind']) => boolean } {
  const [models, set] = useState<ModelInfo[] | null>(null)
  useEffect(() => {
    invoke('models:list').then(set, () => set([]))
    return on('models:changed', set)
  }, [])
  return { models, has: (kind) => !models || models.some((m) => m.kind === kind && m.state === 'ready') }
}

/** How far a translation of this meeting is; null when none is being made */
export function useTranslating(id: string): Events['meetings:translating'] | null {
  const [now, set] = useState<Events['meetings:translating'] | null>(null)
  useEffect(() => {
    invoke('meetings:translating').then((all) => set(all.find((t) => t.id === id) ?? null), () => {})
    return on('meetings:translating', (t) => t.id === id && set(t.done >= t.total ? null : t))
  }, [id])
  return now
}

// ---------- Messages at the bottom of the window ----------
export const say = ({ text, action }: { text: string; action?: { label: string; run: () => void } }): void => toast(text, { action })
export const fail = (what: string) => (error: unknown): void => toast(`${what} ${message(error)}`.trim(), { kind: 'error' })

// ---------- Recording ----------
export interface Active { id: string; startedAt: string; paused: boolean; /** ms spent paused, as far as this window saw */ pausedMs: number; pausedSince: number | null }
export const useActive = create<{ active: Active | null; known: boolean }>(() => ({ active: null, known: false }))
export async function refreshActive(): Promise<void> {
  const now = await invoke('meetings:active').catch(() => null)
  const old = useActive.getState().active
  if (!now) return useActive.setState({ active: null, known: true })
  const same = old?.id === now.id ? old : null
  let pausedMs = same?.pausedMs ?? 0
  let pausedSince = same?.pausedSince ?? null
  if (now.paused && pausedSince === null) pausedSince = Date.now()
  if (!now.paused && pausedSince !== null) {
    pausedMs += Date.now() - pausedSince
    pausedSince = null
  }
  useActive.setState({ active: { ...now, pausedMs, pausedSince }, known: true })
}
export const elapsedOf = (a: Active, now = Date.now()): number =>
  Math.max(0, ((a.pausedSince ?? now) - Date.parse(a.startedAt) - a.pausedMs) / 1000)

export function useRecording(): Active | null {
  useEffect(() => {
    void refreshActive()
    return on('meetings:changed', () => void refreshActive())
  }, [])
  return useActive((s) => s.active)
}

export async function startRecording(): Promise<void> {
  try {
    const id = await invoke('meetings:start')
    await refreshActive()
    go(`meetings/${id}`)
  } catch (error) {
    fail('The recording did not start.')(error)
  }
}
export async function importFile(): Promise<void> {
  try {
    const id = await invoke('meetings:import')
    if (id) go(`meetings/${id}`)
  } catch (error) {
    fail('The file could not be imported.')(error)
  }
}

// ---------- Player ----------
interface PlayerState { t: number; playing: boolean; rate: number; skip: boolean; clip: { id: string; end: number } | null; available: boolean; follow: boolean; reveal: { t: number; n: number } | null }
const fresh = { t: 0, playing: false, clip: null, available: false, follow: true, reveal: null }
export const usePlayer = create<PlayerState>(() => ({ ...fresh, rate: 1, skip: false }))
export const rates = [0.75, 1, 1.25, 1.5, 1.75, 2]

let element: HTMLMediaElement | null = null
let quiet: [number, number][] = []
const failed = (error: unknown): void => {
  // play() is also refused when a pause comes right after it; that is not a problem.
  if (!(error instanceof DOMException && error.name === 'AbortError')) fail('The recording could not be played.')(error)
}
export const player = {
  attach(el: HTMLMediaElement | null): void {
    element = el
    if (el) {
      el.preservesPitch = true
      el.defaultPlaybackRate = el.playbackRate = usePlayer.getState().rate
    } else usePlayer.setState(fresh)
  },
  silences(list: [number, number][]): void { quiet = list },
  tick(): void {
    if (!element) return
    let t = element.currentTime
    const { clip, skip } = usePlayer.getState()
    if (clip && t >= clip.end) {
      element.pause()
      usePlayer.setState({ clip: null })
    } else if (skip && !clip && !element.paused) {
      const gap = quiet.find(([from, to]) => t >= from && t < to - 0.05)
      if (gap) element.currentTime = t = gap[1]
    }
    if (t !== usePlayer.getState().t) usePlayer.setState({ t })
  },
  seek(t: number, reveal = false): void {
    const to = Math.max(0, t)
    if (element && usePlayer.getState().available) element.currentTime = to
    usePlayer.setState((s) => ({ t: to, clip: null, follow: true, ...(reveal && { reveal: { t: to, n: (s.reveal?.n ?? 0) + 1 } }) }))
  },
  by(d: number): void {
    const end = element && Number.isFinite(element.duration) ? element.duration : Infinity
    player.seek(Math.min(end, usePlayer.getState().t + d))
  },
  toggle(): void {
    if (!element || !usePlayer.getState().available) return
    if (element.paused) {
      usePlayer.setState({ follow: true })
      element.play().catch(failed)
    } else element.pause()
  },
  clip(id: string, start: number, end: number): void {
    if (usePlayer.getState().clip?.id === id) return element?.pause()
    player.seek(start, true)
    if (!element || !usePlayer.getState().available) return
    usePlayer.setState({ clip: { id, end } })
    element.play().catch(failed)
  },
  rate(rate: number): void {
    if (element) element.defaultPlaybackRate = element.playbackRate = rate
    usePlayer.setState({ rate })
  },
  faster(step: 1 | -1): void {
    const i = rates.indexOf(usePlayer.getState().rate)
    player.rate(rates[Math.min(rates.length - 1, Math.max(0, i + step))])
  }
}

// ---------- Questions, kept while the app is open ----------
export interface Asked { id: string; question: string; answer?: AskAnswer; error?: string }
export const useAsked = create<{ threads: Record<string, Asked[]> }>(() => ({ threads: {} }))
export async function ask(question: string, meetingId: string | null): Promise<void> {
  const key = meetingId ?? '*'
  const id = crypto.randomUUID()
  const put = (item: Asked): void =>
    useAsked.setState(({ threads }) => {
      const list = threads[key] ?? []
      return { threads: { ...threads, [key]: list.some((a) => a.id === id) ? list.map((a) => (a.id === id ? item : a)) : [...list, item] } }
    })
  put({ id, question })
  try {
    put({ id, question, answer: await invoke('meetings:ask', question, meetingId) })
  } catch (error) {
    put({ id, question, error: message(error) })
  }
}

// ---------- Going to a moment in another meeting ----------
let target: { id: string; at: number } | null = null
export function goTo(id: string, at: number): void {
  target = { id, at }
  go(`meetings/${encodeURIComponent(id)}`)
}
export function takeTarget(id: string): number | null {
  if (target?.id !== id) return null
  const { at } = target
  target = null
  return at
}
