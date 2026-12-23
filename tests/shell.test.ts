import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, desktopCapturer: {}, shell: {}, systemPreferences: {}, nativeTheme: {}, Notification: {}, session: {}, Menu: {}, Tray: {}, nativeImage: {} }))
vi.mock('../src/main/shell/tray', () => ({ createTray: () => null }))
vi.mock('../src/main/lib/input', () => ({ isWayland: () => false }))

const { createSettings, merge } = await import('../src/main/shell')
const { desktopEntry } = await import('../src/main/shell/login')
const { fromSystem } = await import('../src/main/shell/permissions')
const { fit } = await import('../src/main/shell/window-state')
const { recent, when } = await import('../src/renderer/src/pages/home/recent')

describe('settings', () => {
  it('replaces lists, merges objects and ignores prototype keys', () => {
    const out = merge({ a: { b: 1, c: 2 }, list: [1, 2] }, JSON.parse('{"a":{"b":5},"list":[3],"__proto__":{"bad":true}}'))
    expect(out).toEqual({ a: { b: 5, c: 2 }, list: [3] })
    expect(({} as { bad?: boolean }).bad).toBeUndefined()
  })
  it('are stored, read back, and survive a damaged file', () => {
    const folder = mkdtempSync(join(tmpdir(), 'sayreel-test-'))
    createSettings(folder).set({ theme: 'dark', recorder: { countdown: 5 } })
    const again = createSettings(folder).get()
    expect([again.theme, again.recorder.countdown, again.recorder.fps]).toEqual(['dark', 5, 60])
    writeFileSync(join(folder, 'settings.json'), '{"theme":')
    expect(createSettings(folder).get().theme).toBe('system')
  })
})

describe('window', () => {
  const screens = [{ x: 0, y: 25, width: 1440, height: 875 }]
  it('comes back where it was, unless that screen is gone', () => {
    expect(fit({ x: 100, y: 80, width: 1000, height: 700 }, screens)).toMatchObject({ x: 100, y: 80, width: 1000, height: 700 })
    expect(fit({ x: 2500, y: 80, width: 1000, height: 700 }, screens)).not.toHaveProperty('x')
    expect(fit({ width: 10, height: 10 }, screens)).toMatchObject({ width: 900, height: 600 })
    expect(fit('nonsense', screens)).toMatchObject({ width: 1180, height: 780 })
  })
})

it('system answers become one of our states', () => {
  expect(['granted', 'not-determined', 'denied', 'restricted'].map((s) => fromSystem(s as 'granted'))).toEqual(['granted', 'ask', 'denied', 'denied'])
})

it('starts at login on Linux from a path with odd characters', () => {
  expect(desktopEntry('/home/ada/My $apps/100%.AppImage')).toContain('Exec="/home/ada/My \\\\$apps/100%%.AppImage" --hidden')
})

it('home lists the newest things of every kind', () => {
  const day = (d: number): string => new Date(2026, 4, d, 12).toISOString()
  const list = recent(
    [{ id: 'm', title: 'Planning', createdAt: day(1), duration: 60, status: 'ready', preview: 'We chose blue' }],
    [{ id: 'd', createdAt: day(3), raw: '', text: 'Hello Bram', duration: 2, inserted: true }],
    [{ id: 'v', title: 'Demo', createdAt: day(2), duration: 9 }], [], 2)
  expect(list.map((r) => r.id)).toEqual(['d', 'v'])
  expect(when(day(2), new Date(2026, 4, 3, 1))).toBe('Yesterday')
})

it('every package has its licence listed', () => {
  const { parts } = JSON.parse(readFileSync('src/renderer/src/pages/settings/licences.json', 'utf8')) as { parts: { name: string }[] }
  const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies: Record<string, string> }
  expect(Object.keys(dependencies).filter((d) => !parts.some((p) => p.name === d))).toEqual([])
})
