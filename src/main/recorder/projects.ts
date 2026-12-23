import { constants } from 'node:fs'
import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { dialog, shell } from 'electron'
import { mediaUrl } from '@shared/api'
import { defaultAudio, defaultStyle } from '@shared/defaults'
import type { CursorTrack, Settings, VideoProject, VideoStyle } from '@shared/types'
import type { Context } from '../context'
import { copyTrack, readVideo } from './media'
import { projectFolder, readJson, writeSafely } from './store'

const emptyCursor = (): CursorTrack => ({ samples: [], clicks: [], keys: [], typing: [] })
export const newId = (now = new Date()): string =>
  `${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${Math.random().toString(36).slice(2, 7).padEnd(5, '0')}`

/** The person's default look, or ours. A picture background belongs to another video's folder, so it is not carried over. */
export function startStyle(settings: Settings): VideoStyle {
  const { presets, defaultPresetId } = settings.recorder
  const style = structuredClone(presets.find((p) => p.id === defaultPresetId)?.style ?? defaultStyle)
  if (style.background.type === 'image') style.background = structuredClone(defaultStyle.background)
  return style
}

export function newProject(
  settings: Settings,
  given: Pick<VideoProject, 'id' | 'title' | 'createdAt' | 'duration' | 'screen'> & Partial<VideoProject>
): VideoProject {
  return {
    version: 1,
    crop: { x: 0, y: 0, width: 1, height: 1 },
    clips: [{ id: 'c1', start: 0, end: given.duration, speed: 1 }],
    zooms: [], layouts: [], masks: [],
    style: startStyle(settings),
    audio: structuredClone(defaultAudio),
    ...given
  }
}

const fileKinds = {
  image: { name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
  audio: { name: 'Music', extensions: ['mp3', 'm4a', 'wav', 'ogg'] }
}
const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false)

export function registerProjects(ctx: Context): void {
  const root = ctx.paths.projects
  const folder = (id: unknown): string => projectFolder(root, id)
  const changed = (): void => ctx.emit('projects:changed', null)
  // Saves of one project follow each other, so that an older one can never win.
  const queues = new Map<string, Promise<unknown>>()
  const inTurn = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const done = (queues.get(id) ?? Promise.resolve()).then(work)
    const tail = done.catch(() => {}).then(() => { if (queues.get(id) === tail) queues.delete(id) })
    queues.set(id, tail)
    return done
  }
  const read = async (id: string): Promise<VideoProject> => {
    const project = await readJson<VideoProject>(join(folder(id), 'project.json'))
    if (!project) throw new Error('This video can’t be found. It may have been deleted.')
    return { ...project, id }
  }
  const pick = async (filter: Electron.FileFilter): Promise<string | null> => {
    const parent = ctx.getWindow('main')
    const options: Electron.OpenDialogOptions = { properties: ['openFile'], filters: [filter] }
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths[0] ?? null
  }

  ctx.handle('projects:list', async () => {
    const names = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name)
    const items = await Promise.all(names.map(async (id) => {
      try {
        const { title, createdAt, duration } = await read(id)
        const picture = await stat(join(folder(id), 'thumbnail.png')).catch(() => null)
        return { id, title, createdAt, duration, thumbnail: picture ? `${mediaUrl('projects', id, 'thumbnail.png')}?v=${Math.round(picture.mtimeMs)}` : undefined }
      } catch { return null }
    }))
    return items.filter((i) => i !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  })

  ctx.handle('projects:get', async (id) => {
    const project = await read(id)
    const cursor = project.cursorFile ? await readJson<CursorTrack>(join(folder(id), basename(project.cursorFile))) : null
    return { project, cursor: { ...emptyCursor(), ...cursor } }
  })

  ctx.handle('projects:save', (project) => inTurn(project.id, async () => {
    const path = join(folder(project.id), 'project.json')
    const before = await readJson<VideoProject>(path)
    if (!before) throw new Error('This video can’t be found. It may have been deleted.')
    await writeSafely(path, JSON.stringify(project))
    if (before.title !== project.title || before.duration !== project.duration) changed()
  }))

  ctx.handle('projects:delete', (id) => inTurn(id, async () => {
    const path = folder(id)
    if (!(await exists(path))) return
    try {
      await shell.trashItem(path)
    } catch (error) {
      console.error('Moving to the bin failed:', error)
      throw new Error('The video could not be moved to the bin. Nothing was deleted.')
    }
    changed()
  }))

  ctx.handle('projects:thumbnail', async (id, png) => {
    const path = folder(id)
    if (!(png instanceof Uint8Array) || png.length > 20e6 || png[0] !== 0x89 || png[1] !== 0x50) throw new Error('Not a picture')
    if (!(await exists(path))) return
    await writeSafely(join(path, 'thumbnail.png'), png)
    changed()
  })

  ctx.handle('projects:addFile', async (id, kind) => {
    const to = folder(id)
    if (!Object.hasOwn(fileKinds, kind)) throw new Error('Unknown kind of file')
    await read(id)
    const from = await pick(fileKinds[kind])
    if (!from) return null
    const ext = extname(from).toLowerCase()
    if (!fileKinds[kind].extensions.includes(ext.slice(1))) throw new Error(`Choose one of these: ${fileKinds[kind].extensions.join(', ')}.`)
    const name = `${kind}-${newId()}${ext}`
    await copyFile(from, join(to, name), constants.COPYFILE_FICLONE)
    return name
  })

  ctx.handle('projects:importVideo', async () => {
    const from = await pick({ name: 'Videos', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv'] })
    if (!from) return null
    const info = await readVideo(from)
    const id = newId()
    const to = folder(id)
    await mkdir(to)
    try {
      const file = `screen${extname(from).toLowerCase().replace('.m4v', '.mp4')}`
      await copyFile(from, join(to, file), constants.COPYFILE_FICLONE)
      const sound = info.hasAudio ? await copyTrack(from, join(to, 'system.m4a'), 'audio').catch(() => null) : null
      const project = newProject(ctx.settings.get(), {
        id, title: basename(from, extname(from)).slice(0, 120), createdAt: new Date().toISOString(), duration: info.duration,
        screen: { file, offset: 0, width: info.width, height: info.height },
        // Sound that can't be copied on its own is read from the video file itself.
        ...(info.hasAudio ? { system: { file: sound ? 'system.m4a' : file, offset: 0 } } : {})
      })
      project.style.cursor.visible = false
      project.audio.systemVolume = 1
      await writeSafely(join(to, 'project.json'), JSON.stringify(project))
    } catch (error) {
      await rm(to, { recursive: true, force: true })
      throw (error as NodeJS.ErrnoException).code === 'ENOSPC' ? new Error('There is not enough free space for a copy of this video.') : error
    }
    changed()
    return id
  })

  ctx.handle('projects:transcribe', async (id, pcm) => {
    await read(id)
    if (!ctx.services.speech.ready()) throw new Error('Get a speech model in Settings first, then try again.')
    const { language, dictionary } = ctx.settings.get()
    return ctx.services.speech.transcribe(pcm, { language, dictionary })
  })
}
