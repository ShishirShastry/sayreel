import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { access, copyFile, mkdir, readdir, readlink, rename, rm, rmdir, stat, statfs, symlink, utimes, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import type { StorageArea, StorageName } from '@shared/types'

/*
 * Models and recordings may live in another folder than the rest, for people whose system drive is small.
 * A new choice is only written down; the files move at the next start, before anything has them open.
 * They are copied completely first and deleted from the old place last, so a stop at any moment loses nothing.
 */
const parts: Record<StorageName, readonly string[]> = { models: ['models'], recordings: ['meetings', 'projects'] }
export const areas = Object.keys(parts) as StorageName[]
const MARK = '.moved-by-sayreel'

interface Saved {
  /** Folder in use, when it isn't the standard one */
  at: Partial<Record<StorageName, string>>
  /** Chosen, waits for the next start */
  next: Partial<Record<StorageName, { folder: string; id: string }>>
}

const inside = (child: string, parent: string): boolean => {
  const way = relative(resolve(parent), resolve(child))
  return way === '' || (way !== '..' && !way.startsWith(`..${sep}`) && resolve(parent, way) === resolve(child) && !/^[a-z]:/i.test(way))
}
const isEmpty = (folder: string): boolean => {
  try {
    return readdirSync(folder).every((n) => n === '.DS_Store' || n === 'Thumbs.db' || n === 'desktop.ini')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
}

export async function folderSize(folder: string): Promise<number> {
  let sum = 0
  for (const e of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    const path = join(folder, e.name)
    sum += e.isDirectory() ? await folderSize(path) : e.isFile() ? await stat(path).then((s) => s.size, () => 0) : 0
  }
  return sum
}

/** Free bytes on the drive of a folder that may not exist yet */
export async function freeSpace(folder: string): Promise<number | null> {
  for (let at = resolve(folder); ; at = dirname(at)) {
    const disk = await statfs(at).catch(() => null)
    if (disk) return disk.bavail * disk.bsize
    if (at === dirname(at)) return null
  }
}

const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`

export class Storage {
  private readonly file: string
  private saved: Saved = { at: {}, next: {} }

  /** data: the standard folder */
  constructor(private readonly data: string) {
    this.file = join(data, 'folders.json')
    if (!existsSync(this.file)) return
    try {
      const read = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Saved>
      this.saved = { at: { ...read.at }, next: { ...read.next } }
    } catch (error) {
      console.error('folders.json could not be read:', error)
    }
  }

  private save(): void {
    writeFileSync(`${this.file}.new`, JSON.stringify(this.saved, null, 2))
    renameSync(`${this.file}.new`, this.file)
  }

  folder = (area: StorageName): string => this.saved.at[area] ?? this.data
  waiting = (): boolean => areas.some((a) => this.saved.next[a])

  /** Chosen folders that are not there, such as on a drive that isn't connected */
  unreachable = (): StorageName[] => areas.filter((a) => this.saved.at[a] && !existsSync(this.saved.at[a]))

  /** standard: areas to look for in the standard folder this time, because theirs can't be reached */
  paths(standard: StorageName[] = []): { data: string; models: string; meetings: string; projects: string } {
    const at = (a: StorageName): string => (standard.includes(a) ? this.data : this.folder(a))
    return { data: this.data, models: join(at('models'), 'models'), meetings: join(at('recordings'), 'meetings'), projects: join(at('recordings'), 'projects') }
  }

  async info(area: StorageName): Promise<StorageArea> {
    const folder = this.folder(area)
    const next = this.saved.next[area]?.folder ?? null
    const used = (await Promise.all(parts[area].map((p) => folderSize(join(folder, p))))).reduce((a, b) => a + b, 0)
    return { folder, standard: folder === this.data, used, free: await freeSpace(folder), next, nextFree: next ? await freeSpace(next) : null }
  }

  /** picked: what the person chose in the system's dialog; null goes back to the standard folder. */
  async choose(area: StorageName, picked: string | null): Promise<void> {
    if (!areas.includes(area)) throw new Error('Unknown folder')
    const now = this.folder(area)
    const target = picked === null || resolve(picked) === resolve(this.data) ? this.data : basename(picked).toLowerCase() === 'sayreel' ? resolve(picked) : join(resolve(picked), 'Sayreel')
    if (resolve(target) === resolve(now)) {
      delete this.saved.next[area]
      return this.save()
    }
    for (const p of parts[area]) {
      if (inside(target, join(now, p))) throw new Error('This folder is inside the one the files are in now. Choose another one.')
    }
    const created = !existsSync(target)
    try {
      await mkdir(target, { recursive: true })
      const probe = join(target, `.${randomUUID()}`)
      await writeFile(probe, '')
      await rm(probe)
    } catch {
      throw new Error('Sayreel can’t write in this folder. Choose another one.')
    }
    const giveUp = async (text: string): Promise<never> => {
      if (created) await rmdir(target).catch(() => {})
      throw new Error(text)
    }
    if (parts[area].some((p) => !isEmpty(join(now, p)) && !isEmpty(join(target, p)))) {
      await giveUp(`There are ${area} from Sayreel in ${target} already. Choose another folder.`)
    }
    if ((await stat(now)).dev !== (await stat(target)).dev) {
      const [{ used }, free] = [await this.info(area), await freeSpace(target)]
      if (free !== null && free < used * 1.02 + 100e6) await giveUp(`There is not enough space: ${gigabytes(used + 100e6)} is needed and ${gigabytes(free)} is free.`)
    }
    this.saved.next[area] = { folder: target, id: randomUUID() }
    this.save()
  }

  /** Moves what was chosen before the last quit. Returns what went wrong; the old folder stays in use then. */
  async move(onProgress: (fraction: number) => void = () => {}): Promise<string[]> {
    const problems: string[] = []
    for (const area of areas) {
      const next = this.saved.next[area]
      if (!next) continue
      const from = this.folder(area)
      const old: string[] = []
      try {
        // Not created here: on a drive that is gone this would fill the wrong disk.
        await access(next.folder).catch(() => { throw new Error(`${next.folder} can’t be reached.`) })
        const total = (await Promise.all(parts[area].map((p) => folderSize(join(from, p))))).reduce((a, b) => a + b, 0)
        let done = 0
        for (const p of parts[area]) {
          if (await this.bring(join(from, p), join(next.folder, p), next.id, (bytes) => onProgress(Math.min(1, (done += bytes) / (total || 1))))) old.push(join(from, p))
        }
        // From here on the new folder counts.
        if (next.folder === this.data) delete this.saved.at[area]
        else this.saved.at[area] = next.folder
        delete this.saved.next[area]
        this.save()
      } catch (error) {
        console.error(`The ${area} could not be moved:`, error)
        const code = (error as NodeJS.ErrnoException).code
        problems.push(`The ${area} are still in ${from}. ${code === 'ENOSPC' ? 'The new drive is full.' : (error as Error).message}`)
        delete this.saved.next[area]
        for (const p of parts[area]) await rm(join(next.folder, `${p}.moving`), { recursive: true, force: true }).catch(() => {})
        // A part that had arrived already goes back or away; the old one was never deleted.
        for (const p of parts[area]) {
          const there = join(next.folder, p)
          if (this.isOurs(there, next.id)) {
            if (existsSync(join(from, p))) await rm(there, { recursive: true, force: true }).catch(() => {})
            else await rename(there, join(from, p)).then(() => rm(join(from, p, MARK), { force: true })).catch((e) => console.error('Could not be put back:', e))
          }
        }
        this.save()
        continue
      }
      for (const p of parts[area]) await rm(join(next.folder, p, MARK), { force: true }).catch(() => {})
      for (const folder of old) await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch((e) => console.error('The old files could not be deleted:', e))
      if (from !== this.data) await rmdir(from).catch(() => {})
    }
    return problems
  }

  private isOurs(folder: string, id: string): boolean {
    try {
      return readFileSync(join(folder, MARK), 'utf8') === id
    } catch {
      return false
    }
  }

  /** Returns true when the files were copied and the old ones can go. */
  private async bring(from: string, to: string, id: string, onBytes: (bytes: number) => void): Promise<boolean> {
    // Copied before the app was stopped
    if (this.isOurs(to, id)) return existsSync(from)
    if (isEmpty(from)) return false
    if (!isEmpty(to)) throw new Error(`There are other files in ${to}.`)
    await rm(to, { recursive: true, force: true })
    await writeFile(join(from, MARK), id)
    try {
      await rename(from, to)
      return false
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      // Another drive, or Windows with a file still open (by a virus scanner, say): copying works then.
      if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw error
    } finally {
      await rm(join(from, MARK), { force: true }).catch(() => {})
    }
    const half = `${to}.moving`
    await copyTree(from, half, onBytes)
    await writeFile(join(half, MARK), id)
    await rename(half, to)
    return true
  }
}

/** Skips files that are there from an earlier try. */
async function copyTree(from: string, to: string, onBytes: (bytes: number) => void): Promise<void> {
  mkdirSync(to, { recursive: true })
  for (const e of await readdir(from, { withFileTypes: true })) {
    const [source, target] = [join(from, e.name), join(to, e.name)]
    if (e.isDirectory()) await copyTree(source, target, onBytes)
    else if (e.isSymbolicLink()) await symlink(await readlink(source), target).catch((x) => { if (x.code !== 'EEXIST') throw x })
    else if (e.isFile()) {
      const [a, b] = [await stat(source), await stat(target).catch(() => null)]
      // The time is set last, so a file with the right time is complete.
      if (!b || b.size !== a.size || Math.abs(b.mtimeMs - a.mtimeMs) > 2000) {
        await copyFile(source, target)
        if ((await stat(target)).size !== a.size) throw new Error(`${e.name} was not copied completely.`)
        await utimes(target, a.atime, a.mtime)
      }
      onBytes(a.size)
    }
  }
}
