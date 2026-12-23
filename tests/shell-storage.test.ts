import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Another drive: renaming a folder out of "old" fails there like it does between drives.
const disk = vi.hoisted(() => ({ other: false, copies: 0, failAfter: Infinity }))
vi.mock('node:fs/promises', async (load) => {
  const real = await load<typeof import('node:fs/promises')>()
  const fail = (code: string) => Promise.reject(Object.assign(new Error(code), { code }))
  return {
    ...real,
    rename: (a: string, b: string) => (disk.other && !a.endsWith('.moving') ? fail('EXDEV') : real.rename(a, b)),
    copyFile: (a: string, b: string) => (disk.copies++ >= disk.failAfter ? fail('ENOSPC') : real.copyFile(a, b))
  }
})
const { Storage } = await import('../src/main/shell/storage')

let data = ''
let other = ''
beforeEach(() => {
  Object.assign(disk, { other: false, copies: 0, failAfter: Infinity })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  data = mkdtempSync(join(tmpdir(), 'sayreel-test-'))
  other = mkdtempSync(join(tmpdir(), 'sayreel-test-'))
  mkdirSync(join(data, 'meetings/a'), { recursive: true })
  mkdirSync(join(data, 'projects/v'), { recursive: true })
  writeFileSync(join(data, 'meetings/a/meeting.json'), 'notes')
  writeFileSync(join(data, 'projects/v/screen.webm'), 'video')
})
const text = (...p: string[]): string => readFileSync(join(...p), 'utf8')

describe.each([['the same drive', false], ['another drive', true]])('recordings move to %s', (_, otherDrive) => {
  it('at the next start, and back again', async () => {
    disk.other = otherDrive
    const storage = new Storage(data)
    await storage.choose('recordings', other)
    expect(storage.paths().meetings).toBe(join(data, 'meetings'))
    const next = new Storage(data)
    expect(await next.move()).toEqual([])
    expect(next.paths()).toMatchObject({ models: join(data, 'models'), meetings: join(other, 'Sayreel/meetings') })
    expect([text(other, 'Sayreel/meetings/a/meeting.json'), text(other, 'Sayreel/projects/v/screen.webm')]).toEqual(['notes', 'video'])
    expect(readdirSync(join(other, 'Sayreel/meetings'))).toEqual(['a'])
    expect(existsSync(join(data, 'meetings'))).toBe(false)
    const back = new Storage(data)
    await back.choose('recordings', null)
    expect(await back.move()).toEqual([])
    expect(text(data, 'meetings/a/meeting.json')).toBe('notes')
    expect(back.folder('recordings')).toBe(data)
  })
})

it('a full drive leaves everything where it was', async () => {
  Object.assign(disk, { other: true, failAfter: 1 })
  const storage = new Storage(data)
  await storage.choose('recordings', other)
  expect((await storage.move())[0]).toMatch(/still in .* full/)
  expect([text(data, 'meetings/a/meeting.json'), text(data, 'projects/v/screen.webm')]).toEqual(['notes', 'video'])
  expect(readdirSync(join(other, 'Sayreel'))).toEqual([])
  expect(new Storage(data).waiting()).toBe(false)
})

it('goes on after being stopped between copying and deleting', async () => {
  disk.other = true
  const storage = new Storage(data)
  await storage.choose('recordings', other)
  const { id } = JSON.parse(text(data, 'folders.json')).next.recordings
  cpSync(join(data, 'meetings'), join(other, 'Sayreel/meetings'), { recursive: true })
  writeFileSync(join(other, 'Sayreel/meetings/.moved-by-sayreel'), id)
  expect(await new Storage(data).move()).toEqual([])
  expect(existsSync(join(data, 'meetings'))).toBe(false)
  expect([text(other, 'Sayreel/meetings/a/meeting.json'), text(other, 'Sayreel/projects/v/screen.webm')]).toEqual(['notes', 'video'])
})

it('never mixes with files that are there, and notices a missing drive', async () => {
  mkdirSync(join(other, 'Sayreel/meetings/b'), { recursive: true })
  const storage = new Storage(data)
  await expect(storage.choose('recordings', other)).rejects.toThrow(/already/)
  await expect(storage.choose('recordings', join(data, 'meetings'))).rejects.toThrow(/inside/)
  // Models are empty here, so they just use the new place.
  await storage.choose('models', other)
  await storage.move()
  expect(storage.paths().models).toBe(join(other, 'Sayreel/models'))
  writeFileSync(join(data, 'folders.json'), JSON.stringify({ at: { models: '/nowhere/Sayreel' } }))
  expect(new Storage(data).unreachable()).toEqual(['models'])
  expect(new Storage(data).paths(['models']).models).toBe(join(data, 'models'))
})
