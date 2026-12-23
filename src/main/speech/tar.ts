import { open, type FileHandle } from 'node:fs/promises'

/**
 * Takes files out of a tar stream that arrives in pieces. `target` gets the path in the archive and says where the file goes,
 * or null to leave it out. Nothing is written anywhere else, whatever the archive says.
 */
export class TarReader {
  private header = Buffer.alloc(512)
  private filled = 0
  private left = 0
  private padding = 0
  private file: FileHandle | null = null
  private longName: string | null = null
  private collect: Buffer[] | null = null
  private collectType = ''
  readonly written: string[] = []
  finished = false

  constructor(private readonly target: (path: string) => string | null) {}

  async push(data: Uint8Array): Promise<void> {
    let at = 0
    while (at < data.length && !this.finished) {
      if (this.left > 0) {
        const piece = data.subarray(at, at + this.left)
        if (this.file) {
          let n = 0
          while (n < piece.length) n += (await this.file.write(piece, n)).bytesWritten
        } else this.collect?.push(Buffer.from(piece))
        at += piece.length
        this.left -= piece.length
        if (this.left === 0) await this.endEntry()
        continue
      }
      if (this.padding > 0) {
        const skip = Math.min(this.padding, data.length - at)
        this.padding -= skip
        at += skip
        continue
      }
      const piece = data.subarray(at, at + 512 - this.filled)
      this.header.set(piece, this.filled)
      this.filled += piece.length
      at += piece.length
      if (this.filled === 512) {
        this.filled = 0
        await this.startEntry()
      }
    }
  }

  /** Call after the last piece */
  async end(): Promise<void> {
    await this.file?.close()
    this.file = null
    if (!this.finished && (this.left > 0 || this.filled > 0)) throw new Error('The archive ends too early.')
  }

  private text(from: number, length: number): string {
    const bytes = this.header.subarray(from, from + length)
    const zero = bytes.indexOf(0)
    return bytes.subarray(0, zero < 0 ? length : zero).toString('utf8')
  }

  private async startEntry(): Promise<void> {
    if (this.header.every((b) => b === 0)) {
      this.finished = true
      return
    }
    let sum = 0
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : this.header[i]
    if (sum !== parseInt(this.text(148, 8).trim(), 8)) throw new Error('The archive is damaged (file header).')
    const size = parseInt(this.text(124, 12).trim() || '0', 8)
    const type = this.text(156, 1) || '0'
    const prefix = this.text(257, 5) === 'ustar' ? this.text(345, 155) : ''
    this.left = size
    this.padding = (512 - (size % 512)) % 512
    this.collect = null
    if (type === 'L' || type === 'x') {
      if (size > 1e6) throw new Error('The archive is damaged (long name).')
      this.collect = []
      this.collectType = type
    } else {
      const name = this.longName ?? (prefix ? `${prefix}/${this.text(0, 100)}` : this.text(0, 100))
      this.longName = null
      const path = type === '0' ? this.target(name) : null
      if (path) {
        this.file = await open(path, 'w')
        this.written.push(path)
      }
    }
    if (size === 0) await this.endEntry()
  }

  private async endEntry(): Promise<void> {
    if (this.file) {
      await this.file.sync().catch(() => {})
      await this.file.close()
      this.file = null
    } else if (this.collect) {
      const text = Buffer.concat(this.collect).toString('utf8')
      this.longName = this.collectType === 'L' ? text.replace(/\0+$/, '') : (/\d+ path=(.*)\n/.exec(text)?.[1] ?? this.longName)
      this.collect = null
    }
  }
}
