import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions, type NativeImage } from 'electron'
import recording from '../../../build/tray/recording.png?asset'
import recording2 from '../../../build/tray/recording-2x.png?asset'
import template from '../../../build/tray/template.png?asset'
import template2 from '../../../build/tray/template-2x.png?asset'
import plain from '../../../build/tray/tray.png?asset'
import plain2 from '../../../build/tray/tray-2x.png?asset'
import type { Context } from '../context'

const picture = (small: string, large: string, isTemplate = false): NativeImage => {
  const image = nativeImage.createEmpty()
  image.addRepresentation({ scaleFactor: 1, buffer: nativeImage.createFromPath(small).toPNG() })
  image.addRepresentation({ scaleFactor: 2, buffer: nativeImage.createFromPath(large).toPNG() })
  if (isTemplate) image.setTemplateImage(true)
  return image
}

export interface TrayState {
  meeting: { id: string } | null
  recorder: 'idle' | 'recording' | 'paused'
  dictating: boolean
}

/** What the menu can do. Actions go through the same requests the windows use. */
export interface TrayActions {
  dictation(): void
  meeting(): void
  screen(): void
  screenshot(kind: 'area' | 'window' | 'screen'): void
}

/** Returns a function that shows a new state, or null when this desktop has no tray. */
export function createTray(ctx: Context, actions: TrayActions): ((state: TrayState) => void) | null {
  let tray: Tray
  const images = {
    idle: process.platform === 'darwin' ? picture(template, template2, true) : picture(plain, plain2),
    busy: picture(recording, recording2)
  }
  try {
    tray = new Tray(images.idle)
  } catch (error) {
    console.error('The tray icon could not be shown:', error)
    return null
  }
  let last = ''
  const show = (state: TrayState): void => {
    const shortcuts = ctx.settings.get()
    const key = JSON.stringify([state, shortcuts.dictation.toggleShortcut, shortcuts.recorder.shortcut, shortcuts.screenshots.shortcuts])
    if (key === last) return
    last = key
    const busy = !!state.meeting || state.recorder !== 'idle'
    tray.setImage(busy ? images.busy : images.idle)
    tray.setToolTip(state.recorder !== 'idle' ? 'Sayreel: recording the screen' : state.meeting ? 'Sayreel: recording a meeting' : 'Sayreel')
    // Only shown here; the features register them. Linux tray menus can't show them.
    const hint = (accelerator: string): Partial<MenuItemConstructorOptions> => (accelerator && process.platform !== 'linux' ? { accelerator, registerAccelerator: false } : {})
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: state.dictating ? 'Stop dictation' : 'Start dictation', click: actions.dictation, ...hint(shortcuts.dictation.toggleShortcut) },
      { label: state.meeting ? 'Stop meeting recording' : 'Record a meeting', click: actions.meeting },
      { label: state.recorder === 'idle' ? 'Record the screen' : 'Stop screen recording', click: actions.screen, ...hint(shortcuts.recorder.shortcut) },
      { label: 'Take a screenshot', submenu: ([['area', 'Area'], ['window', 'Window'], ['screen', 'Screen']] as const).map(([kind, label]) => ({
        label, click: () => actions.screenshot(kind), ...hint(shortcuts.screenshots.shortcuts[kind])
      })) },
      { type: 'separator' },
      { label: 'Open Sayreel', click: () => void ctx.showMain() },
      { label: 'Settings', click: () => void ctx.showMain('settings') },
      { type: 'separator' },
      { label: 'Quit Sayreel', click: () => app.quit() }
    ]))
  }
  if (process.platform === 'win32') tray.on('click', () => void ctx.showMain())
  show({ meeting: null, recorder: 'idle', dictating: false })
  return show
}
