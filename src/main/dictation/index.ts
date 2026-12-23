import { join } from 'node:path'
import { app, BrowserWindow, clipboard, globalShortcut, screen, systemPreferences } from 'electron'
import type { DictationStatus } from '@shared/types'
import type { Register } from '../context'
import { available, inputRunning, isWayland, onInput, startInput, stopInput, type InputEvent } from '../lib/input'
import { closeFrontApp, frontApp, warmFrontApp } from './front-app'
import { History } from './history'
import { HoldKey } from './hold'
import { canPaste, clipboardRestored, insertText } from './insert'
import { Dictation } from './session'

// Must be set before the app is ready. Lets shortcuts work on Wayland desktops that have the portal (GNOME 48, KDE, Hyprland).
if (isWayland()) {
  const features = app.commandLine.getSwitchValue('enable-features')
  app.commandLine.appendSwitch('enable-features', [features, 'GlobalShortcutsPortal'].filter(Boolean).join(','))
}

const WIDTH = 440
const HEIGHT = 76
const modifier = /^(Ctrl|Alt|Shift|Meta)(Right)?$/

/** uiohook names of the modifiers in an Electron accelerator */
const heldBy = (accelerator: string): string[] => {
  const mac = process.platform === 'darwin'
  const names: Record<string, string> = {
    commandorcontrol: mac ? 'Meta' : 'Ctrl', cmdorctrl: mac ? 'Meta' : 'Ctrl', command: 'Meta', cmd: 'Meta', super: 'Meta', meta: 'Meta',
    control: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt', option: 'Alt', altgr: 'AltRight', shift: 'Shift'
  }
  return accelerator.split('+').map((p) => names[p.trim().toLowerCase()]).filter(Boolean)
}

