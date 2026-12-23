import { mkdirSync, readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { DictationEntry } from '@shared/types'

/** Newest first */
export class History {
  private entries: DictationEntry[] = []
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly file: string, private readonly most = 2000) {
    mkdirSync(dirname(file), { recursive: true })
    try {
      const read = JSON.parse(readFileSync(file, 'utf8')) as DictationEntry[]
      if (Array.isArray(read)) this.entries = read
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Dictation history could not be read:', error)
    }
  }

  list = (): DictationEntry[] => this.entries
  add(entry: DictationEntry): void { this.set([entry, ...this.entries].slice(0, this.most)) }
  remove(id: string): void { this.set(this.entries.filter((e) => e.id !== id)) }
  clear(): void { this.set([]) }
  flush = (): Promise<void> => this.writing

  private set(entries: DictationEntry[]): void {
    this.entries = entries
    this.writing = this.writing.then(async () => {
      await writeFile(`${this.file}.new`, JSON.stringify(this.entries), { mode: 0o600 })
      await rename(`${this.file}.new`, this.file)
    }).catch((error) => console.error('Dictation history could not be saved:', error))
  }
}
