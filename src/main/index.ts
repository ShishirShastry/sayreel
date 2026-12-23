import { createReadStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain, protocol, screen, shell } from 'electron'
import type { Context, WindowName } from './context'
import { register as registerDictation } from './dictation'
import { register as registerText } from './llm'
import { register as registerExtension } from './extension'
import { register as registerMeetings } from './meetings'
import { register as registerModels } from './models'
import { register as registerRecorder } from './recorder'
import { register as registerScreenshots } from './screenshots'
import { createSettings, register as registerShell, sayStillRunning, windowColor, type Call } from './shell'
import { startedHidden } from './shell/login'
import { offline } from './shell/offline'
import { openStorage } from './shell/storage-start'
import { loadWindowState, minimum, rememberWindow } from './shell/window-state'
import { register as registerSpeech } from './speech'

const here = fileURLToPath(new URL('.', import.meta.url))

protocol.registerSchemesAsPrivileged([
  { scheme: 'sayreel-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }
])

// A separate folder for tests
if (process.env.SAYREEL_DATA) app.setPath('userData', resolve(process.env.SAYREEL_DATA))
offline()

const types: Record<string, string> = {
  webm: 'video/webm', mp4: 'video/mp4', mov: 'video/quicktime', wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4',
  ogg: 'audio/ogg', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', json: 'application/json'
}

function serveMedia(paths: Context['paths']): void {
  // The Tauri shell reads these files itself where it can.
  ;(protocol as { folders?(all: Record<string, string>): void }).folders?.({ meetings: paths.meetings, projects: paths.projects })
  protocol.handle('sayreel-media', async (request) => {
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
  await mkdir(data, { recursive: true })
  const storage = await openStorage(data)
  if (!storage) return app.exit(0)
  const { paths } = storage
  serveMedia(paths)

  const windows = new Map<WindowName, BrowserWindow>()
  const quitters: (() => void | Promise<void>)[] = []
  const requests = new Map<string, (...args: never[]) => unknown>()
  const watchers: ((event: string, payload: unknown) => void)[] = []
  let quitting = false
  let lastCrash = 0
  let mainReady: Promise<void> | undefined
  const pageUrl = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(join(here, '../renderer/index.html')).href
  const isOurs = (url: string): boolean => url.split(/[?#]/)[0] === pageUrl || (!!process.env.ELECTRON_RENDERER_URL && url.startsWith(pageUrl))

  const ctx: Context = {
    paths,
    settings: createSettings(paths.data),
    services: {} as Context['services'],
    handle: (channel, fn) => {
      requests.set(channel, fn)
      ipcMain.handle(channel, (event, ...args) => {
        if (!event.senderFrame || !isOurs(event.senderFrame.url)) throw new Error('Not allowed')
        return fn(...(args as Parameters<typeof fn>))
      })
    },
    emit: (event, payload, to) => {
      const targets = to ? [windows.get(to)] : [...windows.values()]
      for (const w of targets) if (w && !w.isDestroyed()) w.webContents.send(event, payload)
      for (const fn of watchers) fn(event, payload)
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
          // Its word lists would come from the internet. macOS has its own.
          spellcheck: process.platform === 'darwin',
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
      const file = join(data, 'window.json')
      const existed = windows.has('main')
      if (!existed) {
        const { maximized, ...bounds } = loadWindowState(file, screen.getAllDisplays().map((d) => d.workArea))
        mainReady = ctx.openWindow('main', {
          ...bounds, minWidth: minimum.width, minHeight: minimum.height, show: false,
          title: 'Sayreel', backgroundColor: windowColor(),
          titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
          autoHideMenuBar: true
        }).then((window) => {
          if (maximized) window.maximize()
        })
        const window = windows.get('main')!
        rememberWindow(window, file)
        window.on('close', (event) => {
          if (quitting) return
          event.preventDefault()
          // Hiding a full screen window on macOS leaves a black screen behind.
          if (window.isFullScreen()) {
            window.once('leave-full-screen', () => window.hide())
            window.setFullScreen(false)
          } else window.hide()
          sayStillRunning(ctx)
        })
        window.webContents.on('render-process-gone', (_, details) => {
          if (quitting || details.reason === 'clean-exit') return
          console.error('The main window stopped working:', details.reason)
          window.destroy()
          // Once is bad luck, twice in a row would go on for ever.
          if (Date.now() - lastCrash > 30_000) void ctx.showMain()
          lastCrash = Date.now()
        })
      }
      await mainReady
      const window = windows.get('main')
      if (!window) return
      if (window.isMinimized()) window.restore()
      window.show()
      if (existed) window.focus()
      if (route) ctx.emit('app:navigate', route, 'main')
    },
    onQuit: (fn) => quitters.push(fn)
  }

  // Order matters: later features use the services of earlier ones.
  const call: Call = async (channel, ...args) => {
    const fn = requests.get(channel)
    if (!fn) throw new Error('This part of the app is not ready yet')
    return fn(...(args as never[])) as never
  }
  const onEmit = (fn: (event: string, payload: unknown) => void): void => void watchers.push(fn)
  await registerShell(ctx, { call, storage: storage.storage, onEmit })
  await registerModels(ctx)
  await registerSpeech(ctx)
  await registerText(ctx)
  // One part that can't start must not take the others down; its requests then say it isn't ready.
  for (const [name, register] of [['Dictation', registerDictation], ['Meetings', registerMeetings], ['Recorder', registerRecorder], ['Screenshots', registerScreenshots],
    ['The browser extension', (c: Context) => registerExtension(c, { call, onEmit })]] as const) {
    try {
      await register(ctx)
    } catch (error) {
      console.error(`${name} could not start:`, error)
    }
  }
  if (!startedHidden() || !ctx.settings.get().onboarded) await ctx.showMain()

  app.on('second-instance', () => void ctx.showMain())
  app.on('activate', () => void ctx.showMain())
  let finished = false
  // The app stays in the tray for shortcuts and call detection. Quitting also ends here instead of with "will-quit" when a
  // window was only hidden before, and then the app has to be told once more.
  app.on('window-all-closed', () => { if (finished) app.quit() })
  app.on('before-quit', (event) => {
    if (finished) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    const done = Promise.allSettled(quitters.map(async (fn, i) => {
      const start = Date.now()
      await fn()
      if (Date.now() - start > 1000) console.error(`Closing part ${i + 1} took ${Date.now() - start} ms`)
    }))
    void Promise.race([done, new Promise((r) => setTimeout(r, 8000))]).then(() => {
      finished = true
      app.quit()
    })
  })
}

if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(start).catch((error) => {
  console.error('Sayreel could not start:', error)
  app.exit(1)
})
