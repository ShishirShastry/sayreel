import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToBrowser } from './messages'

const LONGEST = 65_536

export interface LinkEvents {
  message(browser: number, text: string): void
  opened(browser: number): void
  closed(browser: number): void
}

/** Where the extension's host reaches the app: a socket that only this person can open, and only with the secret from link.json. */
export class Link {
  private server: Server | undefined
  private browsers = new Map<number, Socket>()
  private next = 1
  private short: string | undefined

  constructor(private readonly folder: string, private readonly start: { program: string; args: string[] }, private readonly events: LinkEvents) {}

  get connected(): boolean {
    return this.browsers.size > 0
  }

  async open(): Promise<void> {
    if (this.server) return
    const secret = randomBytes(32).toString('hex')
    const path = this.place()
    if (process.platform !== 'win32') rmSync(path, { force: true })
    const server = this.server = createServer((socket) => this.greet(socket, secret))
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve)).catch((error) => {
      this.server = undefined
      throw error
    })
    server.on('error', (error) => console.error('The link to the browser failed:', error))
    if (process.platform !== 'win32') chmodSync(path, 0o600)
    // Last, because the host connects as soon as it sees this file.
    const file = join(this.folder, 'link.json')
    writeFileSync(`${file}.new`, JSON.stringify({ path, secret, ...this.start }), { mode: 0o600 })
    renameSync(`${file}.new`, file)
  }

  private place(): string {
    if (process.platform === 'win32') return `\\\\.\\pipe\\sayreel-${randomBytes(16).toString('hex')}`
    const path = join(this.folder, 'link.sock')
    // Systems allow about 100 bytes here.
    return Buffer.byteLength(path) < 100 ? path : join(this.short ??= mkdtempSync(join(tmpdir(), 'sayreel-')), 'link.sock')
  }

  private greet(socket: Socket, secret: string): void {
    let id = 0
    let rest = ''
    const late = setTimeout(() => socket.destroy(), 3000)
    socket.setEncoding('utf8')
    socket.on('data', (data: string) => {
      const lines = (rest + data).split('\n')
      rest = lines.pop()!
      if (rest.length > LONGEST) return void socket.destroy()
      for (const text of lines) {
        if (id) this.events.message(id, text)
        else if (matches(text, secret)) {
          clearTimeout(late)
          this.browsers.set(id = this.next++, socket)
          this.events.opened(id)
        } else return void socket.destroy()
      }
    })
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(late)
      if (id && this.browsers.delete(id)) this.events.closed(id)
    })
  }

  send(message: ToBrowser, to?: number): void {
    for (const [id, socket] of this.browsers) if (!to || to === id) socket.write(`${JSON.stringify(message)}\n`)
  }

  close(): void {
    this.server?.close()
    this.server = undefined
    for (const socket of this.browsers.values()) socket.destroy()
    if (this.short) rmSync(this.short, { recursive: true, force: true })
    this.short = undefined
  }
}

function matches(text: string, secret: string): boolean {
  try {
    const given = Buffer.from(String((JSON.parse(text) as { secret?: unknown }).secret))
    return given.length === secret.length && timingSafeEqual(given, Buffer.from(secret))
  } catch {
    return false
  }
}
