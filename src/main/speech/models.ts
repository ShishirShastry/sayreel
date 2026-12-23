import { existsSync } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { dirname, join } from 'node:path'
import type { ModelInfo } from '@shared/types'
import { clearPartial, diskError, DownloadError, downloadFile } from '../lib/download'
import { modelsChanged, type ModelProvider } from '../models'
import type { RangeResult } from './bz2'
import { startWorker } from './process'
import type { FromUnpacker, ModelFiles, ToUnpacker } from './protocol'

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download'

interface Entry {
  id: string
  kind: ModelFiles['kind']
  name: string
  description: string
  license: string
  sizeMB: number
  /** Bytes of the opened archive */
  unpacked: number
  folder: string
  files: { encoder: string; decoder: string; joiner?: string; tokens: string; bpeVocab?: string; frontend?: string; merges?: string; tokenizerConfig?: string }
  recommended?: boolean
  /** Only shown when it is there already */
  hidden?: boolean
}

const whisper = (size: string): Pick<Entry, 'kind' | 'folder' | 'files' | 'license'> => ({
  kind: 'whisper',
  license: 'MIT',
  folder: `sherpa-onnx-whisper-${size}`,
  files: { encoder: `${size}-encoder.int8.onnx`, decoder: `${size}-decoder.int8.onnx`, tokens: `${size}-tokens.txt` }
})

export const catalog: Entry[] = [
  {
    id: 'parakeet-v3', kind: 'parakeet', name: 'Quick', recommended: true, sizeMB: 465, unpacked: 672e6, license: 'CC BY 4.0',
    description: 'Text appears while you speak. English and 24 other European languages. (Parakeet v3)',
    folder: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
    files: { encoder: 'encoder.int8.onnx', decoder: 'decoder.int8.onnx', joiner: 'joiner.int8.onnx', tokens: 'tokens.txt', bpeVocab: 'bpe.vocab' }
  },
  {
    id: 'qwen3-asr', kind: 'qwen', name: 'Hindi and mixed languages', sizeMB: 838, unpacked: 1000e6, license: 'Apache 2.0',
    description: 'For meetings that go between Hindi and English, and 28 more languages. Slower. (Qwen3-ASR)',
    folder: 'sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25',
    files: {
      frontend: 'conv_frontend.onnx', encoder: 'encoder.int8.onnx', decoder: 'decoder.int8.onnx',
      tokens: 'tokenizer/vocab.json', merges: 'tokenizer/merges.txt', tokenizerConfig: 'tokenizer/tokenizer_config.json'
    }
  },
  {
    id: 'whisper-turbo', name: 'Kannada and other languages', sizeMB: 538, unpacked: 1040e6, ...whisper('turbo'),
    description: 'About 95 languages, also Tamil, Telugu and Malayalam. Slower, and can leave words out. (Whisper turbo)'
  },
  { id: 'whisper-base', name: 'Whisper base', sizeMB: 198, unpacked: 480e6, ...whisper('base'), hidden: true, description: 'Small, for older computers. Makes more mistakes.' },
  { id: 'whisper-tiny', name: 'Whisper tiny', sizeMB: 111, unpacked: 260e6, ...whisper('tiny'), hidden: true, description: 'Very small. For testing.' }
]

/** Used with every speech model: when there is speech, and whose voice it is */
const helpers = {
  vad: { file: 'silero_vad.onnx', url: `${RELEASES}/asr-models/silero_vad.onnx`, size: 643_854 },
  voices: { file: 'nemo_en_titanet_small.onnx', url: `${RELEASES}/speaker-recongition-models/nemo_en_titanet_small.onnx`, size: 40_257_283 }
}
const HELPERS_MB = 39

const parakeetLanguages = new Set(
  'bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk'.split(' ')
)
const qwenOnly = new Set('hi zh yue ar id ja ko th vi tr ms fa mk tl fil'.split(' '))
/** Known by Parakeet but not by Qwen */
const notQwen = new Set('bg hr et lv lt mt sk sl uk'.split(' '))
const knows = (e: Entry, language: string): boolean => {
  if (e.kind === 'whisper' || language === 'auto' || !language) return true
  const code = language.split('-')[0].toLowerCase()
  return parakeetLanguages.has(code) ? e.kind === 'parakeet' || !notQwen.has(code) : e.kind === 'qwen' && qwenOnly.has(code)
}

