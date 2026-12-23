import { execFile } from 'node:child_process'
import { BrowserWindow, clipboard, ClipboardItem } from 'electron'
import { canSend, isWayland, tapKey, type Availability } from '../lib/input'
import { forTerminal, isOldTerminal, isTerminal, joinAfter } from './text'

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const run = (file: string, args: string[]): Promise<boolean> => new Promise((r) => execFile(file, args, { timeout: 2000 }, (error) => r(!error)))

/** Everything on the clipboard that can be read, kept in memory only. Returns how to put it back, or nothing if it is unreadable. */
async function saveClipboard(): Promise<(() => Promise<void>) | undefined> {
  try {
    const items = await clipboard.read()
    if (items.every((item) => !item.types.length)) return async () => clipboard.clear()
    const saved = (await Promise.all(items.map(async (item) => {
      const data: Record<string, Blob | Electron.ClipboardBookmark> = {}
      for (const type of item.types) {
        try { data[type] = await item.getType(type) } catch { /* a format that cannot be read */ }
      }
      return data
    }))).filter((d) => Object.keys(d).length)
    if (!saved.length) return undefined
    return async () => {
      const write = (keep: (type: string) => boolean): Promise<void> => clipboard.write(saved
        .map((d) => Object.fromEntries(Object.entries(d).filter(([t]) => keep(t))))
        .filter((d) => Object.keys(d).length)
        .map((d) => new ClipboardItem(d as Record<string, Blob>)))
      // Some systems refuse unusual formats; the usual ones must come back in any case.
      try { await write(() => true) } catch { await write((t) => /^(text\/(plain|html|rtf)|image\/png)$/.test(t)) }
    }
  } catch (error) {
    console.error('The clipboard could not be saved:', error)
    return undefined
  }
}

/** Asks clipboard history tools to leave the short-lived text alone, where there is a way to ask. */
async function writeForMoment(text: string): Promise<void> {
  const mark = { darwin: 'org.nspasteboard.TransientType', win32: 'ExcludeClipboardContentFromMonitorProcessing' }[process.platform as string]
  if (mark) {
    try {
      await clipboard.write([new ClipboardItem({ 'text/plain': text, [`electron application/osclipboard;format="${mark}"`]: new Blob(['1']) })])
      if ((await clipboard.readText()) === text) return
    } catch { /* plain writing below */ }
  }
  await clipboard.writeText(text)
}

async function pasteWayland(): Promise<Availability> {
  if (await run('wtype', ['-M', 'ctrl', 'v', '-m', 'ctrl'])) return { ok: true }
  if (await run('ydotool', ['key', '29:1', '47:1', '47:0', '29:0'])) return { ok: true }
  return { ok: false, reason: 'This desktop (Wayland) does not let apps paste for you.' }
}

export function canPaste(): Availability {
  if (isWayland()) return { ok: false, reason: 'This desktop uses Wayland, which usually does not let apps paste into other apps. Your text will be on the clipboard, ready to paste.' }
  return canSend()
}

/** One of our own windows is in front: no clipboard needed, and the text before the cursor is known. */
async function insertHere(window: BrowserWindow, text: string): Promise<boolean> {
  const before = (await window.webContents.executeJavaScript(`(() => {
    const e = document.activeElement
    if (!e || e.disabled || e.readOnly) return null
    if (e.isContentEditable) return ''
    if (e.tagName !== 'TEXTAREA' && !(e.tagName === 'INPUT' && /^(text|search)$/.test(e.type))) return null
    return e.value.slice(0, e.selectionStart ?? 0)
  })()`)) as string | null
  if (before === null) return false
  await window.webContents.insertText(joinAfter(before, text))
  return true
}

let restoring: Promise<void> = Promise.resolve()

/** Puts text at the cursor. If that is impossible the text stays on the clipboard. `held` are keys the person may still be pressing. */
export async function insertText(text: string, app: string | undefined, held: string[]): Promise<Availability> {
  const own = BrowserWindow.getFocusedWindow()
  if (own) {
    if (await insertHere(own, text).catch(() => false)) return { ok: true }
    await clipboard.writeText(text)
    return { ok: false, reason: 'No text field was selected.' }
  }
  await restoring
  const wayland = isWayland()
  if (!wayland) {
    const able = canSend()
    if (!able.ok) {
      await clipboard.writeText(text)
      return able
    }
  }
  const terminal = isTerminal(app)
  const out = terminal ? forTerminal(text) : text
  const linuxTerminal = terminal && process.platform === 'linux'
  if (linuxTerminal && isOldTerminal(app)) {
    await clipboard.writeText(out)
    await clipboard.selection?.writeText(out)
    return { ok: false, reason: 'In this terminal, paste with the middle mouse button.' }
  }
  const restore = await saveClipboard()
  await writeForMoment(out)
  await pause(30)
  const result = wayland ? await pasteWayland()
    : process.platform === 'darwin' ? tapKey('V', ['Meta'], held)
    : linuxTerminal ? tapKey('V', ['Ctrl', 'Shift'], held)
    : terminal && /WindowsTerminal/i.test(app!) ? tapKey('V', ['Ctrl', 'Shift'], held)
    : tapKey('V', ['Ctrl'], held)
  if (!result.ok) {
    await clipboard.writeText(text)
    return result
  }
  // Apps read the clipboard a little later. Too early would paste the old content.
  if (restore) {
    restoring = pause(700)
      .then(async () => { if ((await clipboard.readText()) === out) await restore() })
      .catch((error) => console.error('The clipboard could not be restored:', error))
  }
  return result
}
/** Waits until the person's own clipboard is back. */
export const clipboardRestored = (): Promise<void> => restoring
