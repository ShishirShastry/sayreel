import { randomBytes } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/** New file, then rename, so that a crash never leaves half a file. */
export async function writeSafely(path: string, data: string | Uint8Array): Promise<void> {
  const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(temp, data, { flush: true })
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

export const readJson = async <T>(path: string): Promise<T | null> => {
  try { return JSON.parse(await readFile(path, 'utf8')) as T } catch { return null }
}

/** The folder of a project. Refuses anything that could point outside the projects folder. */
export function projectFolder(root: string, id: unknown): string {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][\w-]{0,99}$/.test(id)) throw new Error('Unknown video')
  return resolve(join(root, id))
}
