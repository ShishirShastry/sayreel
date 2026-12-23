import { app, Menu, type MenuItemConstructorOptions } from 'electron'
import type { Context } from '../context'

/** Without the edit roles, copy and paste don't work in text fields on macOS. */
export function setAppMenu(ctx: Context): void {
  const go = (route: string) => () => void ctx.showMain(route)
  const mac = process.platform === 'darwin'
  const settings: MenuItemConstructorOptions = { label: 'Settings', accelerator: 'CommandOrControl+,', click: go('settings') }
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{
      label: app.name,
      submenu: [
        { label: 'About Sayreel', click: go('settings/about') }, { type: 'separator' }, settings, { type: 'separator' },
        { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }
      ]
    } satisfies MenuItemConstructorOptions] : []),
    { label: 'File', submenu: [...(mac ? [] : [settings, { type: 'separator' } as const]), { role: 'close' }, ...(mac ? [] : [{ role: 'quit' } as const])] },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Home', accelerator: 'CommandOrControl+1', click: go('home') },
        { label: 'Meetings', accelerator: 'CommandOrControl+2', click: go('meetings') },
        { label: 'Dictation', accelerator: 'CommandOrControl+3', click: go('dictation') },
        { label: 'Screen videos', accelerator: 'CommandOrControl+4', click: go('recorder') },
        { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ role: 'reload' } as const, { role: 'toggleDevTools' } as const])
      ]
    },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
