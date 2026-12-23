import { existsSync } from 'node:fs'
import { mkdir, open, readFile, rm, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { Shot, ShotListItem } from '@shared/types'
import { newId } from '../recorder/projects'
import { readJson, writeSafely } from '../recorder/store'
import { fileName } from './geometry'

/** The pictures are plain files in the person's folder. Here are only the list, small versions and edits. */
export class ShotStore {
  private shots: Promise<Shot[]>
  private saving: Promise<unknown> = Promise.resolve()

  constructor(private folder: string) {
    this.shots = readJson<Shot[]>(join(folder, 'shots.json')).then((all) => (Array.isArray(all) ? all : []))
  }
  private side = (id: string, ending: string): string => join(this.folder, `${id}.${ending}`)

  private async save(): Promise<void> {
    const all = await this.shots
    const done = this.saving.then(async () => {
      await mkdir(this.folder, { recursive: true })
      await writeSafely(join(this.folder, 'shots.json'), JSON.stringify(all))
    })
    this.saving = done.catch(() => {})
    await done
  }

  async get(id: string): Promise<Shot> {
    const shot = (await this.shots).find((s) => s.id === id)
    if (!shot) throw new Error('This screenshot is no longer there.')
    return shot
  }

  async read(id: string): Promise<Uint8Array> {
    const { file, name } = await this.get(id)
    return readFile(file).catch(() => { throw new Error(`“${name}” was moved or deleted.`) })
  }

  async add(png: Uint8Array, thumbnail: Uint8Array, target: string, info: Pick<Shot, 'width' | 'height' | 'scale'>): Promise<Shot> {
    const now = new Date()
    await mkdir(target, { recursive: true })
    const base = join(target, fileName(now))
    // Claims the name, so that two pictures in one second don't replace each other.
    let file = ''
    for (let n = 1; !file; n++) {
      const path = `${base}${n > 1 ? ` ${n}` : ''}.png`
      try {
        await (await open(path, 'wx')).close()
        file = path
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    }
    try { await writeSafely(file, png) } catch (error) {
      await rm(file, { force: true })
      throw error
    }
    const shot: Shot = { id: newId(), file, name: basename(file, extname(file)), createdAt: now.toISOString(), ...info }
    await mkdir(this.folder, { recursive: true })
    await writeSafely(this.side(shot.id, 'jpg'), thumbnail)
    ;(await this.shots).unshift(shot)
    await this.save()
    return shot
  }

  /** Newest first. Files that are gone are left out, but not forgotten: their disk may only be unplugged. */
  async list(limit: number): Promise<{ items: ShotListItem[]; total: number }> {
    const all = await this.shots
    const there = await Promise.all(all.map((s) => stat(s.file).then((i) => i.isFile(), () => false)))
    const present = all.filter((_, i) => there[i])
    const items = await Promise.all(present.slice(0, limit).map(async (s) => {
      const edited = existsSync(this.side(s.id, 'json'))
      const small = await readFile(this.side(s.id, edited && existsSync(this.side(s.id, 'edited.jpg')) ? 'edited.jpg' : 'jpg')).catch(() => null)
      return { ...s, edited, thumbnail: small ? `data:image/jpeg;base64,${small.toString('base64')}` : '' }
    }))
    return { items, total: present.length }
  }

  async edit(id: string): Promise<unknown> {
    await this.get(id)
    return readJson(this.side(id, 'json'))
  }
  async saveEdit(id: string, edit: unknown, thumbnail: Uint8Array | null): Promise<void> {
    await this.get(id)
    if (edit === null) {
      await Promise.all(['json', 'edited.jpg'].map((e) => rm(this.side(id, e), { force: true })))
      return
    }
    const text = JSON.stringify(edit)
    if (text.length > 20e6) throw new Error('There are too many drawings on this picture.')
    if (thumbnail) await writeSafely(this.side(id, 'edited.jpg'), thumbnail)
    await writeSafely(this.side(id, 'json'), text)
  }

  async forget(id: string): Promise<void> {
    const all = await this.shots
    const at = all.findIndex((s) => s.id === id)
    if (at >= 0) all.splice(at, 1)
    await this.save()
    await Promise.all(['json', 'edited.jpg', 'jpg'].map((e) => rm(this.side(id, e), { force: true })))
  }
}