export const register: Register = (ctx) => {
  const history = new History(join(ctx.paths.data, 'dictation', 'history.json'))
  const status: DictationStatus = { shortcut: { ok: true }, hold: { ok: true }, paste: { ok: true } }
  let overlay: BrowserWindow | undefined
  let opening: Promise<BrowserWindow | undefined> | undefined
  /** Where the last text went, as long as nothing was typed or clicked since */
  let last: { app?: string; at: number } | undefined

  // ---------- Overlay ----------
  const place = (window: BrowserWindow): void => {
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    window.setBounds({ x: Math.round(workArea.x + (workArea.width - WIDTH) / 2), y: workArea.y + workArea.height - HEIGHT - 16, width: WIDTH, height: HEIGHT })
  }
  const ensureOverlay = (): Promise<BrowserWindow | undefined> => (opening ??= ctx.openWindow('dictation-overlay', {
    width: WIDTH, height: HEIGHT, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, alwaysOnTop: true, acceptFirstMouse: true,
    title: 'Dictation', ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    // It opens the microphone while still hidden and must not be slowed down.
    webPreferences: { backgroundThrottling: false }
  }).then((window) => {
    overlay = window
    window.setAlwaysOnTop(true, 'screen-saver')
    // skipTransformProcessType keeps the app's Dock icon.
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    const gone = (): void => {
      if (overlay !== window) return
      overlay = undefined
      opening = undefined
      dictation.overlayGone()
      if (!window.isDestroyed()) window.destroy()
    }
    window.on('closed', gone)
    window.webContents.on('render-process-gone', gone)
    return window
  }).catch((error) => {
    console.error('The dictation overlay could not be opened:', error)
    opening = undefined
    return undefined
  }))

  const micProblem = async (): Promise<string | undefined> => {
    if (process.platform !== 'darwin' && process.platform !== 'win32') return undefined
    const denied = process.platform === 'darwin'
      ? 'The microphone is not allowed. Turn it on in System Settings, Privacy & Security, Microphone.'
      : 'The microphone is not allowed. Turn it on in Windows Settings, Privacy & security, Microphone.'
    const access = systemPreferences.getMediaAccessStatus('microphone')
    if (access === 'not-determined' && process.platform === 'darwin') return (await systemPreferences.askForMediaAccess('microphone')) ? undefined : denied
    return access === 'denied' || access === 'restricted' ? denied : undefined
  }

  const micState = (): { open: boolean; micId: string | null } => ({ open: dictation.micOpen, micId: ctx.settings.get().micId })

  const dictation = new Dictation({
    settings: ctx.settings.get,
    speech: () => ctx.services.speech,
    text: () => ctx.services.text,
    micProblem,
    mic: () => ctx.emit('dictation:mic', micState(), 'dictation-overlay'),
    state: (state) => {
      ctx.emit('dictation:state', state)
      if (state.phase === 'idle') return overlay?.hide()
      void ensureOverlay().then((window) => {
        if (!window || window.isDestroyed() || window.isVisible() || dictation.state.phase === 'idle') return
        place(window)
        window.showInactive()
      })
    },
    active: (on) => {
      // Asking the Wayland portal would open a system question every time; the overlay's button cancels there.
      if (isWayland()) return
      if (!on) globalShortcut.unregister('Escape')
      else if (!globalShortcut.isRegistered('Escape')) globalShortcut.register('Escape', () => dictation.cancel())
    },
    // Of its own windows the system may only know a name such as "electron".
    frontApp: async () => (BrowserWindow.getFocusedWindow() ? app.getName() : frontApp()),
    insert: async (text, name) => {
      const sameSpot = last && inputRunning() && last.app === name && !!name && Date.now() - last.at < 60_000
      const held = heldBy(ctx.settings.get().dictation.toggleShortcut)
      const result = await insertText(sameSpot && /^[\p{L}\p{N}]/u.test(text) ? ` ${text}` : text, name, held)
      last = undefined
      // Our own key presses are heard too; only what comes after them counts.
      if (result.ok) setTimeout(() => { last = { app: name, at: Date.now() } }, 100)
      return result
    },
    save: (entry) => {
      if (!ctx.settings.get().dictation.keepHistory) return
      history.add(entry)
      ctx.emit('dictation:historyChanged', null)
    }
  })

  const start = (): void => {
    if (dictation.busy) return
    warmFrontApp()
    void ensureOverlay()
    if (ctx.services.speech?.ready()) void Promise.resolve(ctx.services.speech.warmUp()).catch((e) => console.error('Speech could not be loaded ahead:', e))
    void dictation.start()
  }
  const toggle = (): void => {
    if (dictation.state.phase === 'listening') void dictation.stop()
    else start()
  }

  // ---------- Keys ----------
  const hold = new HoldKey({ start, stop: () => void dictation.stop(), cancel: () => dictation.cancel(), listening: () => dictation.state.phase === 'listening' })
  let registered: string | undefined
  let listening = false
  let paused = false
  let pauseTimer: ReturnType<typeof setTimeout> | undefined

  onInput((event: InputEvent) => {
    const { holdKey, toggleShortcut } = ctx.settings.get().dictation
    if (!listening) return
    if (holdKey) hold.handle(event, holdKey)
    if (event.type === 'mousedown') last = undefined
    else if (event.type === 'keydown' && !modifier.test(event.key) && event.key !== holdKey) {
      const isShortcut = (event.ctrl || event.meta || event.alt) && toggleShortcut.toLowerCase().endsWith(`+${event.key.toLowerCase()}`)
      if (!isShortcut) last = undefined
    }
  })

  const applyKeys = (): void => {
    const { dictation: d, recorder } = ctx.settings.get()
    const wanted = paused ? '' : d.toggleShortcut
    if (registered && registered !== wanted) {
      globalShortcut.unregister(registered)
      registered = undefined
    }
    if (wanted && !registered) {
      status.shortcut = { ok: true }
      if (wanted.toLowerCase() === recorder.shortcut.toLowerCase()) status.shortcut = { ok: false, reason: 'This shortcut also starts a screen recording. Choose another one.' }
      else {
        try {
          if (globalShortcut.register(wanted, toggle)) registered = wanted
          else status.shortcut = { ok: false, reason: 'Another app already uses this shortcut. Choose another one.' }
        } catch {
          status.shortcut = { ok: false, reason: 'This shortcut cannot be used. Choose another one.' }
        }
      }
      if (isWayland()) {
        status.shortcut = {
          ok: status.shortcut.ok,
          reason: status.shortcut.ok ? 'On Wayland your desktop may ask you to allow this shortcut, or may not support it. The Start dictating button always works.' : status.shortcut.reason
        }
      }
    } else if (!paused && !d.toggleShortcut) status.shortcut = { ok: true }

    const wantHold = !paused && !!d.holdKey
    if (wantHold && !listening) {
      status.hold = startInput()
      listening = status.hold.ok
    } else if (!wantHold && listening) {
      stopInput()
      listening = false
      hold.reset()
    }
    if (!d.holdKey) status.hold = available()
    status.paste = canPaste()
  }
  const setPaused = (on: boolean): void => {
    clearTimeout(pauseTimer)
    paused = on
    // In case the window that asked is gone
    if (on) pauseTimer = setTimeout(() => setPaused(false), 30_000)
    applyKeys()
  }

  applyKeys()
  ctx.settings.onChange((now, before) => {
    if (now.dictation.holdKey !== before.dictation.holdKey) hold.reset()
    applyKeys()
  })
  // Permission may have been given in the system settings meanwhile.
  app.on('browser-window-focus', applyKeys)
  // Opened ahead of time so that the first word is not missed.
  const ahead = setTimeout(() => void ensureOverlay(), 1500)

  // ---------- Requests ----------
  ctx.handle('dictation:start', start)
  ctx.handle('dictation:stop', () => void dictation.stop())
  ctx.handle('dictation:cancel', () => dictation.cancel())
  ctx.handle('dictation:audio', (pcm) => dictation.audio(pcm))
  ctx.handle('dictation:audioDone', (error) => dictation.audioDone(error))
  ctx.handle('dictation:overlayReady', () => {
    dictation.overlayStarted()
    return { state: dictation.state, mic: micState() }
  })
  ctx.handle('dictation:history', () => history.list())
  ctx.handle('dictation:deleteEntry', (id) => {
    history.remove(id)
    ctx.emit('dictation:historyChanged', null)
  })
  ctx.handle('dictation:clearHistory', () => {
    history.clear()
    ctx.emit('dictation:historyChanged', null)
  })
  ctx.handle('dictation:copy', async (id) => {
    const entry = history.list().find((e) => e.id === id)
    if (entry) await clipboard.writeText(entry.text)
  })
  ctx.handle('dictation:preview', (text, style) =>
    ctx.services.text.polish(text, { style, dictionary: ctx.settings.get().dictionary, useModel: ctx.settings.get().dictation.useModel }))
  ctx.handle('dictation:status', () => {
    applyKeys()
    return status
  })
  ctx.handle('dictation:pauseShortcuts', setPaused)

  ctx.onQuit(async () => {
    clearTimeout(ahead)
    clearTimeout(pauseTimer)
    dictation.cancel()
    globalShortcut.unregister('Escape')
    if (registered) globalShortcut.unregister(registered)
    if (listening) stopInput()
    closeFrontApp()
    await clipboardRestored()
    await history.flush()
  })
}
