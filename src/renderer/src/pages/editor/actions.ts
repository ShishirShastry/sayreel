import type { CameraLayout, ZoomRange } from '@shared/types'
import { speechAudio } from '@/video/export'
import { toast, toastError } from '@/ui'
import * as E from './edit'
import { deleteItem, edit, get, project, set, type CutProposal, type Selection } from './store'

/** What buttons and keys do. Everything works at the playhead or on the selection. */
const now = (): number => get().player?.time ?? 0
const hereInSource = (): number => E.sourceAt(project().clips, now())

export function splitHere(): void {
  const before = project().clips
  const clips = E.split(before, now())
  if (clips === before) toast('Move the playhead inside a clip to split it.')
  else edit({ clips })
}

export function select(selection: Selection): void {
  set({ selection, tool: null })
}

export function deleteSelected(): void {
  const s = get().selection
  if (!s) return
  if (s.type !== 'clip') return deleteItem(s.type, s.id)
  const clips = E.remove(project().clips, s.id)
  if (clips === project().clips) toast('A video needs at least one clip.')
  else {
    edit({ clips })
    set({ selection: null })
  }
}

type RangeType = 'zoom' | 'layout' | 'mask'
/** Adds a range at a place in the finished video */
export function addRange(type: RangeType, out = now(), like?: Partial<ZoomRange>): void {
  const p = project()
  const at = E.sourceAt(p.clips, out)
  const list = type === 'zoom' ? p.zooms : type === 'layout' ? p.layouts : p.masks
  const room = E.fitNew(list, at, like?.start !== undefined && like.end !== undefined ? like.end - like.start : 3, p.duration)
  if (!room) return void toast('There is no free space here. Move the playhead or shorten what is there.')
  const id = E.newId()
  const sort = <T extends E.Range>(items: T[]): T[] => items.sort((a, b) => a.start - b.start)
  if (type === 'zoom') {
    const zoom: ZoomRange = { scale: 2, mode: 'follow', x: 0.5, y: 0.5, ...like, ...room, id, auto: false }
    edit({ zooms: sort([...p.zooms, zoom]) })
  } else if (type === 'layout') {
    edit({ layouts: sort([...p.layouts, { id, ...room, layout: 'fullscreen' as CameraLayout }]) })
  } else {
    edit({ masks: sort([...p.masks, { id, ...room, kind: 'blur' as const, rect: { x: 0.35, y: 0.35, width: 0.3, height: 0.2 } }]) })
  }
  set({ selection: { type, id }, tool: type === 'mask' ? { kind: 'mask', id } : null })
  // Show the place, so that the effect can be seen.
  if (Math.abs(out - now()) > 0.01) get().player?.seek(out)
}

export function copyZoom(): boolean {
  const s = get().selection
  const zoom = s?.type === 'zoom' && project().zooms.find((z) => z.id === s.id)
  if (!zoom) return false
  set({ copied: zoom })
  toast('Zoom copied. Paste it at the playhead.')
  return true
}
export function pasteZoom(): void {
  const { copied } = get()
  if (copied) addRange('zoom', now(), copied)
}

export function speedUpTyping(): void {
  const before = project().clips
  const ranges = E.typingRanges(get().cursor.typing)
  const clips = E.speedUp(before, ranges)
  const saved = E.totalOf(before) - E.totalOf(clips)
  if (saved < 0.05) return void toast(ranges.length ? 'Typing is already sped up.' : 'No longer typing was found in this recording.')
  edit({ clips })
  toast(`Typing now plays 3 times as fast. The video is ${saved.toFixed(1)} s shorter.`, { kind: 'ok' })
}

/** Recorded sound for silences and transcription, decoded once */
export async function sound(): Promise<Float32Array> {
  const known = get().pcm
  if (known) return known
  const id = project().id
  const pcm = await speechAudio(project())
  if (get().history?.now.id === id) set({ pcm })
  return pcm
}

export async function proposeSilences(minLength = 1): Promise<void> {
  try {
    const clips = project().clips
    const items = E.findSilences(await sound(), minLength)
      .filter((r) => E.savedBy(clips, [r]) > 0.05)
      .map((r, i) => ({ ...r, id: `s${i}`, label: `${(r.end - r.start).toFixed(1)} s of silence` }))
    if (!items.length) return void toast(`No silence longer than ${minLength} s was found.`)
    set({ proposal: { title: 'Silences', items, kept: new Set() } })
  } catch (error) {
    toastError(error)
  }
}

export const proposalRanges = (p: CutProposal): E.Range[] => p.items.filter((i) => !p.kept.has(i.id))
export function acceptProposal(): void {
  const { proposal } = get()
  if (!proposal) return
  edit((p) => ({ ...p, clips: E.cut(p.clips, proposalRanges(proposal)) }))
  set({ proposal: null, selection: null })
}

/** Jumps to the previous or next edge on the timeline */
export function jump(direction: -1 | 1): void {
  const p = project()
  const edges = E.place(p.clips).flatMap((c) => [c.out, c.out + c.length])
  const to = direction > 0 ? edges.filter((x) => x > now() + 0.01).sort((a, b) => a - b)[0] : edges.filter((x) => x < now() - 0.01).sort((a, b) => b - a)[0]
  if (to !== undefined) get().player?.seek(to)
}

export { hereInSource }
