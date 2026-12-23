import { readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { CursorTrack, MediaTrackFile, Rect, Settings } from '@shared/types'
import { autoZooms } from '../../renderer/src/video/engine/autozoom'
import { parseLines } from './cursor'
import { copyTrack, readVideo, type MediaInfo } from './media'
import { newProject } from './projects'
import { readJson, writeSafely } from './store'

export const trackNames = ['screen', 'camera', 'mic', 'system'] as const
export type TrackName = (typeof trackNames)[number]

/** recording.json: what is needed to turn the pieces on disk into a video, also after a crash */
export interface RecordingNote {
  title: string
  createdAt: string
  crop?: Rect
  /** The pointer is not in the picture, and its place is known, so the editor can draw it */
  drawCursor: boolean
  /** Moment of recorded time 0, Date.now() */
  startedAt?: number
  tracks: Partial<Record<TrackName, { startedAt: number; width?: number; height?: number }>>
}

export const partName = (track: TrackName): string => `${track}.part.mp4`
const finalName = (track: TrackName): string => (track === 'screen' || track === 'camera' ? `${track}.mp4` : `${track}.m4a`)

async function finishTrack(folder: string, track: TrackName): Promise<MediaInfo | null> {
  const [from, to] = [join(folder, partName(track)), join(folder, finalName(track))]
  if (!(await stat(from).catch(() => null))?.size) return null
  const kind = track === 'screen' || track === 'camera' ? 'video' : 'audio'
  try {
    return await copyTrack(from, to, kind)
  } catch (error) {
    // For example a full disk. The pieces play as they are, only less quick to seek.
    console.error(`${track} could not be rewritten:`, error)
    await rm(to, { force: true })
    if (kind === 'audio') {
      await rename(from, to)
      return { duration: 0 }
    }
    const info = await readVideo(from).catch(() => null)
    if (info) await rename(from, to)
    return info
  }
}

/** Makes the project out of the recorded pieces. false when there is no picture at all. */
export async function finalize(folder: string, id: string, note: RecordingNote, settings: Settings, cursor?: (duration: number) => CursorTrack): Promise<boolean> {
  const screen = await finishTrack(folder, 'screen')
  if (!screen || !(screen.duration > 0)) return false
  const zero = note.startedAt ?? note.tracks.screen?.startedAt ?? 0
  const place = (track: TrackName): MediaTrackFile => {
    const info = note.tracks[track]
    return {
      file: finalName(track), offset: info ? Math.round(info.startedAt - zero) / 1000 : 0,
      ...(info?.width && info.height ? { width: info.width, height: info.height } : {})
    }
  }
  const screenFile = place('screen')
  const duration = screen.duration + screenFile.offset
  const rest: Partial<Record<Exclude<TrackName, 'screen'>, MediaTrackFile>> = {}
  for (const track of ['camera', 'mic', 'system'] as const) if (await finishTrack(folder, track)) rest[track] = place(track)

  const width: number = screenFile.width ?? screen.width ?? 1920
  const height: number = screenFile.height ?? screen.height ?? 1080
  const moves = cursor?.(duration) ?? parseLines(await readFile(join(folder, 'cursor.part.jsonl'), 'utf8').catch(() => ''), duration)
  await writeSafely(join(folder, 'cursor.json'), JSON.stringify(moves))
  const project = newProject(settings, {
    id, title: note.title, createdAt: note.createdAt, duration,
    screen: { file: screenFile.file, offset: screenFile.offset, width, height },
    ...rest,
    cursorFile: 'cursor.json',
    crop: note.crop ?? { x: 0, y: 0, width: 1, height: 1 },
    zooms: autoZooms(moves, duration)
  })
  // Never two pointers: where the system draws its own into the picture, ours stays off.
  if (!note.drawCursor) project.style.cursor.visible = false
  await writeSafely(join(folder, 'project.json'), JSON.stringify(project))
  await cleanUp(folder)
  return true
}

const cleanUp = async (folder: string): Promise<void> => {
  const left = ['recording.json', 'cursor.part.jsonl', ...trackNames.map(partName)]
  await Promise.all(left.map((f) => rm(join(folder, f), { force: true })))
}

/** Recordings that were cut off by a crash or a power cut become normal videos. Returns how many. */
export async function recover(root: string, settings: Settings, isActive: (id: string) => boolean): Promise<number> {
  let found = 0
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const folder = join(root, entry.name)
    if (!entry.isDirectory() || isActive(entry.name)) continue
    const note = await readJson<RecordingNote>(join(folder, 'recording.json'))
    if (!note) continue
    try {
      if (await stat(join(folder, 'project.json')).catch(() => null)) await cleanUp(folder)
      else if (await finalize(folder, entry.name, { ...note, title: `${note.title} (recovered)` }, settings)) found++
      // Nothing was recorded yet, so there is nothing to keep.
      else if (!(await stat(join(folder, partName('screen'))).catch(() => null))?.size) await rm(folder, { recursive: true, force: true })
    } catch (error) {
      console.error(`Recording ${entry.name} could not be recovered:`, error)
    }
  }
  return found
}
