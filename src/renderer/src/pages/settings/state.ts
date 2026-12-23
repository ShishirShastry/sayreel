import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { DeepPartial, ModelInfo, PermissionName, PermissionState, Settings, StorageArea, StorageName } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { toast, toastError } from '@/ui'

interface AppInfo { version: string; platform: 'darwin' | 'win32' | 'linux'; wayland: boolean; dataFolder: string }
interface Shared { settings?: Settings; info?: AppInfo; models?: ModelInfo[]; storage?: Record<StorageName, StorageArea> }
/** One copy for the whole main window; filled by loadApp. */
export const useApp = create<Shared>(() => ({}))

export function loadApp(): () => void {
  void invoke('settings:get').then((settings) => useApp.setState({ settings })).catch(toastError)
  void invoke('app:info').then((info) => useApp.setState({ info })).catch(toastError)
  void invoke('models:list').then((models) => useApp.setState({ models })).catch(toastError)
  const off = [on('settings:changed', (settings) => useApp.setState({ settings })), on('models:changed', (models) => useApp.setState({ models }))]
  return () => off.forEach((f) => f())
}

export const save = (patch: DeepPartial<Settings>): Promise<void> =>
  invoke('settings:set', patch).then((settings) => useApp.setState({ settings }), (e) => { toast('The setting could not be saved.', { kind: 'error' }); console.warn(e) })

export const size = (mb: number): string => (mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.round(mb)} MB`)

export const bytes = (n: number): string => size(n / 1e6)
export const readStorage = (): Promise<void> => invoke('app:storage').then((storage) => useApp.setState({ storage }), (e) => console.warn(e))
/** Room a model needs while it installs, in bytes */
export const roomFor = (m: ModelInfo): number => (m.spaceMB ?? m.sizeMB * 1.05) * 1.048576e6

export type Permissions = Record<PermissionName, PermissionState>
/** Looks again while the window is visible, because the answer is given in the system's settings. */
export function usePermissions(): [Permissions | undefined, () => void] {
  const [state, set] = useState<Permissions>()
  const read = (): void => void invoke('permissions:get').then((now) => set((old) => (JSON.stringify(old) === JSON.stringify(now) ? old : now)), () => {})
  useEffect(() => {
    read()
    const timer = setInterval(() => { if (!document.hidden) read() }, 1500)
    return () => clearInterval(timer)
  }, [])
  return [state, read]
}

export const permissionTexts: Record<PermissionName, { title: string; why: string }> = {
  microphone: { title: 'Microphone', why: 'To hear you in meetings, dictation and videos.' },
  screen: { title: 'Screen and system sound', why: 'To record the screen, and the other people in a meeting.' },
  accessibility: { title: 'Accessibility', why: 'To type dictated text into other apps, and to follow the mouse in videos.' },
  camera: { title: 'Camera', why: 'Only for videos that show you.' }
}
