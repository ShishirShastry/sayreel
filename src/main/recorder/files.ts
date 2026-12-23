import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { open, rename, rm, type FileHandle } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { app, clipboard, ClipboardItem, dialog, nativeImage } from 'electron'
import type { Context } from '../context'

const kinds = { mp4: 'Video', webm: 'Video', mov: 'Video', gif: 'Animated picture', png: 'Picture', m4a: 'Sound', wav: 'Sound', srt: 'Captions' } as const

/** Writes one file in pieces, at any position. Nothing appears at `path` before it is complete. */
export class PartFile {
  private queue: Promise<unknown> = Promise.resolve()
  private constructor(readonly path: string, private temp: string, private file: FileHandle) {}

  static async create(path: string): Promise<PartFile> {
    const temp = join(dirname(path), `.${basename(path)}.${randomBytes(4).toString('hex')}.part`)
    return new PartFile(path, temp, await open(temp, 'wx'))
  }

  write(data: Uint8Array, position: number): Promise<void> {
    if (!(data instanceof Uint8Array) || !Number.isSafeInteger(position) || position < 0) return Promise.reject(new Error('Bad piece of file'))
    const done = this.queue.then(async () => {
      for (let at = 0; at < data.length;) at += (await this.file.write(data, at, data.length - at, position + at)).bytesWritten
    })
    this.queue = done.catch(() => {})
    return done
  }

  async end(ok: boolean): Promise<void> {
    await this.queue
    try {
      if (ok) await this.file.sync()
      await this.file.close()
      if (ok) await rename(this.temp, this.path)
    } finally {
      await rm(this.temp, { force: true })
    }
  }
}

export function registerFiles(ctx: Context): void {
  // A window only ever holds a token. The path was chosen by the person and stays here.
  const saving = new Map<string, PartFile>()
  const get = (token: string): PartFile => {
    const file = saving.get(token)
    if (!file) throw new Error('This file is no longer being saved.')
    return file
  }

  ctx.handle('files:beginSave', async (suggestedName, ext) => {
    if (!Object.hasOwn(kinds, ext)) throw new Error('Unknown kind of file')
    const name = String(suggestedName).replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Video'
    const options = {
      defaultPath: join(app.getPath(ext === 'png' ? 'pictures' : ext === 'm4a' || ext === 'wav' ? 'music' : 'videos'), `${name.replace(new RegExp(`\\.${ext}$`, 'i'), '')}.${ext}`),
      filters: [{ name: kinds[ext], extensions: [ext] }]
    }
    const parent = ctx.getWindow('main')
    const { canceled, filePath } = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options)
    if (canceled || !filePath) return null
    // The dialog asked about replacing the name it knows. With the ending added it may be another file: never replace that one.
    let path = filePath
    if (extname(filePath).toLowerCase() !== `.${ext}`) for (let n = 1; n === 1 || existsSync(path); n++) path = `${filePath}${n > 1 ? ` ${n}` : ''}.${ext}`
    const token = randomUUID()
    saving.set(token, await PartFile.create(path).catch(() => { throw new Error('This folder can’t be written to. Choose another one.') }))
    return { token, path }
  })
  ctx.handle('files:write', (token, data, position) =>
    get(token).write(data, position).catch((error: NodeJS.ErrnoException) => {
      throw new Error(error.code === 'ENOSPC' ? 'The disk is full. Free some space and export again.' : `The file could not be written: ${error.message}`)
    }))
  ctx.handle('files:endSave', async (token, ok) => {
    const file = get(token)
    saving.delete(token)
    await file.end(ok === true)
  })
  ctx.handle('files:copyImage', async (png) => {
    if (nativeImage.createFromBuffer(Buffer.from(png)).isEmpty()) throw new Error('The picture could not be copied.')
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })])
  })

  const dropAll = async (): Promise<void> => {
    const open = [...saving.values()]
    saving.clear()
    await Promise.allSettled(open.map((f) => f.end(false)))
  }
  ctx.onQuit(dropAll)
}
