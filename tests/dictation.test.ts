import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '@shared/defaults'
import type { DictationEntry, DictationState, Segment, Settings } from '@shared/types'
import { toAccelerator, toHoldKey } from '@/pages/dictation/keys'
import { usage } from '@/pages/dictation/usage'
import { parseMac, parseX11 } from '../src/main/dictation/front-app'
import { History } from '../src/main/dictation/history'
import { HoldKey } from '../src/main/dictation/hold'
import { Dictation, type Parts } from '../src/main/dictation/session'
import { applySnippets, forTerminal, isTerminal, joinAfter, styleFor } from '../src/main/dictation/text'
import { isWayland, type InputEvent } from '../src/main/lib/input'

const snippets = [
  { id: '1', cue: 'my address', text: '12 Sample Street' },
  { id: '2', cue: 'my address in full', text: '12 Sample Street,\n1000 Exampletown. My address!' },
  { id: '3', cue: 'sign off', text: 'Best,\nMara' }
]

describe('text', () => {
  it('replaces a cue that was all that was said, whatever the punctuation', () => {
    expect(applySnippets('Sign off.', snippets)).toBe('Best,\nMara')
    expect(applySnippets('sign, off', snippets)).toBe('Best,\nMara')
  })
  it('replaces cues in a sentence, longest first, and never inside words or its own text', () => {
    expect(applySnippets('Send it to my address, please.', snippets)).toBe('Send it to 12 Sample Street, please.')
    expect(applySnippets('Send it to my address in full.', snippets)).toBe('Send it to 12 Sample Street,\n1000 Exampletown. My address!')
    expect(applySnippets('Assign offers to my addressee', snippets)).toBe('Assign offers to my addressee')
  })
  it('handles cues with accents and special characters', () => {
    expect(applySnippets('Das ist meine Straße.', [{ id: 'x', cue: 'Meine Straße', text: '$& (neu)' }])).toBe('Das ist $& (neu).')
  })
  it('chooses the style by the app, and ignores removed entries', () => {
    const styles = { chat: 'casual', 'chat work': 'formal', mail: null } as never
    expect(styleFor('Chat Work', styles, 'clean')).toBe('formal')
    expect(styleFor('Mail', styles, 'clean')).toBe('clean')
    expect(styleFor(undefined, styles, 'verbatim')).toBe('verbatim')
  })
  it('adds a space only where one belongs', () => {
    expect(joinAfter('Hello.', 'And')).toBe(' And')
    expect(joinAfter('Hello ', 'And')).toBe('And')
    expect(joinAfter('(', 'And')).toBe('And')
    expect(joinAfter('Hello', ', and')).toBe(', and')
  })
  it('never sends a line break to a terminal', () => {
    expect(isTerminal('Gnome-terminal')).toBe(true)
    expect(isTerminal('Slack')).toBe(false)
    expect(forTerminal('list files\nand stop\n')).toBe('list files and stop')
  })
  it('reads what the systems say about the app in front', () => {
    expect(parseMac('"LSDisplayName"="Notes"\n')).toBe('Notes')
    expect(parseX11('WM_CLASS(STRING) = "gnome-terminal-server", "Gnome-terminal"')).toBe('Gnome-terminal')
    expect(parseX11('WM_CLASS:  not found.')).toBeUndefined()
  })
})

function setup(change: Partial<Settings['dictation']> = {}, parts: Partial<Parts> = {}) {
  const states: DictationState[] = []
  const pushed: number[] = []
  const saved: DictationEntry[] = []
  const inserted: string[] = []
  const mic: boolean[] = []
  let heard: { onSegment: (s: Segment) => void; onPartial?: (t: string) => void } | undefined
  const cancelled = vi.fn()
  const polish = vi.fn(async (raw: string, _: { style: string; useModel?: boolean }) => raw.replace(/^um /, ''))
  const settings = { ...defaultSettings, dictation: { ...defaultSettings.dictation, ...change } }
  const d = new Dictation({
    settings: () => settings,
    speech: () => ({
      ready: () => true,
      warmUp: async () => {},
      transcribe: async () => ({ segments: [] }),
      live: (o) => {
        heard = o
        return { push: (p) => void pushed.push(p[0]), finish: async () => (pushed.length ? [{ id: 'a', start: 0, end: 1, text: 'um say my address' }] : []), cancel: cancelled }
      }
    }),
    text: () => ({ polish }) as never,
    micProblem: async () => undefined,
    mic: (open) => void mic.push(open),
    state: (s) => void states.push(s),
    frontApp: async () => 'Slack',
    insert: async (t) => { inserted.push(t); return { ok: true } },
    save: (e) => void saved.push(e),
    active: () => {},
    waits: { audioDone: 60, polish: 50, done: 10, problem: 10 },
    ...parts
  })
  return { d, states, pushed, saved, inserted, mic, polish, cancelled, heard: () => heard! }
}
const piece = (n: number): Float32Array => new Float32Array([n])

