import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface DownloadProgress {
  /** Bytes on disk so far, including an earlier part that was resumed */
  received: number
  /** Bytes in the whole file; undefined when the server does not say */
  total?: number
  /** 0..1; 0 while the total is unknown */
  fraction: number
}

export interface DownloadOptions {
  signal?: AbortSignal
  /** At most about five times a second, and once at the end */
  onProgress?: (progress: DownloadProgress) => void
  sha256?: string
  /** Tries after a lost connection. Each one carries on where the last stopped. */
  retries?: number
  /** Gives up on a silent connection after this long */
  stallMs?: number
}

/** A failure that trying again at once will not fix. The message is meant for people. */
export class DownloadError extends Error {
  override name = 'DownloadError'
}

const partOf = (dest: string): string => `${dest}.part`
const tagOf = (dest: string): string => `${dest}.part.tag`

/** Forgets a half-finished download. */
export async function clearPartial(dest: string): Promise<void> {
  await Promise.all([rm(partOf(dest), { force: true }), rm(tagOf(dest), { force: true })])
}

/** Electron's fetch follows the system's proxy settings; plain Node (tests) has only its own. */
async function fetcher(): Promise<typeof fetch> {
  if (!process.versions.electron) return fetch
  const { net } = await import('electron')
  return ((url: string, init?: RequestInit) => net.fetch(url, init)) as typeof fetch
}

const mb = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.ceil(bytes / 1e6)} MB`)

/** Turns a failed write into a sentence that says what to do. */
export function diskError(error: unknown): Error {
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'ENOSPC' || code === 'EDQUOT') return new DownloadError('The disk is full. Free up some space and try again.')
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
    return new DownloadError('The file could not be saved: no permission to write in the app\'s data folder.')
  return error instanceof Error ? error : new Error(String(error))
}

/**
 * Downloads to `<dest>.part` and renames when complete, so `dest` is either whole or absent.
 * A stopped or failed download carries on from where it was next time. Cancelling throws the signal's reason (an AbortError).
 */
export async function downloadFile(url: string, dest: string, options: DownloadOptions = {}): Promise<void> {
  const { signal, retries = 5 } = options
  await mkdir(dirname(dest), { recursive: true }).catch((e) => { throw diskError(e) })
  let failures = 0
  let lastSize = -1
  for (;;) {
    signal?.throwIfAborted()
    try {
      await attempt(url, dest, options)
      break
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof DownloadError) throw error
      const size = (await stat(partOf(dest)).catch(() => null))?.size ?? 0
      // Only tries without progress count, so a shaky line still gets a big file through.
      failures = size > lastSize ? 1 : failures + 1
      lastSize = size
      if (failures > retries) {
        throw new DownloadError(`The download stopped: the connection to ${new URL(url).hostname} was lost. Check your internet connection and try again.`, { cause: error })
      }
      await pause(Math.min(8000, 400 * 2 ** (failures - 1)), signal)
    }
  }
  if (options.sha256) {
    const hash = createHash('sha256')
    for await (const piece of createReadStream(partOf(dest), { signal })) hash.update(piece)
    if (hash.digest('hex') !== options.sha256.toLowerCase()) {
      await clearPartial(dest)
      throw new DownloadError('The downloaded file is damaged. Try the download again.')
    }
  }
  await rename(partOf(dest), dest).catch((e) => { throw diskError(e) })
  await rm(tagOf(dest), { force: true })
}

async function attempt(url: string, dest: string, { signal, onProgress, stallMs = 45_000 }: DownloadOptions): Promise<void> {
  const part = partOf(dest)
  let have = (await stat(part).catch(() => null))?.size ?? 0
  const tag = have ? await readFile(tagOf(dest), 'utf8').catch(() => '') : ''
  // Without a tag there is no telling whether the part belongs to the same version of the file.
  if (!tag) have = 0

  const stall = new AbortController()
  let timer = setTimeout(() => stall.abort(new Error('No data')), stallMs)
  const alive = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => stall.abort(new Error('No data')), stallMs)
  }
  const either = signal ? AbortSignal.any([signal, stall.signal]) : stall.signal
  try {
    const response = await (await fetcher())(url, {
      signal: either,
      redirect: 'follow',
      headers: have ? { Range: `bytes=${have}-`, 'If-Range': tag } : {}
    })
    alive()
    if (response.status === 416) {
      // The part is not a beginning of this file, or is already all of it: start over.
      await response.body?.cancel().catch(() => {})
      await clearPartial(dest)
      throw new Error('Range refused')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      const host = new URL(url).hostname
      if (response.status === 404 || response.status === 410) throw new DownloadError(`The file is no longer available at ${host}. A newer version of the app may help.`)
      if (response.status === 401 || response.status === 403 || response.status === 407)
        throw new DownloadError(`${host} refused the download (${response.status}). A company network or proxy may be blocking it.`)
      throw new Error(`Server answered ${response.status}`)
    }
    if (/^text\/html/i.test(response.headers.get('content-type') ?? '') && !/\.html?$/i.test(dest))
      throw new DownloadError('A web page came back instead of the file. If this network has a sign-in page, sign in and try again.')

    const resumed = response.status === 206
    const range = /bytes (\d+)-\d+\/(\d+)/.exec(response.headers.get('content-range') ?? '')
    if (resumed && Number(range?.[1]) !== have) {
      await clearPartial(dest)
      throw new Error('Wrong range')
    }
    if (!resumed) have = 0
    const encoded = !!response.headers.get('content-encoding')
    const length = Number(response.headers.get('content-length')) || 0
    const total = resumed ? Number(range![2]) : length && !encoded ? length : undefined

    if (total) {
      const disk = await statfs(dirname(dest)).catch(() => null)
      const free = disk ? disk.bavail * disk.bsize : Infinity
      if (free < total - have + 50e6) throw new DownloadError(`Not enough disk space: ${mb(total - have + 50e6)} is needed and ${mb(free)} is free.`)
    }

    const file = await open(part, resumed ? 'a' : 'w').catch((e) => { throw diskError(e) })
    try {
      const newTag = response.headers.get('etag')
      if (!resumed) {
        // Weak tags may not be used to resume.
        const usable = newTag && !newTag.startsWith('W/') ? newTag : (response.headers.get('last-modified') ?? '')
        await writeFile(tagOf(dest), usable)
      }
      let told = 0
      const tell = (): void => onProgress?.({ received: have, total, fraction: total ? Math.min(1, have / total) : 0 })
      const reader = response.body!.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          alive()
          let at = 0
          while (at < value.length) at += (await file.write(value, at)).bytesWritten
          have += value.length
          if (Date.now() - told >= 200) {
            told = Date.now()
            tell()
          }
        }
      } catch (e) {
        void reader.cancel().catch(() => {})
        throw diskError(e)
      }
      if (total && have !== total) throw new Error(`Got ${have} of ${total} bytes`)
      await file.sync().catch(() => {})
      tell()
    } finally {
      await file.close()
    }
  } finally {
    clearTimeout(timer)
  }
}

const pause = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((done, fail) => {
    const stop = (): void => {
      clearTimeout(timer)
      fail(signal!.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      done()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })
