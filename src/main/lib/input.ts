import { createRequire } from 'node:module'
import type { uIOhook as Hook } from 'uiohook-napi'

/**
 * Global keys and mouse, shared by dictation and the screen recorder.
 * Never store what comes out of here as typed text: only shortcuts and "was typing" are allowed to be kept.
 */
export interface Modifiers { alt: boolean; ctrl: boolean; meta: boolean; shift: boolean }
export type InputEvent =
  | (Modifiers & { type: 'keydown' | 'keyup'; key: string; keycode: number })
  /** x and y are physical pixels of the whole desktop on Windows and Linux, points on macOS */
  | (Modifiers & { type: 'mousedown' | 'mouseup' | 'mousemove'; x: number; y: number; button: 'left' | 'right' | 'middle' | null })

export interface Availability { ok: boolean; reason?: string }

const load = createRequire(import.meta.url)
const listeners = new Set<(event: InputEvent) => void>()
let hook: typeof Hook | undefined
let names = new Map<number, string>()
let codes: Record<string, number> = {}
let loadError: string | undefined
let users = 0
let running = false
let wired = false

export const isWayland = (env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): boolean =>
  platform === 'linux' && (env.XDG_SESSION_TYPE === 'wayland' || (!!env.WAYLAND_DISPLAY && env.XDG_SESSION_TYPE !== 'x11'))

/** macOS: without this permission the hook can hang or crash the app, so nothing native is touched before it is granted. */
function macTrusted(): boolean {
  const { systemPreferences } = load('electron') as typeof import('electron')
  return systemPreferences.isTrustedAccessibilityClient(false)
}

function loadHook(): boolean {
  if (hook) return true
  if (loadError) return false
  try {
    const lib = load('uiohook-napi') as typeof import('uiohook-napi')
    hook = lib.uIOhook
    codes = lib.UiohookKey
    // The first name wins, so that Enter is not called NumpadEnter where both share a code.
    names = new Map()
    for (const [name, code] of Object.entries(codes)) if (!names.has(code)) names.set(code, name)
    return true
  } catch (error) {
    loadError = String(error)
    console.error('Key listening could not be loaded:', error)
    return false
  }
}

/** Can the app listen to keys and the mouse in other apps? */
export function available(): Availability {
  if (isWayland()) return { ok: false, reason: 'This desktop uses Wayland, which does not let apps listen to keys and the mouse in other apps.' }
  return canSend()
}

/** Can the app press keys in other apps? */
export function canSend(): Availability {
  if (process.platform === 'darwin' && !macTrusted()) {
    return { ok: false, reason: 'macOS needs your permission first. Turn this app on in System Settings, Privacy & Security, Accessibility.' }
  }
  if (process.platform === 'linux' && !process.env.DISPLAY) return { ok: false, reason: 'No X11 display was found.' }
  if (!loadHook()) return { ok: false, reason: 'The part that listens to keys could not be loaded on this computer.' }
  return { ok: true }
}

const button = (b: unknown): 'left' | 'right' | 'middle' | null => (b === 1 ? 'left' : b === 2 ? 'right' : b === 3 ? 'middle' : null)

function wire(lib: typeof Hook): void {
  if (wired) return
  wired = true
  const send = (event: InputEvent): void => {
    for (const fn of listeners) {
      try { fn(event) } catch (error) { console.error('Input listener failed:', error) }
    }
  }
  const mods = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): Modifiers =>
    ({ alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey })
  for (const type of ['keydown', 'keyup'] as const) {
    lib.on(type as 'keydown', (e) => send({ type, key: names.get(e.keycode) ?? `Key${e.keycode}`, keycode: e.keycode, ...mods(e) }))
  }
  for (const type of ['mousedown', 'mouseup', 'mousemove'] as const) {
    lib.on(type as 'mousedown', (e) => send({ type, x: e.x, y: e.y, button: type === 'mousemove' ? null : button(e.button), ...mods(e) }))
  }
}

/** Counted: call stopInput once for every startInput that returned ok. */
export function startInput(): Availability {
  const state = available()
  if (!state.ok || !hook) return state
  if (!running) {
    try {
      wire(hook)
      hook.start()
      running = true
    } catch (error) {
      console.error('Key listening could not start:', error)
      return { ok: false, reason: 'Listening to keys could not be started.' }
    }
  }
  users++
  return { ok: true }
}

export function stopInput(): void {
  if (users === 0 || --users > 0 || !running) return
  running = false
  try { hook?.stop() } catch (error) { console.error('Key listening could not stop:', error) }
}

export const inputRunning = (): boolean => running

/** Returns a function that stops listening. Events come only between startInput and stopInput. */
export function onInput(fn: (event: InputEvent) => void): () => void {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

/** On X11 keys other than letters only work a moment after startInput. Presses a key in the app in front. `release` lifts keys the person may still be holding. */
export function tapKey(key: string, modifiers: string[] = [], release: string[] = []): Availability {
  const state = canSend()
  if (!state.ok || !hook) return state
  try {
    for (const name of release) hook.keyToggle(codes[name], 'up')
    hook.keyTap(codes[key], modifiers.map((m) => codes[m]))
    return { ok: true }
  } catch (error) {
    console.error('Key could not be sent:', error)
    return { ok: false, reason: 'The text could not be pasted.' }
  }
}
