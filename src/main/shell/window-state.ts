import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { BrowserWindow, Rectangle } from 'electron'

export interface WindowState extends Partial<Rectangle> { width: number; height: number; maximized?: boolean }

export const minimum = { width: 900, height: 600 }
const standard: WindowState = { width: 1180, height: 780 }

/** Keeps a remembered window only where it can still be reached: screens come and go. */
export function fit(saved: unknown, screens: Rectangle[]): WindowState {
  const s = saved as Partial<WindowState> | null
  if (!s || typeof s !== 'object' || !Number.isFinite(s.width) || !Number.isFinite(s.height)) return standard
  const size = { width: Math.max(minimum.width, Math.round(s.width!)), height: Math.max(minimum.height, Math.round(s.height!)), maximized: s.maximized === true }
  if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) return size
  const [x, y] = [Math.round(s.x!), Math.round(s.y!)]
  // The title bar needs a grip of at least 120 x 30 px on some screen.
  const reachable = screens.some((d) => Math.min(x + size.width, d.x + d.width) - Math.max(x, d.x) >= 120 && y >= d.y - 5 && y + 30 <= d.y + d.height)
  return reachable ? { ...size, x, y } : size
}

export function loadWindowState(file: string, screens: Rectangle[]): WindowState {
  try {
    return fit(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null, screens)
  } catch {
    return standard
  }
}

export function rememberWindow(window: BrowserWindow, file: string): void {
  let timer: NodeJS.Timeout | undefined
  const save = (): void => {
    clearTimeout(timer)
    if (window.isDestroyed()) return
    try {
      writeFileSync(`${file}.new`, JSON.stringify({ ...window.getNormalBounds(), maximized: window.isMaximized() }))
      renameSync(`${file}.new`, file)
    } catch (error) {
      console.error('The window size could not be saved:', error)
    }
  }
  const later = (): void => {
    clearTimeout(timer)
    timer = setTimeout(save, 400)
  }
  window.on('resize', later)
  window.on('move', later)
  window.on('close', save)
}
