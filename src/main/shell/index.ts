import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app, dialog, nativeTheme, Notification, session, shell } from 'electron'
import type { Requests, RequestName } from '@shared/api'
import { defaultSettings } from '@shared/defaults'
import type { DeepPartial, Settings } from '@shared/types'
import { version } from '../../../package.json'
import type { Context } from '../context'
import { isWayland } from '../lib/input'
import { setLaunchAtLogin } from './login'
import { setAppMenu } from './menu'
import { allowed, getPermissions, requestPermission } from './permissions'
import type { Storage } from './storage'
import { createTray, type TrayState } from './tray'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function merge<T>(base: T, patch: unknown): T {
  if (!isObject(base) || !isObject(patch)) return (patch === undefined ? base : patch) as T
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (key === '__proto__') continue
    out[key] = key in out ? merge(out[key], value) : value
  }
  return out as T
}

export function createSettings(folder: string): Context['settings'] {
  const file = join(folder, 'settings.json')
  let current = defaultSettings
  try {
    if (existsSync(file)) current = merge(defaultSettings, JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    console.error('Settings could not be read, using the defaults:', error)
  }
  const listeners: ((now: Settings, before: Settings) => void)[] = []
  return {
    get: () => current,
    set: (patch: DeepPartial<Settings>) => {
      const before = current
      current = merge(current, patch)
      writeFileSync(`${file}.new`, JSON.stringify(current, null, 2))
      renameSync(`${file}.new`, file)
      for (const fn of listeners) fn(current, before)
      return current
    },
    onChange: (fn) => void listeners.push(fn)
  }
}

/** Runs a request from the main process, as if a window had asked. */
export type Call = <K extends RequestName>(channel: K, ...args: Parameters<Requests[K]>) => Promise<Awaited<ReturnType<Requests[K]>>>
export interface ShellTools {
  call: Call
  storage: Storage
  /** Sees every message to the windows */
  onEmit(fn: (event: string, payload: unknown) => void): void
}

/** Paper or its dark counterpart, shown before the page is drawn. */
export const windowColor = (): string => (nativeTheme.shouldUseDarkColors ? '#1b1a18' : '#fbf9f5')

export function register(ctx: Context, { call, storage, onEmit }: ShellTools): void {
  ctx.handle('settings:get', () => ctx.settings.get())
  ctx.handle('settings:set', (patch) => ctx.settings.set(patch))

  // Pages, the system's own dialogs and title bars all follow this one switch.
  nativeTheme.themeSource = ctx.settings.get().theme
  nativeTheme.on('updated', () => ctx.getWindow('main')?.setBackgroundColor(windowColor()))
  ctx.settings.onChange((now, before) => {
    if (now.theme !== before.theme) nativeTheme.themeSource = now.theme
    if (now.launchAtLogin !== before.launchAtLogin) setLaunchAtLogin(now.launchAtLogin)
    ctx.emit('settings:changed', now)
  })

  ctx.handle('app:info', () => ({
    version,
    platform: process.platform as 'darwin' | 'win32' | 'linux',
    wayland: isWayland(),
    dataFolder: ctx.paths.data
  }))
  ctx.handle('app:openExternal', async (url) => {
    if (URL.parse(url)?.protocol !== 'https:') throw new Error('Only https links can be opened')
    await shell.openExternal(url)
  })
  ctx.handle('app:showInFolder', async (path) => {
    if (!existsSync(path)) throw new Error('This file is no longer there')
    if ([...Object.values(ctx.paths), storage.folder('models'), storage.folder('recordings')].some((p) => resolve(p) === resolve(path))) {
      const problem = await shell.openPath(path)
      if (problem) throw new Error(problem)
    } else shell.showItemInFolder(path)
  })
  ctx.handle('app:navigate', (route) => ctx.showMain(route))
  ctx.handle('app:storage', async () => ({ models: await storage.info('models'), recordings: await storage.info('recordings') }))
  ctx.handle('app:setStorage', async (area, to) => {
    if (to === 'pick') {
      const main = ctx.getWindow('main')
      const options = { title: `Folder for ${area === 'models' ? 'models' : 'recordings'}`, buttonLabel: 'Use this folder', properties: ['openDirectory' as const, 'createDirectory' as const] }
      const { filePaths: [folder] } = await (main ? dialog.showOpenDialog(main, options) : dialog.showOpenDialog(options))
      if (!folder) return false
      await storage.choose(area, folder)
    } else await storage.choose(area, to === 'standard' ? null : storage.folder(area))
    return true
  })
  ctx.handle('app:restart', async () => {
    if (await call('meetings:active').catch(() => null) || state.recorder !== 'idle') throw new Error('Stop the recording first.')
    // An AppImage runs from a temporary mount; APPIMAGE is the real file.
    app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--hidden'), ...(process.env.APPIMAGE && { execPath: process.env.APPIMAGE }) })
    app.quit()
  })
  ctx.handle('permissions:get', getPermissions)
  ctx.handle('permissions:request', requestPermission)

  session.defaultSession.setPermissionRequestHandler((_contents, permission, answer) => answer(allowed.has(permission)))
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => allowed.has(permission))

  setAppMenu(ctx)

  // ---------- Tray ----------
  const state: TrayState = { meeting: null, recorder: 'idle', dictating: false }
  const failed = (title: string) => (error: unknown): void => {
    const body = error instanceof Error ? error.message : String(error)
    console.error(`${title}:`, error)
    if (Notification.isSupported()) new Notification({ title, body }).show()
  }
  const show = createTray(ctx, {
    dictation: () => void call(state.dictating ? 'dictation:stop' : 'dictation:start').catch(failed('Dictation did not start')),
    meeting: () => {
      if (state.meeting) void call('meetings:stop').then((id) => (id ? ctx.showMain(`meetings/${id}`) : undefined)).catch(failed('The recording did not stop properly'))
      else void call('meetings:start').then((id) => ctx.showMain(`meetings/${id}`)).catch(failed('The recording did not start'))
    },
    screen: () => {
      if (state.recorder === 'idle') void ctx.showMain('recorder')
      else void call('recorder:stop').catch(failed('The recording did not stop properly'))
    },
    screenshot: (kind) => void call('screenshots:take', kind).catch(failed('The screenshot could not be taken'))
  })
  onEmit((event, payload) => {
    if (event === 'dictation:state') state.dictating = (payload as { phase: string }).phase === 'listening'
    else if (event === 'recorder:state') {
      const { phase } = payload as { phase: string }
      state.recorder = phase === 'recording' || phase === 'paused' ? phase : 'idle'
    } else if (event === 'meetings:changed') {
      void call('meetings:active').then((active) => { state.meeting = active; show?.(state) }, () => {})
      return
    } else if (event !== 'settings:changed') return
    show?.(state)
  })
}

/** Said once: closing the window leaves the app running. */
export function sayStillRunning(ctx: Context): void {
  const told = join(ctx.paths.data, 'told-about-tray')
  if (existsSync(told) || !Notification.isSupported()) return
  const place = { darwin: 'the menu bar', win32: 'the icons beside the clock' }[process.platform as string]
  const note = new Notification({
    title: 'Sayreel is still running',
    body: `Shortcuts and call detection keep working. ${place ? `Open or quit it from ${place}.` : 'Start it again to open the window. To quit, use the tray icon or press Ctrl+Q in the window.'}`,
    silent: true
  })
  note.on('click', () => void ctx.showMain())
  note.show()
  writeFileSync(told, '')
}