export class SpeechModels implements ModelProvider {
  private readonly busy = new Map<string, { stop: AbortController; progress: number; work: Promise<void> }>()
  private readonly errors = new Map<string, string>()
  private told = 0

  /** onRemove: called before files go away, so that nothing holds them open (Windows can't delete open files) */
  constructor(private readonly root: string, private readonly onRemove: () => Promise<void>) {}

  private path = (...parts: string[]): string => join(this.root, ...parts)
  private installed = (e: Entry): boolean =>
    Object.values(e.files).every((f) => existsSync(this.path(e.folder, f))) && Object.values(helpers).every((h) => existsSync(this.path(h.file)))

  list(): ModelInfo[] {
    return catalog
      .filter((e) => !e.hidden || this.installed(e))
      .map((e) => {
        const running = this.busy.get(e.id)
        const error = this.errors.get(e.id)
        const ready = !running && this.installed(e)
        return {
          id: e.id, kind: 'speech', name: e.name, description: e.description, license: e.license, recommended: e.recommended,
          sizeMB: e.sizeMB + HELPERS_MB, spaceMB: Math.round(e.sizeMB + HELPERS_MB + (e.unpacked * 1.1 + 100e6) / 1.048576e6),
          state: running ? 'downloading' : ready ? 'ready' : error ? 'error' : 'missing',
          ...(running ? { progress: running.progress } : {}),
          ...(error && !ready && !running ? { error } : {})
        }
      })
  }

  /** The chosen model; another installed one when it is missing or does not know the language. */
  /** `live`: while someone speaks the quick model is used when it surely knows the language; the pass over the whole recording uses the chosen one. */
  pick(preferred: string, language = 'auto', live = false): ModelFiles | null {
    const there = catalog.filter(this.installed)
    const chosen = there.find((e) => e.id === preferred)
    const quick = live && language && language !== 'auto' ? there.find((x) => x.kind === 'parakeet') : undefined
    const e = [quick, chosen, ...there].find((x) => x && knows(x, language)) ?? chosen ?? there[0]
    if (!e) return null
    const file = (name?: string): string | undefined => (name ? this.path(e.folder, name) : undefined)
    return {
      id: e.id, kind: e.kind, encoder: file(e.files.encoder)!, decoder: file(e.files.decoder)!, joiner: file(e.files.joiner),
      tokens: e.kind === 'qwen' ? dirname(file(e.files.tokens)!) : file(e.files.tokens)!, frontend: file(e.files.frontend), bpeVocab: file(e.files.bpeVocab), vad: this.path(helpers.vad.file), voices: this.path(helpers.voices.file)
    }
  }

  download(id: string): Promise<void> {
    const running = this.busy.get(id)
    if (running) return running.work
    const e = this.entry(id)
    if (this.installed(e)) return Promise.resolve()
    const state = { stop: new AbortController(), progress: 0, work: Promise.resolve() }
    this.errors.delete(id)
    this.busy.set(id, state)
    state.work = this.install(e, state.stop.signal, (p) => {
      state.progress = p
      this.changed(false)
    })
      .catch((error: Error) => {
        if (state.stop.signal.aborted) return
        this.errors.set(id, error.message)
        throw error
      })
      .finally(() => {
        this.busy.delete(id)
        this.changed(true)
      })
    this.changed(true)
    return state.work
  }

  /** What was downloaded so far stays, so that the next try carries on from there. */
  cancel(id: string): void {
    this.busy.get(id)?.stop.abort()
  }