describe('session', () => {
  it('goes from speech to polished text at the cursor, and waits for the last audio', async () => {
    const t = setup({ snippets })
    await t.d.start()
    t.d.audio(piece(1))
    t.heard().onPartial?.('um say')
    expect(t.d.state).toEqual({ phase: 'listening', text: 'um say' })
    const stopped = t.d.stop()
    expect(t.mic).toEqual([true, false])
    t.d.audio(piece(2))
    t.d.audioDone()
    await stopped
    expect(t.pushed).toEqual([1, 2])
    expect(t.inserted).toEqual(['say 12 Sample Street'])
    expect(t.polish.mock.calls[0][1].style).toBe('casual')
    expect(t.saved[0]).toMatchObject({ raw: 'um say my address', app: 'Slack', inserted: true })
    await vi.waitFor(() => expect(t.d.state.phase).toBe('idle'))
  })
  it('drops everything on cancel, and late audio does not reach the next dictation', async () => {
    const t = setup()
    await t.d.start()
    t.d.audio(piece(1))
    t.d.cancel()
    expect(t.cancelled).toHaveBeenCalled()
    await t.d.start()
    t.d.audio(piece(2))
    t.d.audioDone()
    expect(t.d.state.phase).toBe('listening')
    t.d.audio(piece(3))
    expect(t.pushed).toEqual([1, 3])
    expect(t.inserted).toEqual([])
  })
  it('keeps what was said when the microphone is lost, and says why when nothing was', async () => {
    const t = setup()
    await t.d.start()
    t.d.audio(piece(1))
    t.d.audioDone('The microphone was disconnected.')
    await vi.waitFor(() => expect(t.inserted).toHaveLength(1))
    const none = setup()
    await none.d.start()
    none.d.audioDone('No microphone was found.')
    await vi.waitFor(() => expect(none.states).toContainEqual({ phase: 'error', message: 'No microphone was found.' }))
  })
  it('still inserts when the microphone window or the text model does not answer', async () => {
    const t = setup({ useModel: true })
    t.polish.mockImplementation((raw, o) => (o.useModel ? new Promise(() => {}) : Promise.resolve(`rules: ${raw}`)))
    await t.d.start()
    t.d.audio(piece(1))
    await t.d.stop()
    expect(t.inserted).toEqual(['rules: um say my address'])
    // The next one works too.
    await vi.waitFor(() => expect(t.d.state.phase).toBe('idle'))
    await t.d.start()
    t.d.audio(piece(5))
    expect(t.pushed).toEqual([1, 5])
  })
  it('says so when the text could only be copied', async () => {
    const t = setup({}, { insert: async () => ({ ok: false, reason: 'No.' }) })
    await t.d.start()
    t.d.audio(piece(1))
    const stopped = t.d.stop()
    t.d.audioDone()
    await stopped
    expect(t.d.state.message).toBe('Copied. Paste it yourself. No.')
    expect(t.saved[0].inserted).toBe(false)
  })
})

describe('keys', () => {
  const press = (type: 'keydown' | 'keyup', key = 'CtrlRight'): InputEvent => ({ type, key, keycode: 0, alt: false, ctrl: false, meta: false, shift: false })
  function holding() {
    let clock = 0
    let on = false
    const log: string[] = []
    const act = { start: () => { on = true; log.push('start') }, stop: () => { on = false; log.push('stop') }, cancel: () => { on = false; log.push('cancel') }, listening: () => on }
    const key = new HoldKey(act, 300, () => clock)
    return { log, send: (e: InputEvent, after = 0) => { clock += after; key.handle(e, 'CtrlRight') } }
  }
  it('listens while the key is held', () => {
    const t = holding()
    t.send(press('keydown'))
    t.send(press('keydown'), 200)
    t.send(press('keyup'), 900)
    expect(t.log).toEqual(['start', 'stop'])
  })
  it('keeps listening after two taps until the next one', () => {
    const t = holding()
    for (const type of ['keydown', 'keyup', 'keydown', 'keyup'] as const) t.send(press(type), 80)
    expect(t.log).toEqual(['start'])
    t.send(press('keydown'), 5000)
    t.send(press('keyup'), 80)
    expect(t.log).toEqual(['start', 'stop'])
  })
  it('cancels after one tap, and when the key is part of a shortcut', async () => {
    const t = holding()
    t.send(press('keydown'))
    t.send(press('keyup'), 50)
    await vi.waitFor(() => expect(t.log).toEqual(['start', 'cancel']))
    t.send(press('keydown'), 1000)
    t.send(press('keydown', 'C'), 100)
    t.send(press('keyup'), 100)
    expect(t.log).toEqual(['start', 'cancel', 'start', 'cancel'])
  })
  it('names pressed keys the way Electron and the key listener do', () => {
    const e = { key: 'k', code: 'KeyK', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false }
    expect(toAccelerator(e, false)).toEqual({ accelerator: 'CommandOrControl+Shift+K' })
    expect(toAccelerator(e, true)).toEqual({ accelerator: 'Control+Shift+K' })
    expect(toAccelerator({ ...e, ctrlKey: false }, false)).toHaveProperty('problem')
    expect(toAccelerator({ ...e, key: 'Control', code: 'ControlLeft' }, false)).toBeNull()
    expect(toHoldKey('ControlRight')).toBe('CtrlRight')
    expect(toHoldKey('KeyA')).toBeNull()
  })
  it('recognises Wayland', () => {
    expect(isWayland({ XDG_SESSION_TYPE: 'wayland' }, 'linux')).toBe(true)
    expect(isWayland({ XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'x' }, 'linux')).toBe(false)
    expect(isWayland({ WAYLAND_DISPLAY: 'wayland-0' }, 'darwin')).toBe(false)
  })
})

it('keeps history over a restart, newest first', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'dictation-')), 'a', 'history.json')
  const entry = (id: string): DictationEntry => ({ id, createdAt: '', raw: '', text: 'one two', duration: 1, inserted: true })
  const first = new History(file, 2)
  for (const id of ['a', 'b', 'c']) first.add(entry(id))
  await first.flush()
  expect(new History(file).list().map((e) => e.id)).toEqual(['c', 'b'])
  expect(usage(first.list())).toEqual({ words: 4, minutesSaved: 0, count: 2 })
})
