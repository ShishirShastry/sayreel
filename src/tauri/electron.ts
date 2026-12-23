/**
 * Stands in for the module "electron" when the app runs in the Tauri shell (shell/). It has only what src/main uses, with the
 * same names and behaviour, so that both shells share one app. The system's side of each call is shell/src/native.rs.
 */
import { fork, spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { findHelper } from '../main/recorder/helper'
import { ask, askNow, listen, send, tell } from './link'
import { pack, unpack } from './pack'

export interface Rectangle { x: number; y: number; width: number; height: number }
interface Point { x: number; y: number }
export interface Display { id: number; label: string; bounds: Rectangle; workArea: Rectangle; scaleFactor: number; physical: Rectangle; primary: boolean }
type Options = Record<string, unknown> & Partial<Rectangle>
interface State { bounds: Rectangle; visible: boolean; minimized: boolean; maximized: boolean; fullscreen: boolean; focused: boolean }

const shell_ = JSON.parse(process.env.SAYREEL_SHELL ?? '{}') as { packaged: boolean; resources: string; program: string; pid: number }
const mac = process.platform === 'darwin'
const windows = process.platform === 'win32'

// ---------- The app ----------
class App extends EventEmitter {
  name = 'Sayreel'
  isPackaged = shell_.packaged
  private paths = new Map<string, string>()
  private ending = false
  commandLine = { appendSwitch() {}, getSwitchValue: () => '' }
  getName = (): string => this.name
  getAppPath = (): string => (this.isPackaged ? join(shell_.resources, 'app') : process.cwd())
  setPath(name: string, path: string): void { this.paths.set(name, path) }
  getPath(name: string): string {
    const known = this.paths.get(name)
    if (known) return known
    const home = homedir()
    if (name === 'userData') {
      return join(mac ? join(home, 'Library/Application Support') : windows ? process.env.APPDATA ?? join(home, 'AppData/Roaming') : process.env.XDG_CONFIG_HOME || join(home, '.config'), 'Sayreel')
    }
    if (name === 'temp') return tmpdir()
    if (name === 'home') return home
    const folders: Record<string, [string, string]> = { pictures: ['Pictures', 'XDG_PICTURES_DIR'], videos: [mac ? 'Movies' : 'Videos', 'XDG_VIDEOS_DIR'], documents: ['Documents', 'XDG_DOCUMENTS_DIR'], downloads: ['Downloads', 'XDG_DOWNLOAD_DIR'], desktop: ['Desktop', 'XDG_DESKTOP_DIR'] }
    const [plain, xdg] = folders[name] ?? ['', '']
    if (process.platform === 'linux') {
      try {
        const line = new RegExp(`^${xdg}="(.+)"`, 'm').exec(readFileSync(join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'user-dirs.dirs'), 'utf8'))
        if (line) return line[1].replace('$HOME', home)
      } catch { /* not set */ }
    }
    return join(home, plain)
  }
  whenReady = (): Promise<void> => Promise.resolve()
  requestSingleInstanceLock = (): boolean => true // the shell does this before it starts us
  getAppMetrics = (): { pid: number }[] => [{ pid: shell_.pid }]
  relaunch(o: { args?: string[]; execPath?: string } = {}): void {
    this.once('gone', () => {
      const child = spawn(o.execPath ?? shell_.program, o.args ?? [], { detached: true, stdio: 'ignore' })
      child.unref()
    })
  }
  quit(): void {
    if (this.ending) return
    let stopped = false
    this.emit('before-quit', { preventDefault: () => { stopped = true } })
    if (!stopped) this.exit(0)
  }
  exit(code = 0): void {
    if (this.ending) return
    this.ending = true
    this.emit('gone')
    send({ t: 'call', id: 0, op: 'exit', a: { code } })
    setTimeout(() => process.exit(code), 200)
  }
  getLoginItemSettings = (): { wasOpenedAtLogin: boolean } => ({ wasOpenedAtLogin: false })
  setLoginItemSettings({ openAtLogin, args = [] }: { openAtLogin: boolean; args?: string[] }): void {
    if (windows) {
      const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
      spawn('reg.exe', openAtLogin ? ['add', key, '/v', 'Sayreel', '/t', 'REG_SZ', '/d', `"${shell_.program}" ${args.join(' ')}`, '/f'] : ['delete', key, '/v', 'Sayreel', '/f'], { windowsHide: true, stdio: 'ignore' })
    } else if (mac) {
      const file = join(homedir(), 'Library/LaunchAgents/app.sayreel.desktop.plist')
      if (!openAtLogin) return void rm(file, { force: true })
      const text = (s: string): string => `<string>${s.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</string>`
      void import('node:fs').then(({ mkdirSync, writeFileSync }) => {
        mkdirSync(join(homedir(), 'Library/LaunchAgents'), { recursive: true })
        writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>app.sayreel.desktop</string><key>RunAtLoad</key><true/><key>ProgramArguments</key><array>${[shell_.program, ...args].map(text).join('')}</array></dict></plist>\n`)
      })
    }
  }
}
export const app = new App()

// ---------- Screens ----------
/** The numbers that our capture program and the system use for the screens, by their corner */
const screenIds = new Map<string, number>()
const cornerOf = (r: Point): string => `${Math.round(r.x)},${Math.round(r.y)}`

class Screen {
  getAllDisplays(): Display[] {
    const all = askNow<(Omit<Display, 'id'>)[]>('displays').v
    // The program gives places as its system does: points on a Mac, pixels elsewhere.
    return all.map((d, i) => ({ ...d, label: d.label ?? '', id: screenIds.get(cornerOf(mac ? d.bounds : d.physical)) ?? i + 1 }))
  }
  getPrimaryDisplay(): Display {
    const all = this.getAllDisplays()
    return all.find((d) => d.primary) ?? all[0]
  }
  getCursorScreenPoint(): Point {
    const p = askNow<Point>('cursor').v
    const all = this.getAllDisplays()
    const d = all.find(({ physical: r }) => p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height) ?? all[0]
    return { x: Math.round(p.x / d.scaleFactor), y: Math.round(p.y / d.scaleFactor) }
  }
  getDisplayNearestPoint(p: Point): Display {
    const away = ({ bounds: r }: Display): number => Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.width), Math.max(r.y - p.y, 0, p.y - r.y - r.height))
    return this.getAllDisplays().reduce((best, d) => (away(d) < away(best) ? d : best))
  }
  getDisplayMatching(r: Rectangle): Display {
    const shared = ({ bounds: b }: Display): number => Math.max(0, Math.min(r.x + r.width, b.x + b.width) - Math.max(r.x, b.x)) * Math.max(0, Math.min(r.y + r.height, b.y + b.height) - Math.max(r.y, b.y))
    return this.getAllDisplays().reduce((best, d) => (shared(d) > shared(best) ? d : best))
  }
  dipToScreenPoint(p: Point): Point {
    const d = this.getDisplayNearestPoint(p)
    return { x: Math.round(p.x * d.scaleFactor), y: Math.round(p.y * d.scaleFactor) }
  }
  screenToDipRect(_: unknown, r: Rectangle): Rectangle {
    const all = this.getAllDisplays()
    const { scaleFactor: s } = all.find(({ physical: b }) => r.x + r.width / 2 >= b.x && r.y + r.height / 2 >= b.y && r.x + r.width / 2 < b.x + b.width && r.y + r.height / 2 < b.y + b.height) ?? all[0]
    return { x: Math.round(r.x / s), y: Math.round(r.y / s), width: Math.round(r.width / s), height: Math.round(r.height / s) }
  }
}
export const screen = new Screen()

// ---------- Windows ----------
let made = 0
/** Windows that only record and are never shown */
const recording = /window=(meeting|recorder)-capture/
const all = new Map<string, BrowserWindow>()

class WebContents extends EventEmitter {
  private handled = new Map<string, unknown>()
  constructor(private readonly window: BrowserWindow, readonly id: number) { super() }
  getURL = (): string => this.window.url
  send(event: string, payload: unknown): void { send({ t: 'event', w: [this.window.label] }, pack([event, payload])) }
  executeJavaScript = async (code: string): Promise<unknown> => (await ask('window.eval', { w: this.window.label, code })).v
  insertText = async (text: string): Promise<void> => void await this.executeJavaScript(`document.execCommand('insertText', false, ${JSON.stringify(text)})`)
  setWindowOpenHandler(fn: unknown): void { this.handled.set('open', fn) }
}

export class BrowserWindow extends EventEmitter {
  static getAllWindows = (): BrowserWindow[] => [...all.values()]
  static getFocusedWindow = (): BrowserWindow | null => [...all.values()].find((w) => w.state.focused) ?? null
  readonly id = ++made
  readonly label = `w${this.id}`
  readonly webContents = new WebContents(this, this.id)
  url = ''
  private gone = false
  private early: [string, object][] | null = []
  private loaded?: () => void
  private normal: Rectangle
  state: State

  constructor(private readonly options: Options = {}) {
    super()
    const { x = 0, y = 0, width = 800, height = 600 } = options
    this.normal = { x, y, width, height }
    this.state = { bounds: this.normal, visible: false, minimized: false, maximized: false, fullscreen: false, focused: false }
    all.set(this.label, this)
  }
  async loadURL(url: string): Promise<void> {
    this.url = url
    const base = await media
    const page = url.startsWith('data:') ? url : `index.html${new URL(url).search}`
    return new Promise((done, fail) => {
      this.loaded = done
      this.once('closed', () => fail(new Error('The window was closed')))
      ask('window.create', { w: this.label, url: page, media: base, unseen: recording.test(url), options: { ...this.options, ...this.normal, x: this.options.x, y: this.options.y } }).then(() => {
        const early = this.early ?? []
        this.early = null
        if (this.gone) return tell('window.destroy', { w: this.label })
        for (const [what, a] of early) this.act(what, a)
      }).catch((error: Error) => {
        this.onClosed()
        fail(error)
      })
    })
  }
  /** What the shell tells of this window */
  hear(event: string, state?: State): void {
    if (state) this.keep(state)
    if (event === 'closed') return this.onClosed()
    if (event === 'loaded') {
      this.emit('ready-to-show')
      this.loaded?.()
    } else if (event === 'close') {
      let stopped = false
      this.emit('close', { preventDefault: () => { stopped = true } })
      if (!stopped) this.destroy()
    } else if (event === 'crashed') this.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    else this.emit(event)
  }
  private keep(state: State): void {
    const left = this.state.fullscreen && !state.fullscreen
    this.state = state
    if (!state.maximized && !state.minimized && !state.fullscreen) this.normal = state.bounds
    if (left) this.emit('leave-full-screen')
  }
  private onClosed(): void {
    if (this.gone) return
    this.gone = true
    all.delete(this.label)
    this.emit('closed')
  }
  private act(what: string, a: object = {}): void {
    if (this.gone) return
    // Asked before the window is there, for example to stay on top
    if (this.early) return void this.early.push([what, a])
    ask<State>(`window.${what}`, { w: this.label, ...a }).then(({ v }) => { if (!this.gone && v?.bounds) this.keep(v) }, (error: Error) => { if (!this.gone) console.error(`${what}:`, error.message) })
  }
  private seen(visible: boolean, focused: boolean): void {
    const was = this.state.visible
    this.state = { ...this.state, visible, focused }
    if (was !== visible) this.emit(visible ? 'show' : 'hide')
  }
  show(): void { this.act('show'); this.seen(true, true) }
  showInactive(): void { this.act('show', { on: false }); this.seen(true, this.state.focused) }
  hide(): void { this.act('hide'); this.seen(false, false) }
  focus(): void { this.act('focus') }
  close(): void { this.hear('close') }
  destroy(): void {
    if (this.gone) return
    this.act('destroy')
    this.onClosed()
  }
  isDestroyed = (): boolean => this.gone
  isVisible = (): boolean => this.state.visible && !this.state.minimized
  isMinimized = (): boolean => this.state.minimized
  isMaximized = (): boolean => this.state.maximized
  isFullScreen = (): boolean => this.state.fullscreen
  isFocused = (): boolean => this.state.focused
  restore(): void { this.state = { ...this.state, minimized: false }; this.act('restore') }
  minimize(): void { this.act('minimize') }
  maximize(): void { this.act('maximize') }
  setFullScreen(on: boolean): void { this.act('fullscreen', { on }) }
  moveTop(): void { this.act('raise') }
  getBounds = (): Rectangle => this.state.bounds
  getNormalBounds = (): Rectangle => this.normal
  setBounds(b: Partial<Rectangle>): void { this.state = { ...this.state, bounds: { ...this.state.bounds, ...b } }; this.act('place', this.state.bounds) }
  setContentSize(width: number, height: number): void { this.setBounds({ width, height }) }
  setPosition(x: number, y: number): void { this.state = { ...this.state, bounds: { ...this.state.bounds, x, y } }; this.act('place', { x, y }) }
  setAlwaysOnTop(on: boolean, level?: string): void { this.act('top', { on, level }) }
  setVisibleOnAllWorkspaces(on: boolean, options?: { visibleOnFullScreen?: boolean }): void { this.act('everywhere', { on, full: options?.visibleOnFullScreen }) }
  setContentProtection(on: boolean): void { this.act('protect', { on }) }
  setBackgroundColor(color: string): void { this.act('color', { color }) }
  /** Our capture program leaves out our own windows by itself. */
  getMediaSourceId = (): string => 'window:0:0'
}
export const webContents = { fromFrame: () => undefined }

// ---------- Requests of the pages ----------
type Handler = (event: { senderFrame: { url: string } }, ...args: unknown[]) => unknown
const handlers = new Map<string, Handler>()
export const ipcMain = {
  handle: (channel: string, fn: Handler): void => void handlers.set(channel, fn),
  removeHandler: (channel: string): void => void handlers.delete(channel)
}

async function answer(n: number, label: string, body: Buffer): Promise<void> {
  try {
    const window = all.get(label)
    const [, channel, args] = unpack(body) as [string, string, unknown[]]
    const fn = handlers.get(channel)
    if (!window || !fn) throw new Error('This part of the app is not ready yet')
    send({ t: 'reply', n }, pack(await fn({ senderFrame: { url: window.url } }, ...args)))
  } catch (error) {
    send({ t: 'reply', n, e: error instanceof Error ? error.message : String(error) })
  }
}

/** The address of recordings. WebKitGTK plays nothing from an address of our own, so there a small server on this computer gives them, behind a secret. */
export const protocol = {
  registerSchemesAsPrivileged(): void {},
  folders: (all: Record<string, string>): void => tell('media', all),
  handle(_: string, fn: (request: Request) => Promise<Response>): void {
    if (process.platform !== 'linux') return
    const secret = randomBytes(24).toString('hex')
    const server = createServer((request, response) => {
      void (async () => {
        const [, given, area, ...rest] = (request.url ?? '').split('/')
        if (given !== secret || !/^127\.0\.0\.1:\d+$/.test(request.headers.host ?? '')) return response.writeHead(403).end()
        const { range } = request.headers
        const got = await fn(new Request(`sayreel-media://${area}/${rest.join('/')}`, { method: request.method, headers: range ? { range } : {} }))
        // The names are small, as fromEntries gives them: twice the same header would count as none.
        response.writeHead(got.status, { ...Object.fromEntries(got.headers), 'access-control-allow-origin': 'tauri://localhost', 'access-control-expose-headers': 'Content-Range, Content-Length', 'access-control-allow-headers': 'range' })
        if (!got.body) return response.end()
        const body = Readable.fromWeb(got.body as never)
        body.on('error', () => response.destroy()).pipe(response).on('close', () => body.destroy())
      })().catch((error) => { console.error('A recording could not be read:', error); response.destroy() })
    })
    media = new Promise((done, fail) => {
      server.on('error', fail)
      server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as { port: number }).port}/${secret}/`))
    })
    void media.then((base) => { (globalThis as { sayreelMedia?: string }).sayreelMedia = base })
  }
}
let media = Promise.resolve(windows ? 'http://sayreel-media.localhost/' : 'sayreel-media://')
if (windows) (globalThis as { sayreelMedia?: string }).sayreelMedia = 'http://sayreel-media.localhost/'

// ---------- Pictures ----------
type Size = { width: number; height: number }
export class NativeImage {
  private pages: { scaleFactor: number; png: Buffer }[] = []
  template = false
  constructor(private pixels: Buffer = Buffer.alloc(0), private size: Size = { width: 0, height: 0 }) {}
  isEmpty = (): boolean => !this.pixels.length && !this.pages.length
  getSize = (): Size => this.size
  toBitmap = (): Buffer => Buffer.from(this.pixels)
  toPNG = (): Buffer => (this.pixels.length ? askNow('image.png', this.size, this.pixels).body : this.pages.at(-1)?.png ?? Buffer.alloc(0))
  toJPEG = (quality: number): Buffer => askNow('image.jpeg', { ...this.size, quality }, this.pixels).body
  toDataURL = (): string => `data:image/png;base64,${this.toPNG().toString('base64')}`
  crop(r: Rectangle): NativeImage {
    const out = Buffer.allocUnsafe(r.width * r.height * 4)
    for (let y = 0; y < r.height; y++) {
      const at = ((r.y + y) * this.size.width + r.x) * 4
      this.pixels.copy(out, y * r.width * 4, at, at + r.width * 4)
    }
    return new NativeImage(out, { width: r.width, height: r.height })
  }
  resize(to: Partial<Size>): NativeImage {
    const { width, height } = this.size
    const size = { width: Math.round(to.width ?? (width * to.height!) / height), height: Math.round(to.height ?? (height * to.width!) / width) }
    return new NativeImage(askNow('image.resize', { width, height, toWidth: size.width, toHeight: size.height }, this.pixels).body, size)
  }
  addRepresentation({ scaleFactor, buffer }: { scaleFactor: number; buffer: Buffer }): void { this.pages.push({ scaleFactor, png: buffer }) }
  setTemplateImage(on: boolean): void { this.template = on }
}
const decoded = (bytes: Buffer): NativeImage => {
  try {
    const { v, body } = askNow<Size>('image.decode', {}, bytes)
    return new NativeImage(body, v)
  } catch {
    return new NativeImage()
  }
}
export const nativeImage = {
  createEmpty: () => new NativeImage(),
  createFromPath: (path: string) => decoded(readFileSync(path)),
  createFromBuffer: decoded,
  createFromBitmap: (pixels: Buffer, { width, height }: Size) => new NativeImage(pixels, { width, height })
}

ipcMain.handle('shell:webp', async (_, png, quality) => new Uint8Array((await ask('image.webp', { quality }, png as Uint8Array)).body))

// ---------- What is on the screen ----------
const helper = () => findHelper({
  platform: process.platform, packaged: app.isPackaged, resources: shell_.resources, node: process.execPath,
  roots: [app.getAppPath()], override: process.env.SAYREEL_CAPTURE_HELPER
})
interface Listed {
  displays: { id: string | number; name: string; bounds: Rectangle; thumbnail?: string }[]
  windows: { id: string | number; title: string; app: string; bounds: Rectangle; thumbnail?: string }[]
}
function program(args: string[]): Promise<string> {
  const h = helper()
  if (!h) return Promise.reject(new Error('The program that reads the screen is missing'))
  return new Promise((done, fail) => {
    const child = spawn(h.file, [...h.args, ...args], { env: { ...process.env, ...h.env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let problem = ''
    child.stdout.setEncoding('utf8').on('data', (t: string) => { out += t })
    child.stderr.setEncoding('utf8').on('data', (t: string) => { problem = (problem + t).slice(-2000) })
    child.on('error', fail)
    child.on('close', (code) => {
      const last = out.trim().split('\n').at(-1) ?? ''
      if (code === 0) done(last)
      else fail(new Error((/"message":"([^"]*)"/.exec(last) ?? /"message":"([^"]*)"/.exec(problem))?.[1] ?? 'The screen could not be read.'))
    })
  })
}
async function list(thumbnails?: Size): Promise<Listed> {
  const found = JSON.parse(await program(['--list', '--exclude-pid', String(shell_.pid), ...(thumbnails ? ['--thumbnails', `${thumbnails.width}x${thumbnails.height}`] : [])])) as Listed
  screenIds.clear()
  for (const d of found.displays) screenIds.set(cornerOf(d.bounds), Number(d.id))
  return found
}
let stills = 0
async function still(kind: 'display' | 'window', id: string | number, max: Size): Promise<NativeImage> {
  const file = join(tmpdir(), `sayreel-${process.pid}-${Date.now()}-${++stills}.png`)
  try {
    await program(['--still', `--${kind}`, String(id), '--max', `${max.width}x${max.height}`, '--output', file, '--exclude-pid', String(shell_.pid)])
    return decoded(await readFile(file))
  } catch (error) {
    console.error(`No picture of ${kind} ${id}:`, error)
    return new NativeImage()
  } finally {
    await rm(file, { force: true })
  }
}
export const desktopCapturer = {
  async getSources({ types, thumbnailSize = { width: 150, height: 150 } }: { types: ('screen' | 'window')[]; thumbnailSize?: Size; fetchWindowIcons?: boolean }) {
    const none = !thumbnailSize.width || !thumbnailSize.height
    // Small pictures come with the list, as JPEG. Others are screenshots, which must be exact.
    const small = thumbnailSize.width <= 480 && thumbnailSize.height <= 300
    const found = await list(none || !small ? undefined : thumbnailSize)
    const picture = async (kind: 'display' | 'window', s: { id: string | number; thumbnail?: string }): Promise<NativeImage> =>
      none ? new NativeImage() : small ? (s.thumbnail ? decoded(Buffer.from(s.thumbnail, 'base64')) : new NativeImage()) : still(kind, s.id, thumbnailSize)
    return Promise.all([
      ...(types.includes('screen') ? found.displays : []).map(async (d) => ({ id: `screen:${d.id}:0`, name: d.name, display_id: String(d.id), thumbnail: await picture('display', d), appIcon: null })),
      ...(types.includes('window') ? found.windows : []).map(async (w) => ({ id: `window:${w.id}:0`, name: w.title || w.app, display_id: '', thumbnail: await picture('window', w), appIcon: null }))
    ])
  }
}

// ---------- The computer's sound ----------
const sounds = new Map<number, ChildProcess>()
let sound = 0
ipcMain.handle('shell:soundStart', async () => {
  const h = helper()
  if (!h) throw new Error('The program that hears the computer’s sound is missing')
  const id = ++sound
  const child = spawn(h.file, [...h.args, '--sound', '--exclude-pid', String(shell_.pid)], { env: { ...process.env, ...h.env }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  sounds.set(id, child)
  child.stdin.on('error', () => {})
  let problem = ''
  child.stderr.setEncoding('utf8').on('data', (t: string) => { problem = (problem + t).slice(-2000) })
  return new Promise((done, fail) => {
    let head = false
    let rest = Buffer.alloc(0)
    child.on('error', fail)
    child.on('close', () => {
      sounds.delete(id)
      if (!head) fail(new Error(/"message":"([^"]*)"/.exec(problem)?.[1] ?? 'The computer’s sound can’t be recorded here.'))
      else for (const w of all.values()) w.webContents.send('shell:soundEnded', { id })
    })
    child.stdout.on('data', (data: Buffer) => {
      rest = Buffer.concat([rest, data])
      if (!head) {
        const end = rest.indexOf(10)
        if (end < 0) return
        const { rate } = JSON.parse(rest.toString('utf8', 0, end)) as { rate: number }
        head = true
        rest = rest.subarray(end + 1)
        done({ id, rate })
      }
      const whole = rest.length - (rest.length % 8)
      if (!whole) return
      const samples = new Float32Array(new Uint8Array(rest.subarray(0, whole)).buffer)
      rest = Buffer.from(rest.subarray(whole))
      for (const w of all.values()) if (recording.test(w.url)) w.webContents.send('shell:sound', { id, samples })
    })
  })
})
ipcMain.handle('shell:soundStop', (_, id) => {
  const child = sounds.get(id as number)
  child?.stdin?.end()
  setTimeout(() => child?.kill(), 1000).unref()
})

// ---------- Clipboard ----------
type Data = Record<string, Blob | string>
export class ClipboardItem {
  readonly types: string[]
  constructor(private readonly data: Data) { this.types = Object.keys(data) }
  getType = async (type: string): Promise<Blob> => (typeof this.data[type] === 'string' ? new Blob([this.data[type]], { type }) : this.data[type] as Blob)
}
const FILES = 'text/uri-list'
const boardWriter = (selection: boolean) => async (text: string): Promise<void> => void await ask('clipboard.write', { text, selection })
export const clipboard = {
  readText: async (): Promise<string> => (await ask<string>('clipboard.readText')).v,
  writeText: boardWriter(false),
  selection: process.platform === 'linux' ? { writeText: boardWriter(true) } : undefined,
  clear: async (): Promise<void> => void await ask('clipboard.clear'),
  async read(): Promise<ClipboardItem[]> {
    const { v, body } = await ask<{ text?: string; html?: string; files?: string[]; picture: boolean }>('clipboard.read')
    const data: Data = {}
    if (v.text) data['text/plain'] = v.text
    if (v.html) data['text/html'] = v.html
    if (v.files?.length) data[FILES] = JSON.stringify(v.files)
    if (v.picture) data['image/png'] = new Blob([new Uint8Array(body)], { type: 'image/png' })
    return Object.keys(data).length ? [new ClipboardItem(data)] : []
  },
  async write([item]: ClipboardItem[]): Promise<void> {
    const text = async (type: string): Promise<string | undefined> => (item.types.includes(type) ? (await item.getType(type)).text() : undefined)
    const files = await text(FILES)
    const picture = !files && item.types.includes('image/png') ? new Uint8Array(await (await item.getType('image/png')).arrayBuffer()) : undefined
    await ask('clipboard.write', { text: await text('text/plain'), html: await text('text/html'), files: files && JSON.parse(files), brief: item.types.some((t) => t.startsWith('electron application/osclipboard')) }, picture)
  }
}

// ---------- Dialogs, notifications, links ----------
type Parent = BrowserWindow | Options
const split = (a: Parent, b?: Options): Options => (a instanceof BrowserWindow ? { ...b, w: a.label } : a)
const pick = async (kind: string, o: Options): Promise<string[]> => (await ask<string[]>(`dialog.${kind}`, o)).v
export const dialog = {
  async showOpenDialog(a: Parent, b?: Options): Promise<{ canceled: boolean; filePaths: string[] }> {
    const filePaths = await pick('open', split(a, b))
    return { canceled: !filePaths.length, filePaths }
  },
  async showSaveDialog(a: Parent, b?: Options): Promise<{ canceled: boolean; filePath: string }> {
    const o = split(a, b)
    let [filePath = ''] = await pick('save', o)
    // Not every system adds the ending.
    const ending = (o.filters as { extensions: string[] }[] | undefined)?.[0]?.extensions[0]
    if (filePath && ending && ending !== '*' && !/\.[^./\\]+$/.test(filePath)) filePath += `.${ending}`
    return { canceled: !filePath, filePath }
  },
  showMessageBox: async (a: Parent, b?: Options): Promise<{ response: number }> => ({ response: (await ask<number>('dialog.message', split(a, b))).v })
}

const notes = new Map<number, Notification>()
export class Notification extends EventEmitter {
  static isSupported = (): boolean => true
  constructor(private readonly o: { title: string; body?: string; silent?: boolean; actions?: { text: string }[] }) { super() }
  show(): void {
    const id = ++made
    notes.set(id, this)
    tell('notify', { id, title: this.o.title, body: this.o.body, action: this.o.actions?.[0]?.text })
  }
}

const start = (file: string, args: string[]): Promise<string> => new Promise((done) => {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', (e) => done(e.message))
  child.on('spawn', () => { child.unref(); done('') })
})
const opener = mac ? '/usr/bin/open' : windows ? 'explorer.exe' : 'xdg-open'
export const shell = {
  openExternal: async (url: string): Promise<void> => { if (/^(https:|x-apple\.systempreferences:|ms-settings:)/.test(url)) await start(opener, [url]) },
  openPath: (path: string): Promise<string> => start(opener, [path]),
  showItemInFolder(path: string): void { void start(opener, mac ? ['-R', path] : windows ? [`/select,${path}`] : [join(path, '..')]) },
  async trashItem(path: string): Promise<void> {
    if (!existsSync(path)) throw new Error('This file is no longer there')
    await ask('trash', { path })
  }
}

// ---------- Menus ----------
export interface MenuItemConstructorOptions { id?: string; label?: string; type?: string; role?: string; accelerator?: string; enabled?: boolean; checked?: boolean; registerAccelerator?: boolean; submenu?: MenuItemConstructorOptions[]; click?: () => void }
const clicks = new Map<string, () => void>()
const roles: Record<string, MenuItemConstructorOptions> = {
  editMenu: { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  windowMenu: { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }] },
  quit: { label: 'Quit Sayreel', accelerator: 'CommandOrControl+Q', click: () => app.quit() }
}
export class Menu {
  private constructor(readonly items: MenuItemConstructorOptions[]) {}
  static buildFromTemplate = (items: MenuItemConstructorOptions[]): Menu => new Menu(items)
  static setApplicationMenu(menu: Menu): void { tell('menu', { items: menu.plain('app') }) }
  /** For the shell. Each item is known by its place. */
  plain(name: string, items = this.items): object[] {
    return items.map((given, i) => {
      const item = roles[given.role ?? ''] ?? given
      const id = `${name}/${i}`
      if (item.click) clicks.set(id, item.click)
      const { click: _, submenu, registerAccelerator: __, ...rest } = item
      return { ...rest, id, submenu: submenu && this.plain(id, submenu) }
    })
  }
}
export class Tray extends EventEmitter {
  static all = new Map<string, Tray>()
  private readonly id = `tray${++made}`
  constructor(image: NativeImage) {
    super()
    Tray.all.set(this.id, this)
    this.setImage(image)
  }
  setImage(image: NativeImage): void { tell('tray.set', { id: this.id, template: image.template }, image.toPNG()) }
  setToolTip(tooltip: string): void { tell('tray.set', { id: this.id, tooltip }) }
  setTitle(title: string): void { tell('tray.set', { id: this.id, title }) }
  setContextMenu(menu: Menu): void { tell('tray.set', { id: this.id, items: menu.plain(this.id) }) }
  destroy(): void {
    Tray.all.delete(this.id)
    tell('tray.remove', { id: this.id })
  }
}

// ---------- Keys, theme, sleep, permissions ----------
const keys = new Map<string, () => void>()
export const globalShortcut = {
  register(key: string, fn: () => void): boolean {
    if (!askNow<boolean>('shortcut.on', { keys: key }).v) return false
    keys.set(key, fn)
    return true
  },
  unregister(key: string): void {
    if (keys.delete(key)) tell('shortcut.off', { keys: key })
  },
  isRegistered: (key: string): boolean => keys.has(key)
}

let dark = false
let source: 'system' | 'light' | 'dark' = 'system'
class NativeTheme extends EventEmitter {
  get shouldUseDarkColors(): boolean { return source === 'system' ? dark : source === 'dark' }
  get themeSource(): 'system' | 'light' | 'dark' { return source }
  set themeSource(to) {
    source = to
    tell('theme', { source })
    this.emit('updated')
  }
}
export const nativeTheme = new NativeTheme()

const blocking = new Set<number>()
export const powerSaveBlocker = {
  start(kind: string): number {
    const id = ++made
    blocking.add(id)
    tell('awake', { id, display: kind === 'prevent-display-sleep' })
    return id
  },
  stop(id: number): void { if (blocking.delete(id)) tell('awake', { id, on: false }) },
  isStarted: (id: number): boolean => blocking.has(id)
}

type Status = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'
export const systemPreferences = {
  getMediaAccessStatus: (what: string): Status => askNow<Status>('permission.get', { what }).v,
  askForMediaAccess: async (what: string): Promise<boolean> => (await ask('permission.ask', { what })).v === 'granted',
  isTrustedAccessibilityClient: (prompt: boolean): boolean => askNow(prompt ? 'permission.ask' : 'permission.get', { what: 'accessibility' }).v === 'granted'
}

const nothing = (): void => {}
export const session = {
  defaultSession: {
    setPermissionRequestHandler: nothing, setPermissionCheckHandler: nothing, setDisplayMediaRequestHandler: nothing,
    setSpellCheckerDictionaryDownloadURL: nothing, setSpellCheckerEnabled: nothing, setSpellCheckerLanguages: nothing
  }
}
export const contextBridge = {}
export const ipcRenderer = {}

// ---------- Programs of our own ----------
export class UtilityProcess extends EventEmitter {
  private readonly child: ChildProcess
  constructor(file: string, args: string[]) {
    super()
    this.child = fork(file, args, { serialization: 'advanced', stdio: ['ignore', 2, 2, 'ipc'], execArgv: ['--no-warnings', '--import', pathToFileURL(join(import.meta.dirname, 'port.js')).href] })
    this.child.on('message', (m) => this.emit('message', m))
    this.child.on('exit', (code) => this.emit('exit', code ?? 1))
    this.child.on('error', (error) => console.error('A worker did not start:', error))
  }
  get pid(): number | undefined { return this.child.pid }
  postMessage(m: unknown): void { if (this.child.connected) this.child.send(m as object, () => {}) }
  kill(): boolean { return this.child.kill() }
}
export const utilityProcess = { fork: (file: string, args: string[] = []): UtilityProcess => new UtilityProcess(file, args) }

// ---------- What the shell tells ----------
listen(({ head, body }) => {
  const h = head as unknown as { name: string; id: unknown; event: string } & Record<string, unknown>
  if (head.t === 'request') return void answer(head.n as number, head.w as string, body)
  if (head.t !== 'event') return
  switch (h.name) {
    case 'window': return all.get(h.w as string)?.hear(h.event, h.state as State | undefined)
    case 'menu': return clicks.get(h.id as string)?.()
    case 'tray': return void Tray.all.get(h.id as string)?.emit('click')
    case 'shortcut': return keys.get(h.keys as string)?.()
    case 'theme':
      dark = h.dark as boolean
      return void nativeTheme.emit('updated')
    case 'notification':
      notes.get(h.id as number)?.emit(h.event)
      if (h.event === 'close') notes.delete(h.id as number)
      return
    case 'quit': return app.quit()
    case 'second-instance':
    case 'activate': return void app.emit(h.name)
  }
}, () => {
  // The window system is gone. Recordings still get their proper end.
  console.error('The window system ended.')
  app.quit()
  setTimeout(() => process.exit(1), 8000)
})

/** Before the app's own code runs */
export async function prepare(): Promise<void> {
  // On a Mac, asking for the screens asks the person for access. That waits until something needs them.
  if (!mac || systemPreferences.getMediaAccessStatus('screen') === 'granted') await list().catch((error) => console.warn('The screens could not be listed:', error.message))
  dark = (await ask<boolean | null>('theme')).v ?? false
}
