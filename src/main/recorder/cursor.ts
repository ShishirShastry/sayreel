import type { ClickEvent, CursorSample, CursorTrack, KeyEvent, TypingSpan } from '@shared/types'
import type { InputEvent } from '../lib/input'

export interface Point { x: number; y: number }
export type Box = Point & { width: number; height: number }

/** A wider margin than 0..1, so that the pointer can glide out of the picture instead of stopping at its edge. */
const near = (v: number): number => Math.round(Math.min(1.1, Math.max(-0.1, v)) * 1e5) / 1e5

/** Place of a screen point in a box, 0..1 */
export const placeIn = (p: Point, box: Box): Point => ({ x: (p.x - box.x) / box.width, y: (p.y - box.y) / box.height })

/**
 * A window that changes size while it is recorded is fitted into the picture size it had at the start,
 * with bars on the sides. The pointer has to follow.
 */
export function placeInWindow(p: Point, now: Box, first: { width: number; height: number }): Point {
  const scale = Math.min(first.width / now.width, first.height / now.height)
  const inside = placeIn(p, now)
  const [w, h] = [now.width * scale, now.height * scale]
  return {
    x: (inside.x * w + (first.width - w) / 2) / first.width,
    y: (inside.y * h + (first.height - h) / 2) / first.height
  }
}

const isInside = (p: Point): boolean => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1
const modifier = /^(Ctrl|Alt|Shift|Meta)(Right|Left)?$/
const notTyping = /^(F\d+|Escape|Arrow\w+|Home|End|Page\w+|Insert|CapsLock|NumLock|ScrollLock|PrintScreen|Key\d+)$/
const shown: Record<string, string> = {
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc', Comma: ',', Period: '.', Slash: '/', Semicolon: ';',
  Equal: '=', Minus: '-', Backquote: '`', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Quote: '\''
}
const macShown: Record<string, string> = { Enter: '↩', Backspace: '⌫', Delete: '⌦', Tab: '⇥', Escape: '⎋' }

type KeyPress = Extract<InputEvent, { type: 'keydown' | 'keyup' }>

/**
 * The text for a shortcut, or null when the keys may be typed text. Alt alone, and Ctrl with Alt on Windows
 * (which is what AltGr sends), are used to type letters such as é and @, so those never become labels.
 */
export function shortcutLabel(e: KeyPress, platform: string): string | null {
  if (modifier.test(e.key)) return null
  const named = notTyping.test(e.key)
  const strong = e.ctrl || e.meta
  if (!strong && !(named && e.alt)) return null
  if (!named && e.ctrl && e.alt && !e.meta && platform !== 'darwin') return null
  const mac = platform === 'darwin'
  const mods = mac
    ? [e.ctrl && '⌃', e.alt && '⌥', e.shift && '⇧', e.meta && '⌘']
    : [e.ctrl && 'Ctrl', e.meta && (platform === 'win32' ? 'Win' : 'Super'), e.alt && 'Alt', e.shift && 'Shift']
  return [...mods.filter(Boolean), (mac && macShown[e.key]) || (shown[e.key] ?? e.key.replace(/^(Numpad|Digit)/, ''))].join(' ')
}

/** Collects the pointer, clicks, shortcuts and typing spans of one recording. Times are recorded seconds. */
export class CursorLog {
  readonly track: CursorTrack = { samples: [], clicks: [], keys: [], typing: [] }
  private lines: string[] = []
  private still: number | null = null
  private held = new Set<number>()

  constructor(private platform: string = process.platform) {}

  move(t: number, at: Point): void {
    const s = { t: Math.round(t * 1000) / 1000, x: near(at.x), y: near(at.y) }
    const last = this.track.samples.at(-1)
    if (last && s.t <= last.t) return
    if (last && last.x === s.x && last.y === s.y) {
      this.still = s.t
      return
    }
    // While the pointer rests nothing is written, except where the rest ends, so that a player does not drift across it.
    if (last && this.still !== null && this.still > last.t) this.sample({ ...last, t: this.still })
    this.still = null
    this.sample(s)
  }

  private sample(s: CursorSample): void {
    this.track.samples.push(s)
    this.lines.push(JSON.stringify({ s: [s.t, s.x, s.y] }))
  }

  input(moment: number, e: InputEvent, at: Point | null): void {
    const t = Math.round(moment * 1000) / 1000
    if (e.type === 'mousedown' || e.type === 'mouseup') {
      if (!at || !e.button) return
      const down = e.type === 'mousedown'
      const open = this.track.clicks.findLast((c) => c.button === e.button)?.type === 'down'
      if (down ? !isInside(at) : !open) return
      const click: ClickEvent = { t, x: near(at.x), y: near(at.y), button: e.button, type: down ? 'down' : 'up' }
      this.track.clicks.push(click)
      this.lines.push(JSON.stringify({ c: click }))
    } else if (e.type === 'keyup') {
      this.held.delete(e.keycode)
    } else if (e.type === 'keydown') {
      const label = shortcutLabel(e, this.platform)
      if (label) {
        if (this.held.has(e.keycode)) return
        this.held.add(e.keycode)
        const key: KeyEvent = { t, label }
        this.track.keys.push(key)
        this.lines.push(JSON.stringify({ k: key }))
      } else if (!modifier.test(e.key) && !notTyping.test(e.key)) this.typed(t)
    }
  }

  private typed(t: number): void {
    const last = this.track.typing.at(-1)
    if (last && t - last.end < 1.5) last.end = Math.max(last.end, t)
    else this.track.typing.push({ start: t, end: t + 0.1 })
    this.lines.push(JSON.stringify({ t: this.track.typing.at(-1) }))
  }

  /** What is new since the last call, one JSON value per line, for the file that survives a crash */
  takeLines(): string {
    const text = this.lines.length ? `${this.lines.join('\n')}\n` : ''
    this.lines = []
    return text
  }

  /** The finished track. The shortcut that ended the recording is left out. */
  finish(duration: number): CursorTrack {
    const last = this.track.samples.at(-1)
    if (last && this.still !== null && this.still > last.t) this.sample({ ...last, t: this.still })
    return trim(this.track, duration)
  }
}

function trim(track: CursorTrack, duration: number): CursorTrack {
  return {
    samples: track.samples.filter((s) => s.t <= duration),
    clicks: track.clicks.filter((c) => c.t <= duration),
    keys: track.keys.filter((k) => k.t <= duration - 0.4),
    typing: track.typing.filter((s) => s.start < duration).map((s) => ({ start: s.start, end: Math.min(s.end, duration) }))
  }
}

/** Reads the lines back after a crash. The last one may be cut off. */
export function parseLines(text: string, duration: number): CursorTrack {
  const samples: CursorSample[] = []
  const clicks: ClickEvent[] = []
  const keys: KeyEvent[] = []
  const typing = new Map<number, TypingSpan>()
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      const v = JSON.parse(line) as { s?: number[]; c?: ClickEvent; k?: KeyEvent; t?: TypingSpan }
      if (v.s) samples.push({ t: v.s[0], x: v.s[1], y: v.s[2] })
      if (v.c) clicks.push(v.c)
      if (v.k) keys.push(v.k)
      if (v.t) typing.set(v.t.start, v.t)
    } catch { /* cut off */ }
  }
  return trim({ samples, clicks, keys, typing: [...typing.values()] }, duration)
}
