import { app, desktopCapturer, session, webContents, type WebContents } from 'electron'
import { isWayland } from './input'

/**
 * The one handler for getDisplayMedia in the app. Say what the next request should get, then let
 * the window call getDisplayMedia({ video: true, audio }). Each answer is used once.
 *
 * - sourceId: a desktopCapturer id. Left out, the picture is the asking window itself: that needs
 *   no screen permission and opens no picker, for when only the sound is wanted.
 * - audio: true gives the computer's sound ('loopback').
 * - from: the window that will ask. Pass it, so that two features recording at once can't swap answers.
 */
export interface NextDisplayMedia {
  sourceId?: string
  audio: boolean
}

const waiting: (NextDisplayMedia & { from?: number; until: number })[] = []
let installed = false

// Chromium's PulseAudio loopback is off unless asked for. Must be set before the app is ready.
if (process.platform === 'linux') {
  const name = 'enable-features'
  const before = app.commandLine.getSwitchValue(name)
  if (!before.includes('PulseaudioLoopbackForScreenShare')) {
    app.commandLine.appendSwitch(name, [before, 'PulseaudioLoopbackForScreenShare'].filter(Boolean).join(','))
  }
}

export function nextDisplayMedia(next: NextDisplayMedia, from?: WebContents): void {
  install()
  const now = Date.now()
  for (let i = waiting.length - 1; i >= 0; i--) {
    if (waiting[i].until < now || waiting[i].from === from?.id) waiting.splice(i, 1)
  }
  waiting.push({ ...next, from: from?.id, until: now + 30_000 })
}

function install(): void {
  if (installed) return
  installed = true
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    // An empty answer refuses the request; the window gets a NotAllowedError or AbortError.
    const refuse = (): void => {
      try { callback({}) } catch { /* Electron throws after refusing */ }
    }
    void (async () => {
      const frame = request.frame
      const owner = frame ? frame.top ?? frame : null
      const id = owner ? webContentsIdOf(owner) : undefined
      let at = waiting.findIndex((w) => w.from !== undefined && w.from === id)
      if (at < 0) at = waiting.findIndex((w) => w.from === undefined)
      const next = at < 0 ? undefined : waiting.splice(at, 1)[0]
      if (!next || !frame || next.until < Date.now()) return refuse()
      const audio = next.audio && request.audioRequested ? ('loopback' as const) : undefined
      if (!next.sourceId) return callback({ video: frame, audio })
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } })
      // On Wayland the person has just chosen in the system's own picker, which gives that one source.
      const source = sources.find((s) => s.id === next.sourceId) ?? (isWayland() ? sources[0] : undefined)
      if (!source) return refuse()
      callback({ video: source, audio })
    })().catch((error) => {
      console.error('Screen or sound could not be shared:', error)
      refuse()
    })
  })
}

function webContentsIdOf(frame: Electron.WebFrameMain): number | undefined {
  return webContents.fromFrame(frame)?.id
}
