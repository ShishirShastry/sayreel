import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { ModelInfo } from '@shared/types'
import { clearPartial, downloadFile } from '../lib/download'
import { modelsChanged, type ModelProvider } from '../models'

interface Entry extends Pick<ModelInfo, 'id' | 'name' | 'description' | 'license' | 'sizeMB' | 'recommended'> {
  file: string
  url: string
  sha256?: string
  /** Only translates */
  translator?: boolean
}

export const catalog: Entry[] = [
  {
    id: 'gemma4-e4b', name: 'Gemma 4 E4B', recommended: true, license: 'Apache 2.0', sizeMB: 4215,
    description: 'Summaries, answers and the best translations into Hindi and Kannada. Best with 16 GB of memory.',
    file: 'gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf',
    url: 'https://huggingface.co/unsloth/gemma-4-E4B-it-qat-GGUF/resolve/main/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf',
    sha256: 'df0fd4ee07072c607c29a0a1cb4f98918426cca12f45a2776bdd6ee6d09a4de3'
  },
  {
    id: 'qwen3.5-4b', name: 'Qwen 3.5 4B', license: 'Apache 2.0', sizeMB: 2850,
    description: 'Writes good summaries and answers. Often wrong in Kannada. Best with 16 GB of memory.',
    file: 'Qwen_Qwen3.5-4B-Q4_K_S.gguf',
    url: 'https://huggingface.co/bartowski/Qwen_Qwen3.5-4B-GGUF/resolve/main/Qwen_Qwen3.5-4B-Q4_K_S.gguf',
    sha256: '3a6e5e8144696a87d17f136b06fce7fe5008a42737938056df13e11ddba4a01b'
  },
  {
    id: 'qwen3.5-2b', name: 'Qwen 3.5 2B', license: 'Apache 2.0', sizeMB: 1280,
    description: 'Smaller and faster, for computers with 8 GB of memory. Misses more details.',
    file: 'Qwen3.5-2B-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf'
  },
  {
    id: 'hy-mt3-7b', name: 'Hy-MT3 7B', translator: true, license: 'Apache 2.0', sizeMB: 5150,
    description: 'Made only for translating, between 102 languages. More accurate, but slower. Best with 16 GB of memory.',
    file: 'Hy-MT3-7B-Q4_K_M.gguf',
    url: 'https://huggingface.co/tencent/Hy-MT3-7B-GGUF/resolve/main/Hy-MT3-7B-Q4_K_M.gguf'
  }
]

export class TextModels implements ModelProvider {
  private readonly busy = new Map<string, { stop: AbortController; progress: number; work: Promise<void> }>()
  private readonly errors = new Map<string, string>()
  private told = 0

  /** onRemove: called before a file goes away, because Windows can't delete open files */
  constructor(private readonly root: string, private readonly onRemove: () => Promise<void>, private readonly entries: Entry[] = catalog) {}

  private path = (e: Entry): string => join(this.root, e.file)

  list(): ModelInfo[] {
    return this.entries.map(({ file: _file, url: _url, sha256: _sha, translator, ...e }, i) => {
      const running = this.busy.get(e.id)
      const error = this.errors.get(e.id)
      const ready = !running && existsSync(this.path(this.entries[i]!))
      return {
        ...e, kind: translator ? 'translation' : 'text',
        state: running ? 'downloading' : ready ? 'ready' : error ? 'error' : 'missing',
        ...(running ? { progress: running.progress } : {}),
        ...(error && !ready && !running ? { error } : {})
      }
    })
  }

  /** Path of the chosen model, or of another installed one */
  pick(preferred: string): string | null {
    const there = this.entries.filter((e) => !e.translator && existsSync(this.path(e)))
    const e = there.find((x) => x.id === preferred) ?? there[0]
    return e ? this.path(e) : null
  }

  /** The model made for translating, when it is there */
  translator(): string | null {
    const e = this.entries.find((x) => x.translator && existsSync(this.path(x)))
    return e ? this.path(e) : null
  }

  download(id: string): Promise<void> {
    const running = this.busy.get(id)
    if (running) return running.work
    const e = this.entry(id)
    if (existsSync(this.path(e))) return Promise.resolve()
    const state = { stop: new AbortController(), progress: 0, work: Promise.resolve() }
    this.errors.delete(id)
    this.busy.set(id, state)
    state.work = downloadFile(e.url, this.path(e), {
      signal: state.stop.signal, sha256: e.sha256,
      onProgress: (p) => {
        state.progress = p.fraction
        this.changed(false)
      }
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
    await rm(this.path(e), { force: true, maxRetries: 5, retryDelay: 200 })
    await clearPartial(this.path(e))
    this.changed(true)
  }

  private entry(id: string): Entry {
    const e = this.entries.find((x) => x.id === id)
    if (!e) throw new Error(`Unknown model: ${id}`)
    return e
  }

  private changed(now: boolean): void {
    if (!now && Date.now() - this.told < 300) return
    this.told = Date.now()
    modelsChanged()
  }
}
