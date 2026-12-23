/** Runs in its own process (see process.ts): recognition, or opening a downloaded archive. */
import { createWriteStream } from 'node:fs'
import { mkdir, open, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { checkRanges, decodeRange } from './bz2'
import { detector, Engine } from './engine'
import type { FromUnpacker, FromWorker, ModelFiles, ToUnpacker, ToWorker } from './protocol'
import { Queue } from './queue'
import { PAUSE, Session } from './session'
import { TarReader } from './tar'

const port = process.parentPort

function recognition(): void {
  const send = (m: FromWorker): void => port.postMessage(m)
  const queue = new Queue()
  const jobs = new Map<number, { session: Promise<Session>; last: Promise<void> }>()
  let engine: Promise<Engine> | undefined
  let loaded = ''

  const load = (model: ModelFiles): Promise<Engine> => {
    const key = `${model.id}|${model.encoder}`
    if (engine && loaded === key) return engine
    loaded = key
    // In the queue, so that a model in use is not swapped in the middle of a sentence.
    engine = queue.add(-1, async () => {
      const e = await Engine.load(model)
      await e.rehearse()
      return e
    })
    engine.catch(() => { if (loaded === key) engine = undefined })
    return engine
  }
  const failed = (job: number) => (error: unknown): void => {
    jobs.delete(job)
    send({ type: 'error', job, message: String((error as Error)?.message ?? error) })
  }

  port.on('message', ({ data }: { data: ToWorker }) => {
    const { job } = data
    if (data.type === 'warmUp') {
      load(data.model).then(() => send({ type: 'done', job, segments: [] }), failed(job))
      return
    }
    if (data.type === 'start') {
      const { model, options } = data
      const session = load(model).then(
        (e) =>
          new Session(
            { recognize: (...a) => e.recognize(...a), print: (s) => e.print(s), detect: detector(model.vad, options.live ? PAUSE.live : PAUSE.file, options.live ? 0.4 : 0.25) },
            queue, { ...options, byLanguage: model.kind === 'whisper' || model.kind === 'qwen' }, job, send
          )
      )
      const last = session.then(() => {})
      last.catch(failed(job))
      jobs.set(job, { session, last })
      return
    }
    const entry = jobs.get(job)
    if (!entry) return
    if (data.type === 'cancel') {
      jobs.delete(job)
      void entry.session.then((s) => s.cancel(), () => {})
      return
    }
    // Pieces are dealt with in order, also those that arrive while the model is still loading.
    entry.last = entry.last.then(async () => {
      if (!jobs.has(job)) return
      const session = await entry.session
      if (data.type === 'audio') await session.audio(data.pcm)
      else {
        await session.end()
        jobs.delete(job)
      }
    })
    entry.last.catch((e) => { if (jobs.has(job)) failed(job)(e) })
  })
}

function unpacking(): void {
  const send = (m: FromUnpacker): void => port.postMessage(m)
  const range = async (m: Extract<ToUnpacker, { type: 'range' }>): Promise<void> => {
    const archive = await open(m.archive)
    const out = createWriteStream(m.out)
    const broken = new Promise<never>((_, fail) => out.once('error', fail))
    broken.catch(() => {})
    try {
      let told = 0
      const work = decodeRange(
        archive, m.from, m.to,
        async (data) => {
          // The decoder uses its buffer again, so the bytes are copied.
          if (!out.write(Buffer.from(data))) await Promise.race([new Promise((r) => out.once('drain', r)), broken])
        },
        (bytes) => {
          if (bytes - told > 2e6) send({ type: 'progress', bytes: (told = bytes) })
        }
      )
      const result = await Promise.race([work, broken])
      await Promise.race([new Promise<void>((r) => out.end(r)), broken])
      send({ type: 'range', result })
    } finally {
      await archive.close()
    }
  }
  const joinParts = async (m: Extract<ToUnpacker, { type: 'join' }>): Promise<void> => {
    checkRanges(m.ranges)
    await mkdir(m.folder, { recursive: true })
    const wanted = new Set(m.files)
    for (const f of m.files) await mkdir(dirname(join(m.folder, f)), { recursive: true })
    const tar = new TarReader((path) => {
      const name = path.replace(/^\.\//, '').split('/').slice(1).join('/')
      return wanted.has(name) ? join(m.folder, name) : null
    })
    const buffer = Buffer.alloc(4 << 20)
    for (const part of m.parts) {
      const file = await open(part)
      for (;;) {
        const { bytesRead } = await file.read(buffer)
        if (!bytesRead) break
        await tar.push(buffer.subarray(0, bytesRead))
      }
      await file.close()
      await rm(part)
    }
    await tar.end()
    if (tar.written.length < wanted.size) throw new Error('The archive does not have the expected files.')
    send({ type: 'joined' })
  }
  port.on('message', ({ data }: { data: ToUnpacker }) => {
    void (data.type === 'range' ? range(data) : joinParts(data)).catch((e: NodeJS.ErrnoException) =>
      send({ type: 'error', message: String(e?.message ?? e), code: e?.code })
    )
  })
}

if (process.argv.includes('unpack')) unpacking()
else recognition()
