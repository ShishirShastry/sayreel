import { fileURLToPath } from 'node:url'
import { BrowserWindow, screen } from 'electron'
import type { Rect } from '@shared/types'
import type { Context } from '../context'

type Choice = { displayId: string; rect: Rect } | null

/** One clear window on every screen. The first answer closes them all. */
export function registerRegion(ctx: Context): void {
  let answer: ((choice: Choice) => void) | null = null

  ctx.handle('recorder:regionDone', (choice) => {
    const display = choice && screen.getAllDisplays().find((d) => String(d.id) === choice.displayId)
    const r = choice?.rect
    const good = display && r && [r.x, r.y, r.width, r.height].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) && r.width > 0 && r.height > 0
    answer?.(good ? { displayId: choice.displayId, rect: { x: r.x, y: r.y, width: Math.min(r.width, 1 - r.x), height: Math.min(r.height, 1 - r.y) } } : null)
  })

  ctx.handle('recorder:pickRegion', async (displayId) => {
    answer?.(null)
    const main = ctx.getWindow('main')
    if (!main) return null
    const page = main.webContents.getURL().split(/[?#]/)[0]
    const windows: BrowserWindow[] = []
    main.hide()
    try {
      return await new Promise<Choice>((resolve, reject) => {
        answer = resolve
        const displays = screen.getAllDisplays()
        const front = displays.find((d) => String(d.id) === displayId) ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
        for (const display of displays) {
          const window = new BrowserWindow({
            ...display.bounds,
            show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
            fullscreenable: false, skipTaskbar: true, enableLargerThanScreen: true, roundedCorners: false, title: 'Choose an area',
            webPreferences: {
              preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)),
              sandbox: true, contextIsolation: true, nodeIntegration: false
            }
          })
          windows.push(window)
          window.setAlwaysOnTop(true, 'screen-saver')
          window.on('closed', () => resolve(null))
          window.once('ready-to-show', () => {
            window.setBounds(display.bounds)
            if (display.id === front.id) window.show()
            else window.showInactive()
          })
          const { x, y } = display.bounds
          const query = new URLSearchParams({
            window: 'region-picker', display: String(display.id), x: String(x), y: String(y),
            width: String(display.bounds.width), height: String(display.bounds.height), scale: String(display.scaleFactor)
          })
          window.loadURL(`${page}?${query}`).catch(reject)
        }
      })
    } finally {
      answer = null
      for (const w of windows) if (!w.isDestroyed()) w.destroy()
      if (!main.isDestroyed()) main.show()
    }
  })
}
