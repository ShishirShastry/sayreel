import type { Transcript, VideoProject } from '@shared/types'

/** Undo history of a project. Every state is immutable. */
export interface History {
  past: VideoProject[]
  now: VideoProject
  future: VideoProject[]
  /** Changes with the same key are one step until endStep */
  key: string | null
}

const LIMIT = 200

export const startHistory = (now: VideoProject): History => ({ past: [], now, future: [], key: null })

export function change(h: History, now: VideoProject, key: string | null = null): History {
  if (now === h.now) return h
  if (key && key === h.key) return { ...h, now }
  return { past: [...h.past, h.now].slice(-LIMIT), now, future: [], key }
}

export const endStep = (h: History): History => (h.key ? { ...h, key: null } : h)

export function undo(h: History): History {
  const now = h.past.at(-1)
  return now ? { past: h.past.slice(0, -1), now, future: [h.now, ...h.future], key: null } : h
}

export function redo(h: History): History {
  const [now, ...future] = h.future
  return now ? { past: [...h.past, h.now], now, future, key: null } : h
}

/** Takes back the running step, for a drag that was cancelled */
export function cancelStep(h: History): History {
  return h.key && h.past.length ? { past: h.past.slice(0, -1), now: h.past.at(-1)!, future: [], key: null } : h
}

/** A transcript is a finding, not an edit: undo never takes it away. */
export function setTranscript(h: History, transcript: Transcript): History {
  const add = (p: VideoProject): VideoProject => ({ ...p, transcript })
  return { ...h, past: h.past.map(add), now: add(h.now), future: h.future.map(add) }
}
