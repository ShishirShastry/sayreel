import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Segment } from '@shared/types'
import { browsers, EXTENSION_ID, wrapper } from '../src/main/extension/install'
import { Link } from '../src/main/extension/link'
import { parse } from '../src/main/extension/messages'
import { CallWatch, type Call } from '../src/main/meetings/detect'
import { nameByPage, readSpeaking, Speaking } from '../src/main/meetings/speaking'

const folder = (): string => mkdtempSync(join(tmpdir(), 'extension-'))
const until = async (fn: () => unknown): Promise<void> => { for (let i = 0; i < 300 && !fn(); i++) await new Promise((r) => setTimeout(r, 10)) }

describe('the extension', () => {
  const manifest = JSON.parse(readFileSync(resolve('extension/manifest.json'), 'utf8'))
  it('has the id that the app lets in', () => {
    const hash = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)
    expect([...hash].map((c) => 'abcdefghijklmnop'[parseInt(c, 16)]).join('')).toBe(EXTENSION_ID)
  })
  it('stays small and asks for one permission', () => {
    expect(statSync(resolve('extension/call.js')).size).toBeLessThan(15_000)
    expect(manifest.permissions).toEqual(['nativeMessaging'])
    expect(manifest.host_permissions).toBeUndefined()
  })
})

describe('messages from the browser', () => {
  const read = (m: unknown) => parse(JSON.stringify(m))
  it('lets only known requests in', () => {
    expect(read({ type: 'record', id: 'x', path: '/etc' })).toEqual({ type: 'record' })
    expect(read({ type: 'call', page: 3, call: { app: 'meet', title: ' Weekly\n\u202esync ', joined: true, extra: 1 } }))
      .toEqual({ type: 'call', page: 3, call: { app: 'meet', title: 'Weekly sync', joined: true } })
    for (const m of [null, 1, [], {}, { type: 'settings:set' }, { type: 'call', page: 'a', call: null }, { type: 'call', page: 1, call: { app: 'other', joined: true } },
      { type: 'call', page: 1 }, { type: 'speaking', page: 1, name: {}, on: true }, { type: 'speaking', page: 1, name: ' ', on: true }, { type: 'toString' }]) expect(read(m)).toBeNull()
    expect(parse('{')).toBeNull()
  })
  it('shortens what a page writes', () => {
    const m = read({ type: 'speaking', page: 1, name: 'x'.repeat(9999), on: true })
    expect(m?.type === 'speaking' && m.name.length).toBe(60)
  })
})

describe.skipIf(process.platform === 'win32')('the link', () => {
  it('opens only with the secret, and carries messages through the host', async () => {
    const dir = folder()
    const heard: string[] = []
    const link = new Link(dir, { program: 'none', args: [] }, { opened: () => link.send({ type: 'state', recording: null }), closed: () => heard.push('closed'), message: (_, text) => heard.push(text) })
    await link.open()
    const { path } = JSON.parse(readFileSync(join(dir, 'link.json'), 'utf8')) as { path: string }
    expect([path, join(dir, 'link.json')].map((f) => statSync(f).mode & 0o777)).toEqual([0o600, 0o600])

    const stranger = connect(path)
    stranger.on('error', () => {})
    stranger.write('{"secret":"guess"}\n{"type":"record"}\n')
    await new Promise((r) => stranger.on('close', r))
    expect(heard).toEqual([])

    copyFileSync(resolve('src/main/extension/host.cjs'), join(dir, 'host.cjs'))
    const host = spawn(process.execPath, [join(dir, 'host.cjs')])
    let out = Buffer.alloc(0)
    host.stdout.on('data', (d: Buffer) => { out = Buffer.concat([out, d]) })
    const received = (): unknown[] => {
      const list = []
      for (let at = 0; at + 4 <= out.length;) {
        const end = at + 4 + out.readUInt32LE(at)
        list.push(JSON.parse(out.toString('utf8', at + 4, end)))
        at = end
      }
      return list
    }
    await until(() => received().length >= 2)
    expect(received()).toEqual([{ type: 'app', running: true }, { type: 'state', recording: null }])
    const body = Buffer.from('{"type":"speaking","page":1,"name":"Zoë","on":true}')
    const head = Buffer.alloc(4)
    head.writeUInt32LE(body.length)
    const whole = Buffer.concat([head, body])
    host.stdin.write(whole.subarray(0, 9)) // in two pieces
    await new Promise((r) => setTimeout(r, 30))
    host.stdin.write(whole.subarray(9))
    await until(() => heard.length)
    expect(heard).toEqual([body.toString()])

    // The app closes and comes back: the host finds it again.
    link.close()
    await until(() => received().length >= 3)
    expect(received().at(-1)).toEqual({ type: 'app', running: false })
    await link.open()
    await until(() => received().length >= 5)
    expect(received().at(-2)).toEqual({ type: 'app', running: true })
    host.stdin.end()
    expect(await new Promise((r) => host.on('exit', r))).toBe(0)
    link.close()
  })
  it('finds a shorter place when the folder’s path is too long for a socket', async () => {
    const dir = join(folder(), 'x'.repeat(90))
    await import('node:fs').then((fs) => fs.mkdirSync(dir))
    const link = new Link(dir, { program: 'none', args: [] }, { opened: () => {}, closed: () => {}, message: () => {} })
    await link.open()
    const { path } = JSON.parse(readFileSync(join(dir, 'link.json'), 'utf8')) as { path: string }
    expect(path.length).toBeLessThan(100)
    link.close()
    expect(existsSync(path)).toBe(false)
  })
})

