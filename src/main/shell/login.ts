import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'

/** Quoting of the desktop entry format: inside double quotes, \ " ` and $ get a backslash; % is doubled. */
export const desktopEntry = (program: string): string => {
  const path = program.replace(/[\\"`$]/g, '\\$&').replaceAll('\\', '\\\\').replaceAll('%', '%%')
  return `[Desktop Entry]\nType=Application\nName=Sayreel\nExec="${path}" --hidden\nX-GNOME-Autostart-enabled=true\n`
}

export function setLaunchAtLogin(on: boolean): void {
  // In development this would start the bare Electron program.
  if (!app.isPackaged) return
  if (process.platform !== 'linux') return app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] })
  const folder = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'autostart')
  const file = join(folder, 'sayreel.desktop')
  if (!on) return rmSync(file, { force: true })
  mkdirSync(folder, { recursive: true })
  // An AppImage runs from a temporary mount; APPIMAGE is the real file.
  writeFileSync(file, desktopEntry(process.env.APPIMAGE ?? process.execPath))
}

export const startedHidden = (): boolean =>
  process.argv.includes('--hidden') || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin)
