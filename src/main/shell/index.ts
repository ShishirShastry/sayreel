import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultSettings } from '@shared/defaults'
import type { DeepPartial, Settings } from '@shared/types'
import type { Context, Register } from '../context'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function merge<T>(base: T, patch: unknown): T {
  if (!isObject(base) || !isObject(patch)) return (patch === undefined ? base : patch) as T
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (key === '__proto__') continue
    out[key] = key in out ? merge(out[key], value) : value
  }
  return out as T
}

export function createSettings(folder: string): Context['settings'] {
  const file = join(folder, 'settings.json')
  let current = defaultSettings
  try {
    if (existsSync(file)) current = merge(defaultSettings, JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    console.error('Settings could not be read, using the defaults:', error)
  }
  const listeners: ((now: Settings, before: Settings) => void)[] = []
  return {
    get: () => current,
    set: (patch: DeepPartial<Settings>) => {
      const before = current
      current = merge(current, patch)
      writeFileSync(`${file}.new`, JSON.stringify(current, null, 2))
      renameSync(`${file}.new`, file)
      for (const fn of listeners) fn(current, before)
      return current
    },
    onChange: (fn) => void listeners.push(fn)
  }
}

export const register: Register = (ctx) => {
  ctx.handle('settings:get', () => ctx.settings.get())
  ctx.handle('settings:set', (patch) => ctx.settings.set(patch))
  ctx.settings.onChange((now) => ctx.emit('settings:changed', now))
}