describe('setting up browsers', () => {
  // The paths of a Mac and of Linux are put together by the system the test runs on.
  const plain = (text: string): string => text.replaceAll('\\', '/')
  it('knows their places', () => {
    expect(plain(browsers('darwin', '/Users/a', {})[0].at)).toBe('/Users/a/Library/Application Support/Google/Chrome')
    expect(plain(browsers('linux', '/home/a', {})[2].at)).toBe('/home/a/.config/BraveSoftware/Brave-Browser')
    expect(browsers('win32', 'C:\\', {})[1].at).toBe('HKCU\\Software\\Microsoft\\Edge')
  })
  it('quotes the paths it starts', () => {
    if (process.platform !== 'win32') expect(wrapper('/a/It\'s $HOME', '/b c', 'linux')).toBe(`#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '/a/It'\\''s $HOME' '/b c/host.cjs'\n`)
    expect(wrapper('C:\\100%\\S.exe', 'x', 'win32')).toContain('"C:\\100%%\\S.exe" "%~dp0host.cjs"')
  })
})

describe('names from the call page', () => {
  const seg = (start: number, end: number, speaker: string): Segment => ({ id: `${start}`, start, end, text: 'words', speaker })
  it('names a voice only when it is clear', () => {
    const said = [seg(0, 10, 's1'), seg(10, 20, 's2'), seg(20, 30, 's1'), seg(30, 34, 's3')]
    const spans = [{ name: 'Ada', start: 0.5, end: 10.5 }, { name: 'Ben', start: 10.5, end: 20.5 }, { name: 'Ada', start: 21, end: 29 }, { name: 'Ada', start: 30, end: 32 }, { name: 'Ben', start: 32, end: 34 }]
    expect(nameByPage(said, spans)).toEqual({ s1: 'Ada', s2: 'Ben' })
    expect(nameByPage(said, [])).toEqual({})
  })
  it('keeps who talked when', () => {
    const dir = folder()
    const who = new Speaking(dir)
    who.set('Ada', true, 1)
    who.set('Ada', true, 2)
    who.set('Ben', false, 2)
    who.set('Ada', false, 3)
    who.set('Ben', true, 4)
    who.end(6)
    expect(readSpeaking(dir)).toEqual([{ name: 'Ada', start: 1, end: 3 }, { name: 'Ben', start: 4, end: 6 }])
  })
  it('keeps the slower detection quiet while a call page is open', () => {
    const told: Call[] = []
    let page = true
    const watch = new CallWatch((c) => void told.push(c))
    const call: Call = { key: 'browser', app: 'meet', label: 'Google Meet' }
    for (let i = 0; i < 4; i++) watch.update([call], (c) => c.key === 'browser' && page)
    page = false
    for (let i = 0; i < 4; i++) watch.update([call], (c) => c.key === 'browser' && page)
    expect(told).toEqual([])
  })
})
