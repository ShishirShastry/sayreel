import type { DictationEntry, MeetingListItem, ShotListItem, VideoProjectListItem } from '@shared/types'

export interface Recent { kind: 'meeting' | 'dictation' | 'video' | 'screenshot'; id: string; title: string; detail: string; at: string; duration?: number }

/** Everything made lately, newest first */
export function recent(meetings: MeetingListItem[], dictations: DictationEntry[], videos: VideoProjectListItem[], shots: ShotListItem[] = [], count = 8): Recent[] {
  return [
    ...meetings.map((m): Recent => ({
      kind: 'meeting', id: m.id, title: m.title, at: m.createdAt, duration: m.duration,
      detail: m.status === 'recording' ? 'Recording now' : m.status === 'processing' ? m.statusText ?? 'Being written down' : m.status === 'error' ? 'Needs a look' : m.preview
    })),
    ...dictations.map((d): Recent => ({ kind: 'dictation', id: d.id, title: d.text, detail: d.app ? `Dictated in ${d.app}` : 'Dictation', at: d.createdAt })),
    ...videos.map((v): Recent => ({ kind: 'video', id: v.id, title: v.title, detail: 'Screen video', at: v.createdAt, duration: v.duration })),
    ...shots.map((x): Recent => ({ kind: 'screenshot', id: x.id, title: x.name, detail: 'Screenshot', at: x.createdAt }))
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, count)
}

export function when(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const day = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((day(now) - day(d)) / 86_400_000)
  if (days === 0) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (days === 1) return 'Yesterday'
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) })
}