  async remove(id: string): Promise<void> {
    const e = this.entry(id)
    this.cancel(id)
    await this.busy.get(id)?.work.catch(() => {})
    this.errors.delete(id)
    await this.onRemove()
    await rm(this.path(e.folder), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    await clearPartial(this.archive(e))
    await rm(this.archive(e), { force: true })
    if (!catalog.some((x) => existsSync(this.path(x.folder))) && !this.busy.size) {
      for (const h of Object.values(helpers)) await rm(this.path(h.file), { force: true })
    }
    this.changed(true)
  }

  private entry(id: string): Entry {
    const e = catalog.find((x) => x.id === id)
    if (!e) throw new Error(`Unknown model: ${id}`)
    return e
  }
  private archive = (e: Entry): string => this.path(`${e.folder}.tar.bz2`)

  private changed(now: boolean): void {
    if (!now && Date.now() - this.told < 300) return
    this.told = Date.now()
    modelsChanged()
  }

  private async install(e: Entry, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<void> {
    await mkdir(this.root, { recursive: true })
    const archiveBytes = e.sizeMB * 1.048576e6
    const all = archiveBytes + helpers.vad.size + helpers.voices.size
    let done = 0
    // Opening the archive is the last tenth.
    const step = (size: number) => (p: { fraction: number }): void => onProgress((0.9 * (done + p.fraction * size)) / all)

    const disk = await statfs(this.root).catch(() => null)
    const have = (await stat(this.archive(e)).catch(() => null) ?? await stat(`${this.archive(e)}.part`).catch(() => null))?.size ?? 0
    const need = archiveBytes - have + e.unpacked * 1.1 + 100e6
    const free = disk ? disk.bavail * disk.bsize : Infinity
    if (free < need) throw new DownloadError(`Not enough disk space: ${(need / 1e9).toFixed(1)} GB is needed and ${(free / 1e9).toFixed(1)} GB is free.`)

    for (const h of Object.values(helpers)) {
      if (!existsSync(this.path(h.file))) await downloadFile(h.url, this.path(h.file), { signal, onProgress: step(h.size) })
      done += h.size
    }
    if (!existsSync(this.archive(e)))
      await downloadFile(`${RELEASES}/asr-models/${e.folder}.tar.bz2`, this.archive(e), { signal, onProgress: step(archiveBytes) })
    onProgress(0.9)
    try {
      await this.unpack(e, signal, (f) => onProgress(0.9 + 0.1 * f))
    } catch (error) {
      // Not worth keeping when it can't be opened; after a cancel or on a full disk it is.
      if (!signal.aborted && /archive/.test(String((error as Error).message))) await rm(this.archive(e), { force: true })
      throw error
    }
    await rm(this.archive(e), { force: true })
  }

  private async unpack(e: Entry, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<void> {
    const archive = this.archive(e)
    const fresh = this.path(`${e.folder}.new`)
    const { size } = await stat(archive)
    const count = Math.min(6, Math.max(1, availableParallelism() - 1))
    const parts = Array.from({ length: count }, (_, i) => `${fresh}.${i}`)
    const clean = async (): Promise<void> => {
      const names = (await readdir(this.root).catch(() => [])).filter((n) => n.startsWith(`${e.folder}.new`))
      await Promise.all(names.map((n) => rm(this.path(n), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })))
    }
    await clean()
    const read = parts.map(() => 0)
    const others = new AbortController()
    const either = AbortSignal.any([signal, others.signal])
    try {
      const jobs = parts.map((out, i) =>
        run({ type: 'range', archive, from: Math.floor((size * i) / count), to: Math.floor((size * (i + 1)) / count), out }, either, (bytes) => {
          read[i] = bytes
          onProgress((0.85 * read.reduce((a, b) => a + b, 0)) / size)
        })
      )
      let ranges: RangeResult[]
      try {
        ranges = (await Promise.all(jobs)).map((m) => (m as Extract<FromUnpacker, { type: 'range' }>).result)
      } catch (error) {
        others.abort()
        await Promise.allSettled(jobs)
        throw error
      }
      await run({ type: 'join', parts, folder: fresh, files: Object.values(e.files), ranges }, signal)
      await rm(this.path(e.folder), { recursive: true, force: true })
      await rename(fresh, this.path(e.folder))
    } finally {
      await clean()
    }
  }
}

/** One step of unpacking, in a process of its own */
function run(message: ToUnpacker, signal: AbortSignal, onProgress?: (bytes: number) => void): Promise<FromUnpacker> {
  return new Promise((done, fail) => {
    if (signal.aborted) return fail(signal.reason)
    const child = startWorker('unpack')
    let answer: (() => void) | undefined
    const stop = (): void => {
      answer ??= () => fail(signal.reason)
      child.kill()
    }
    signal.addEventListener('abort', stop, { once: true })
    child.on('message', (m: FromUnpacker) => {
      if (m.type === 'progress') return onProgress?.(m.bytes)
      answer ??= () => (m.type === 'error' ? fail(diskError(Object.assign(new Error(m.message), { code: m.code }))) : done(m))
      child.kill()
    })
    // Settles only when the process is gone, so that its files are closed.
    child.on('exit', () => {
      signal.removeEventListener('abort', stop)
      if (answer) answer()
      else fail(new Error('Opening the downloaded file stopped unexpectedly. Try the download again.'))
    })
    child.postMessage(message)
  })
}
