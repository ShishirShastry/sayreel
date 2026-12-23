import { desktopCapturer, shell, systemPreferences } from 'electron'
import type { PermissionName, PermissionState } from '@shared/types'

const names: PermissionName[] = ['microphone', 'camera', 'screen', 'accessibility']

type SystemStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'
export const fromSystem = (status: SystemStatus): PermissionState =>
  status === 'granted' ? 'granted' : status === 'not-determined' || status === 'unknown' ? 'ask' : 'denied'

const macPanes: Record<PermissionName, string> = {
  microphone: 'Privacy_Microphone',
  camera: 'Privacy_Camera',
  screen: 'Privacy_ScreenCapture',
  accessibility: 'Privacy_Accessibility'
}

function read(name: PermissionName): PermissionState {
  if (process.platform === 'darwin') {
    // macOS doesn't say whether it was refused or never asked, so "ask" is the honest answer.
    if (name === 'accessibility') return systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'ask'
    return fromSystem(systemPreferences.getMediaAccessStatus(name))
  }
  if (process.platform === 'win32' && (name === 'microphone' || name === 'camera')) return fromSystem(systemPreferences.getMediaAccessStatus(name))
  return 'not-needed'
}

export const getPermissions = (): Record<PermissionName, PermissionState> =>
  Object.fromEntries(names.map((n) => [n, read(n)])) as Record<PermissionName, PermissionState>

/** Asks the system, or opens the right page of its settings when it won't ask (again). */
export async function requestPermission(name: PermissionName): Promise<PermissionState> {
  if (!names.includes(name)) throw new Error('Unknown permission')
  const before = read(name)
  if (before === 'granted' || before === 'not-needed') return before
  if (process.platform === 'win32') {
    await shell.openExternal(`ms-settings:privacy-${name === 'camera' ? 'webcam' : 'microphone'}`)
    return before
  }
  if (name === 'accessibility') {
    // Shows the system's own question, with a button to its settings
    systemPreferences.isTrustedAccessibilityClient(true)
    return read(name)
  }
  if (before === 'ask' && name !== 'screen') {
    await systemPreferences.askForMediaAccess(name)
    return read(name)
  }
  if (name === 'screen' && before === 'ask') {
    // There is no question to ask for; trying to look at the screen makes macOS show one and list the app.
    await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => [])
    return read(name)
  }
  await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${macPanes[name]}`)
  return read(name)
}

/** The windows may use the microphone, camera and screen; nothing else needs a yes. */
export const allowed = new Set(['media', 'display-capture', 'clipboard-sanitized-write', 'fullscreen', 'speaker-selection'])
