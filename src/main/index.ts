import { createReadStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain, protocol, shell } from 'electron'
import type { Context, WindowName } from './context'
import { register as registerDictation } from './dictation'
import { register as registerText } from './llm'
import { register as registerMeetings } from './meetings'
import { register as registerModels } from './models'
import { register as registerRecorder } from './recorder'
import { createSettings, register as registerShell } from './shell'
import { register as registerSpeech } from './speech'

const here = fileURLToPath(new URL('.', import.meta.url))

protocol.registerSchemesAsPrivileged([
  { scheme: 'kiroku-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }
])

// A separate folder for tests
if (process.env.KIROKU_DATA) app.setPath('userData', resolve(process.env.KIROKU_DATA))

const types: Record<string, string> = {
  webm: 'video/webm', mp4: 'video/mp4', mov: 'video/quicktime', wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4',
  ogg: 'audio/ogg', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', json: 'application/json'
}

function serveMedia(paths: Context['paths']): void {
  protocol.handle('kiroku-media', async (request) => {
    const url = new URL(request.url)
    const root = url.hostname === 'meetings' ? paths.meetings : url.hostname === 'projects' ? paths.projects : null
    if (!root) return new Response(null, { status: 404 })
    const file = resolve(root, ...url.pathname.split('/').filter(Boolean).map(decodeURIComponent))
    if (!file.startsWith(resolve(root) + sep)) return new Response(null, { status: 403 })
    const info = await stat(file).catch(() => null)
    if (!info?.isFile()) return new Response(null, { status: 404 })
    const headers: Record<string, string> = {
      'Content-Type': types[file.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*'
    }
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '')
    let start = 0
    let end = info.size - 1
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1])
        if (range[2]) end = Math.min(end, Number(range[2]))
      } else start = Math.max(0, info.size - Number(range[2]))
      if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${info.size}` } })
      headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`
    }
    headers['Content-Length'] = String(Math.max(0, end - start + 1))
    if (request.method === 'HEAD' || info.size === 0) return new Response(null, { status: 200, headers })
    const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream
    return new Response(body, { status: headers['Content-Range'] ? 206 : 200, headers })
  })
}

async function start(): Promise<void> {
  const data = app.getPath('userData')
  const paths = { data, models: join(data, 'models'), meetings: join(data, 'meetings'), projects: join(data, 'projects') }
  await Promise.all(Object.values(paths).map((p) => mkdir(p, { recursive: true })))
  serveMedia(paths)

  const windows = new Map<WindowName, BrowserWindow>()
  const quitters: (() => void | Promise<void>)[] = []
  const pageUrl = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(join(here, '../renderer/index.html')).href
  const isOurs = (url: string): boolean => url.split(/[?#]/)[0] === pageUrl || (!!process.env.ELECTRON_RENDERER_URL && url.startsWith(pageUrl))

  const ctx: Context = {
    paths,
    settings: createSettings(paths.data),
    services: {} as Context['services'],
    handle: (channel, fn) => {
      ipcMain.handle(channel, (event, ...args) => {
        if (!event.senderFrame || !isOurs(event.senderFrame.url)) throw new Error('Not allowed')
        return fn(...(args as Parameters<typeof fn>))
      })
    },
    emit: (event, payload, to) => {
      const targets = to ? [windows.get(to)] : [...windows.values()]
      for (const w of targets) if (w && !w.isDestroyed()) w.webContents.send(event, payload)
    },
    getWindow: (name) => windows.get(name),
    openWindow: async (name, options = {}) => {
      const open = windows.get(name)
      if (open) return open
      const window = new BrowserWindow({
        ...options,
        webPreferences: {
          ...options.webPreferences,
          preload: join(here, '../preload/index.cjs'),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false
        }
      })
      windows.set(name, window)
      window.on('closed', () => windows.delete(name))
      window.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https:\/\//.test(url)) void shell.openExternal(url)
        return { action: 'deny' }
      })
      window.webContents.on('will-navigate', (event) => {
        if (!isOurs(event.url)) event.preventDefault()
      })
      await window.loadURL(`${pageUrl}?window=${name}`)
      return window
    },
    showMain: async (route) => {
      const existed = windows.has('main')
      const window = await ctx.openWindow('main', {
        width: 1180, height: 780, minWidth: 900, minHeight: 600,
        title: 'Kiroku', backgroundColor: '#f6f5f2',
        titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
        autoHideMenuBar: true
      })
      if (window.isMinimized()) window.restore()
      window.show()
      if (existed) window.focus()
      if (route) ctx.emit('app:navigate', route, 'main')
    },
    onQuit: (fn) => quitters.push(fn)
  }

  // Order matters: later features use the services of earlier ones.
  await registerShell(ctx)
  await registerModels(ctx)
  await registerSpeech(ctx)
  await registerText(ctx)
  await registerDictation(ctx)
  await registerMeetings(ctx)
  await registerRecorder(ctx)
  await ctx.showMain()

  app.on('second-instance', () => void ctx.showMain())
  app.on('activate', () => void ctx.showMain())
  // The app stays in the tray for shortcuts and call detection.
  app.on('window-all-closed', () => {})
  let quitting = false
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    const done = Promise.allSettled(quitters.map(async (fn) => fn()))
    void Promise.race([done, new Promise((r) => setTimeout(r, 8000))]).then(() => app.quit())
  })
}

if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(start).catch((error) => {
  console.error('Kiroku could not start:', error)
  app.exit(1)
})
