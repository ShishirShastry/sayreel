import { Menu, nativeImage, Tray, type Display } from 'electron'
import type { Rect } from '@shared/types'
import type { Box } from './cursor'

export const barSize = { width: 400, height: 64 }

/** Can our own windows be kept out of the picture? Linux has no way, and macOS 15 and later ignores the request. */
export const canHideFromCapture = (platform: string, release: string): boolean =>
  platform === 'win32' || (platform === 'darwin' && Number(release.split('.')[0]) < 24)

const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** Where the bar goes, and whether it would show in the video there. recorded = null for a single window. */
export function barPlace(recorded: Pick<Display, 'bounds' | 'workArea'> | null, region: Rect | undefined, all: Pick<Display, 'bounds' | 'workArea'>[], mayOverlap: boolean): { x: number; y: number; inPicture: boolean } {
  const home = recorded ?? all[0]
  const at = (area: Box, y = area.y + area.height - barSize.height - 24): { x: number; y: number } =>
    ({ x: Math.round(area.x + (area.width - barSize.width) / 2), y: Math.round(y) })
  if (!recorded || mayOverlap) return { ...at(home.workArea), inPicture: false }
  const { bounds: b, workArea: w } = home
  const picture = region ? { x: b.x + region.x * b.width, y: b.y + region.y * b.height, width: region.width * b.width, height: region.height * b.height } : b
  const free = [at(w), at(w, picture.y + picture.height + 12), at(w, w.y + 12)].find((p) =>
    !overlap({ ...p, ...barSize }, picture) && p.y >= w.y && p.y + barSize.height <= w.y + w.height)
  if (free) return { ...free, inPicture: false }
  const other = all.find((d) => !overlap(d.bounds, b))
  return other ? { ...at(other.workArea), inPicture: false } : { ...at(w), inPicture: true }
}

/** An icon in the menu bar or tray while recording, so that there is always a way to stop. */
export function recordingTray(actions: { stop: () => void; pause: (on: boolean) => void; showBar: () => void }): { update(paused: boolean, time: string): void; close(): void } {
  const size = 32
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const alpha = Math.max(0, Math.min(1, 10.5 - Math.hypot(x - 15.5, y - 15.5)))
    // Blue, green, red, alpha, multiplied by alpha
    pixels.set([0x2f * alpha, 0x4a * alpha, 0xe5 * alpha, 255 * alpha].map(Math.round), (y * size + x) * 4)
  }
  const tray = new Tray(nativeImage.createFromBitmap(pixels, { width: size, height: size, scaleFactor: 2 }))
  let was: boolean | undefined
  return {
    update(paused, time) {
      if (process.platform === 'darwin') tray.setTitle(` ${time}`, { fontType: 'monospacedDigit' })
      if (was === paused) return
      was = paused
      tray.setToolTip(paused ? 'Recording is paused' : 'Recording the screen')
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Stop recording', click: actions.stop },
        { label: paused ? 'Resume' : 'Pause', click: () => actions.pause(!paused) },
        { label: 'Show the recording bar', click: actions.showBar }
      ]))
    },
    close: () => tray.destroy()
  }
}
