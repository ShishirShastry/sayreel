import { create } from 'zustand'
import type { CursorTrack, VideoProject, VideoStyle, ZoomRange } from '@shared/types'
import type { Range } from './edit'
import * as H from './history'
import type { Player } from './player'

export type Tab = 'look' | 'shape' | 'cursor' | 'camera' | 'zoom' | 'sound' | 'captions' | 'transcript'
export type Selection = { type: 'clip' | 'zoom' | 'layout' | 'mask'; id: string } | null
/** Something to pick on the preview */
export type Tool = { kind: 'point' | 'mask'; id: string } | { kind: 'crop' } | null
export interface CutProposal {
  title: string
  items: (Range & { id: string; label: string })[]
  /** Items the person wants to keep */
  kept: Set<string>
}

interface State {
  history: H.History | null
  cursor: CursorTrack
  player: Player | null
  peaks: Float32Array | null
  pcm: Float32Array | null
  selection: Selection
  tab: Tab
  tool: Tool
  proposal: CutProposal | null
  copied: ZoomRange | null
}

export const emptyCursor: CursorTrack = { samples: [], clicks: [], keys: [], typing: [] }
export const fresh: State = {
  history: null, cursor: emptyCursor, player: null, peaks: null, pcm: null, selection: null, tab: 'look', tool: null, proposal: null, copied: null
}
export const useEditor = create<State>(() => fresh)
export const { getState: get, setState: set } = useEditor

/** Only inside the loaded editor */
export const useProject = (): VideoProject => useEditor((s) => s.history!.now)
export const project = (): VideoProject => get().history!.now

/** Changes with the same key become one undo step until the pointer or key is released. */
export function edit(change: Partial<VideoProject> | ((p: VideoProject) => VideoProject), key: string | null = null): void {
  const h = get().history
  if (!h) return
  set({ history: H.change(h, typeof change === 'function' ? change(h.now) : { ...h.now, ...change }, key) })
}
export const editStyle = (patch: Partial<VideoStyle>, key: string | null = null): void => edit((p) => ({ ...p, style: { ...p.style, ...patch } }), key)

const travel = (step: (h: H.History) => H.History) => (): void => {
  const h = get().history
  if (h) set({ history: step(h), proposal: null })
}
export const undo = travel(H.undo)
export const redo = travel(H.redo)
export const endStep = (): void => {
  const h = get().history
  if (h?.key) set({ history: H.endStep(h) })
}
export const cancelStep = travel(H.cancelStep)

const lists = { zoom: 'zooms', layout: 'layouts', mask: 'masks' } as const
export function editItem(type: 'zoom' | 'layout' | 'mask', id: string, patch: object, key: string | null = null): void {
  edit((p) => ({ ...p, [lists[type]]: p[lists[type]].map((x) => (x.id === id ? { ...x, ...patch } : x)) }), key)
}
export function deleteItem(type: 'zoom' | 'layout' | 'mask', id: string): void {
  edit((p) => ({ ...p, [lists[type]]: (p[lists[type]] as { id: string }[]).filter((x) => x.id !== id) }))
  set({ selection: null, tool: null })
}
