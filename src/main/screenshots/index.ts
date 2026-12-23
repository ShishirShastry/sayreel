import { copyFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, clipboard, ClipboardItem, desktopCapturer, dialog, globalShortcut, nativeImage, screen, shell, type Display, type NativeImage } from 'electron'
import type { FrozenScreen, Rect, ShotKind, ShotPreview } from '@shared/types'
import type { Register } from '../context'
import { isWayland } from '../lib/input'
import { getPermissions } from '../shell/permissions'
import { drawPointer, partOf, toPixels, wholeInPicture, type Placed } from './geometry'
import { ShotStore } from './store'
import { openWindows } from './windows'
import { writeSafely } from '../recorder/store'

const kinds: ShotKind[] = ['area', 'window', 'screen']
const previewSize = { width: 288, height: 232 }

interface Frozen { display: Display; image: NativeImage; pixels: Uint8Array; width: number; height: number }
type Choice = { displayId: string; area?: Rect; windowId?: string } | null

export const register: Register = (ctx) => {
  const store = new ShotStore(join(ctx.paths.data, 'screenshots'))
  const options = (): ReturnType<typeof ctx.settings.get>['screenshots'] => ctx.settings.get().screenshots
  const target = (): string => options().folder ?? join(app.getPath('pictures'), 'Sayreel')

  // ---------- The picture ----------
  const sourcesAt = (types: ('screen' | 'window')[], width: number, height: number): Promise<Electron.DesktopCapturerSource[]> =>
    desktopCapturer.getSources({ types, thumbnailSize: { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) } })
  const freeze = (display: Display, image: NativeImage, pointer: { x: number; y: number } | null): Frozen => {
    if (image.isEmpty()) throw new Error('The screen could not be read. Try once more.')
    const { width, height } = image.getSize()
    const pixels = image.toBitmap()
    const { bounds } = display
    if (!pointer || pointer.x < bounds.x || pointer.y < bounds.y || pointer.x >= bounds.x + bounds.width || pointer.y >= bounds.y + bounds.height) return { display, image, pixels, width, height }
    drawPointer(pixels, width, height, ((pointer.x - bounds.x) / bounds.width) * width, ((pointer.y - bounds.y) / bounds.height) * height, width / bounds.width)
    return { display, image: nativeImage.createFromBitmap(pixels, { width, height }), pixels, width, height }
  }

  /** Every screen in its own full resolution. The system scales to the size it is asked for, so each size is asked for once. */
  async function freezeAll(): Promise<Frozen[]> {
    const displays = screen.getAllDisplays()
    const pointer = options().pointer && !isWayland() ? screen.getCursorScreenPoint() : null
    const size = (d: Display): string => `${Math.round(d.bounds.width * d.scaleFactor)}x${Math.round(d.bounds.height * d.scaleFactor)}`
    // On Wayland the person chooses in the system's own window, and gets one picture.
    if (isWayland()) {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      const [source] = await sourcesAt(['screen', 'window'], display.bounds.width * display.scaleFactor, display.bounds.height * display.scaleFactor)
      return source ? [freeze(display, source.thumbnail, null)] : []
    }
    const bySize = new Map([...new Set(displays.map(size))].map((s) => {
      const [w, h] = s.split('x').map(Number)
      return [s, sourcesAt(['screen'], w, h)]
    }))
    return Promise.all(displays.map(async (d, i) => {
      const found = await bySize.get(size(d))!
      const source = found.find((s) => s.display_id === String(d.id)) ?? found[i]
      if (!source) throw new Error('The screen could not be read. Try once more.')
      return freeze(d, source.thumbnail, pointer)
    }))
  }

  const cut = (f: Frozen, part: Rect): NativeImage => f.image.crop(toPixels(part, f.width, f.height))

  async function windowPicture(id: string, f: Frozen, windows: Placed[]): Promise<NativeImage> {
    const place = windows.find((w) => w.id === id)
    // The frozen moment is better, but on a Mac it would show the desktop behind the round corners.
    if (place && process.platform !== 'darwin' && wholeInPicture(id, windows, f.display.bounds)) return cut(f, partOf(place.bounds, f.display.bounds))
    const display = place ? screen.getDisplayMatching(place.bounds) : f.display
    const { width, height } = place?.bounds ?? display.bounds
    const all = await sourcesAt(['window'], width * display.scaleFactor, height * display.scaleFactor)
    const image = all.find((s) => s.id === id || s.id.startsWith(`${id}:`))?.thumbnail
    if (!image || image.isEmpty()) throw new Error('This window is no longer there, or it is minimised.')
    return image
  }

  // ---------- Choosing ----------
  let picking: { kind: ShotKind; frozen: Frozen[]; windows: Placed[]; list: FrozenScreen['list']; answer: (c: Choice) => void } | null = null
  ctx.handle('screenshots:frozen', (displayId) => {
    const f = picking?.frozen.find((x) => String(x.display.id) === displayId)
    if (!picking || !f) throw new Error('Nothing is being chosen')
    return {
      kind: picking.kind, display: { id: displayId, bounds: f.display.bounds, scale: f.width / f.display.bounds.width },
      width: f.width, height: f.height, pixels: f.pixels, windows: picking.windows, list: picking.list
    }
  })
  ctx.handle('screenshots:picked', (c) => {
    const r = c?.area
    const good = c && (r ? [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0 : true)
    picking?.answer(good ? c : null)
  })

  const page = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(fileURLToPath(new URL('../renderer/index.html', import.meta.url))).href
  async function choose(kind: ShotKind, frozen: Frozen[], windows: Placed[], list: FrozenScreen['list']): Promise<Choice> {
    const pickers: BrowserWindow[] = []
    try {
      return await new Promise<Choice>((resolve, reject) => {
        picking = { kind, frozen, windows, list, answer: resolve }
        const front = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
        for (const { display } of frozen) {
          const picker = new BrowserWindow({
            ...display.bounds, show: false, frame: false, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
            skipTaskbar: true, enableLargerThanScreen: true, roundedCorners: false, title: 'Take a screenshot', backgroundColor: '#000',
            // A panel takes the keys without bringing this app to the front.
            ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
            webPreferences: { preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)), sandbox: true, contextIsolation: true, nodeIntegration: false }
          })
          pickers.push(picker)
          picker.setAlwaysOnTop(true, 'screen-saver')
          picker.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
          picker.on('closed', () => resolve(null))
          picker.webContents.once('render-process-gone', () => resolve(null))
          picker.once('ready-to-show', () => {
            picker.setBounds(display.bounds)
            if (display.id === front.id) picker.show()
            else picker.showInactive()
          })
          const { x, y } = display.bounds
          picker.loadURL(`${page}?${new URLSearchParams({ window: 'shot-picker', display: String(display.id), x: String(x), y: String(y) })}`).catch(reject)
        }
      })
    } finally {
      picking = null
      for (const p of pickers) if (!p.isDestroyed()) p.destroy()
    }
  }

  // ---------- The small preview ----------
  let preview: ShotPreview | null = null
  let previewFor = 0
  async function showPreview(next: ShotPreview, display: Display): Promise<void> {
    const mine = ++previewFor
    preview = next
    ctx.emit('screenshots:preview', next, 'shot-preview')
    const window = await ctx.openWindow('shot-preview', {
      ...previewSize, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, focusable: false, acceptFirstMouse: true, title: 'Screenshot', ...(process.platform === 'darwin' ? { type: 'panel' } : {})
    }).catch((error) => {
      // Closed before its page was there
      if (mine === previewFor) throw error
    })
    // It may have been closed again while the page was loading.
    if (!window || mine !== previewFor || !preview || window.isDestroyed()) return
    window.setAlwaysOnTop(true, 'screen-saver')
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    const { workArea: w } = display
    window.setBounds({ x: w.x + w.width - previewSize.width - 8, y: w.y + w.height - previewSize.height - 8, ...previewSize })
    window.showInactive()
  }
  function closePreview(): void {
    previewFor++
    preview = null
    ctx.getWindow('shot-preview')?.destroy()
  }
  ctx.handle('screenshots:preview', () => preview)

  // ---------- Taking one ----------
  const copy = (png: Uint8Array): Promise<void> => clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })])
  let taking: AbortController | null = null

  async function take(kind: ShotKind, now = false): Promise<string | null> {
    if (!kinds.includes(kind)) throw new Error('Unknown kind of screenshot')
    // The shortcut pressed again gives up on the one that is waiting.
    if (taking) {
      taking.abort()
      picking?.answer(null)
      return null
    }
    const mine = taking = new AbortController()
    let display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    let back: (() => void) | undefined
    try {
      if (process.platform === 'darwin' && getPermissions().screen !== 'granted') {
        // Asking for a picture is what makes macOS show its question.
        await sourcesAt(['screen'], 1, 1).catch(() => [])
        await ctx.showMain('screenshots')
        throw new Error('Sayreel may not see the screen yet. Allow it on the Screenshots page.')
      }
      const seconds = now ? 0 : Math.min(30, Math.max(0, options().delay))
      if (seconds) back = await hideOurs()
      for (let left = seconds; left > 0; left--) {
        void showPreview({ phase: 'countdown', left }, display).catch(console.error)
        await sleep(1000)
        if (mine.signal.aborted) return null
      }
      const had = !!ctx.getWindow('shot-preview')
      closePreview()
      // As in hideOurs: the countdown has to leave the screen first.
      if (had) await gone()
      const again = back
      const hidden = await hideOurs()
      back = () => { hidden(); again?.() }
      const [frozen, windows] = await Promise.all([freezeAll(), isWayland() ? [] : openWindows()])
      if (!frozen.length || mine.signal.aborted) return null
      let f = frozen.find((x) => x.display.id === display.id) ?? frozen[0]
      let image = f.image
      // The system's window on Wayland has already asked which screen or window.
      if (kind === 'area' || (!isWayland() && (kind === 'window' || frozen.length > 1))) {
        const list = kind === 'window' && !windows.length ? await listWindows() : []
        const choice = await choose(kind, frozen, windows, list)
        if (!choice) return null
        f = frozen.find((x) => String(x.display.id) === choice.displayId) ?? f
        image = choice.windowId ? await windowPicture(choice.windowId, f, windows) : choice.area ? cut(f, choice.area) : f.image
      }
      display = f.display
      const { width, height } = image.getSize()
      const small = image.resize(width / height > 1.6 ? { width: Math.min(width, 640) } : { height: Math.min(height, 400) }).toJPEG(82)
      const png = image.toPNG()
      const shot = await store.add(png, small, target(), { width, height, scale: f.width / f.display.bounds.width })
        .catch((error: NodeJS.ErrnoException) => { throw new Error(error.code === 'ENOSPC' ? 'The disk is full, so the screenshot was not saved.' : `The screenshot could not be saved in ${target()}. Choose another folder on the Screenshots page.`) })
      await copy(png).catch((error) => console.warn('The screenshot was saved but not copied:', error))
      ctx.emit('screenshots:changed', null)
      void showPreview({ phase: 'done', id: shot.id, thumbnail: `data:image/jpeg;base64,${small.toString('base64')}` }, display).catch(console.error)
      return shot.id
    } catch (error) {
      void showPreview({ phase: 'error', message: error instanceof Error ? error.message : String(error) }, display).catch(console.error)
      throw error
    } finally {
      if (taking === mine) taking = null
      back?.()
      if (preview?.phase === 'countdown') closePreview()
    }
  }

  /** The system needs a moment to draw what was behind our windows. */
  const gone = (): Promise<unknown> => sleep(process.platform === 'darwin' ? 250 : 180)

  /** Our own windows must not be in the picture. Returns what brings them back. */
  async function hideOurs(): Promise<() => void> {
    const main = ctx.getWindow('main')
    const focused = main?.isFocused()
    const shown = BrowserWindow.getAllWindows().filter((w) => w.isVisible() && !w.isMinimized())
    if (!shown.length) return () => {}
    for (const w of shown) w.hide()
    await gone()
    return () => {
      for (const w of shown) if (!w.isDestroyed()) { if (w === main && focused) w.show(); else w.showInactive() }
    }
  }
  const listWindows = async (): Promise<FrozenScreen['list']> => {
    const ours = new Set(BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId().split(':')[1]))
    return (await sourcesAt(['window'], 320, 200)).filter((s) => !ours.has(s.id.split(':')[1]))
      .map((s) => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.isEmpty() ? '' : `data:image/jpeg;base64,${s.thumbnail.toJPEG(75).toString('base64')}` }))
  }

  ctx.handle('screenshots:take', take)
  ctx.handle('screenshots:closePreview', async (openEditor) => {
    const now = preview
    if (now?.phase === 'countdown') taking?.abort()
    closePreview()
    if (openEditor && now?.phase === 'done') await ctx.showMain(`screenshots/${now.id}`)
  })

  // ---------- Pictures that were taken ----------
  ctx.handle('screenshots:list', (limit) => store.list(Math.min(1000, Math.max(1, Math.round(Number(limit)) || 24))))
  ctx.handle('screenshots:get', async (id) => ({ shot: await store.get(id), png: await store.read(id), edit: await store.edit(id) }))
  ctx.handle('screenshots:saveEdit', async (id, edit, thumbnail) => {
    await store.saveEdit(id, edit, thumbnail instanceof Uint8Array ? thumbnail : null)
    ctx.emit('screenshots:changed', null)
  })
  ctx.handle('screenshots:copy', async (id) => copy(await store.read(id)))
  ctx.handle('screenshots:show', async (id) => {
    const { file } = await store.get(id)
    if (!existsSync(file)) throw new Error('This file is no longer there')
    shell.showItemInFolder(file)
  })
  ctx.handle('screenshots:delete', async (id) => {
    const { file } = await store.get(id)
    if (existsSync(file)) await shell.trashItem(file).catch(() => { throw new Error('It could not be moved to the bin. Delete it in its folder instead.') })
    await store.forget(id)
    ctx.emit('screenshots:changed', null)
  })
  ctx.handle('screenshots:saveAs', async (id, format, data) => {
    if (!['png', 'jpg', 'webp'].includes(format)) throw new Error('Unknown kind of file')
    const shot = await store.get(id)
    const parent = ctx.getWindow('main')
    const ask = { defaultPath: join(target(), `${shot.name}${data ? ' edited' : ' copy'}.${format}`), filters: [{ name: 'Picture', extensions: format === 'jpg' ? ['jpg', 'jpeg'] : [format] }] }
    const { canceled, filePath } = parent?.isVisible() ? await dialog.showSaveDialog(parent, ask) : await dialog.showSaveDialog(ask)
    if (canceled || !filePath) return null
    const known = extname(filePath).toLowerCase()
    const path = known === `.${format}` || (format === 'jpg' && known === '.jpeg') ? filePath : `${filePath}.${format}`
    if (path !== filePath && existsSync(path)) throw new Error('A file with this name is already there. Choose another name.')
    if (path === shot.file) throw new Error('This would replace the original. Choose another name.')
    if (data) await writeSafely(path, data)
    else await copyFile(shot.file, path)
    return path
  })
  ctx.handle('screenshots:folder', async (to) => {
    if (to === 'pick') {
      const main = ctx.getWindow('main')
      const ask = { title: 'Folder for screenshots', buttonLabel: 'Use this folder', properties: ['openDirectory' as const, 'createDirectory' as const] }
      const { filePaths: [folder] } = await (main ? dialog.showOpenDialog(main, ask) : dialog.showOpenDialog(ask))
      if (folder) ctx.settings.set({ screenshots: { folder } })
    } else if (to === 'standard') ctx.settings.set({ screenshots: { folder: null } })
    return target()
  })

  // ---------- Shortcuts ----------
  const registered = new Set<string>()
  let problems: Partial<Record<ShotKind, string>> = {}
  let paused = false
  let pauseTimer: NodeJS.Timeout | undefined
  function applyKeys(): void {
    for (const key of registered) globalShortcut.unregister(key)
    registered.clear()
    problems = {}
    if (paused) return
    const { screenshots, dictation, recorder } = ctx.settings.get()
    const others = [dictation.toggleShortcut, recorder.shortcut].map((s) => s.toLowerCase())
    for (const kind of kinds) {
      const key = screenshots.shortcuts[kind]
      if (!key) continue
      let ok = false
      if (others.includes(key.toLowerCase()) || registered.has(key)) problems[kind] = 'This shortcut already does something else in Sayreel. Choose another one.'
      else {
        try { ok = globalShortcut.register(key, () => void take(kind, true).catch((e) => console.error('No screenshot:', e))) } catch { /* not a valid shortcut */ }
        if (ok) registered.add(key)
        else problems[kind] = 'Another app already uses this shortcut. Choose another one.'
      }
    }
  }
  applyKeys()
  ctx.settings.onChange((now, before) => {
    if ([now.screenshots.shortcuts, now.dictation.toggleShortcut, now.recorder.shortcut].some((v, i) => v !== [before.screenshots.shortcuts, before.dictation.toggleShortcut, before.recorder.shortcut][i])) applyKeys()
  })
  ctx.handle('screenshots:problems', () => problems)
  ctx.handle('screenshots:pauseShortcuts', (on) => {
    clearTimeout(pauseTimer)
    paused = on === true
    // In case the window that asked is gone
    if (paused) pauseTimer = setTimeout(() => { paused = false; applyKeys() }, 30_000)
    applyKeys()
  })
  ctx.onQuit(() => {
    clearTimeout(pauseTimer)
    taking?.abort()
    picking?.answer(null)
    closePreview()
    for (const key of registered) globalShortcut.unregister(key)
  })
}
