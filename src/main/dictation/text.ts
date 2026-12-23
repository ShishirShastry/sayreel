import type { DictationStyle, Snippet } from '@shared/types'

const words = (text: string): string[] => text.match(/[\p{L}\p{M}\p{N}']+/gu) ?? []
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Replaces spoken cues with their text. A cue that is all that was said gives exactly the snippet. */
export function applySnippets(text: string, snippets: Snippet[]): string {
  const known = snippets
    .map((s) => ({ words: words(s.cue).map((w) => w.toLowerCase()), text: s.text }))
    .filter((s) => s.words.length > 0)
    .sort((a, b) => b.words.length - a.words.length)
  if (!known.length) return text
  const find = (said: string[]): (typeof known)[number] | undefined =>
    known.find((s) => s.words.length === said.length && s.words.every((w, i) => w === said[i].toLowerCase()))
  const whole = find(words(text))
  if (whole) return whole.text
  // One pass, so that a snippet's own text is never searched again.
  const cue = known.map((s) => s.words.map(escape).join("[^\\p{L}\\p{N}']+")).join('|')
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}'])(${cue})(?![\\p{L}\\p{N}'])([.!?,]?)`, 'giu'), (all, said: string, end: string) => {
    const hit = find(words(said))
    if (!hit) return all
    return hit.text + (/[.!?,]$/.test(hit.text.trimEnd()) ? '' : end)
  })
}

/** The longest matching name wins: "google chat" before "chat". A removed entry is null, because settings are merged. */
export function styleFor(app: string | undefined, styles: Record<string, DictationStyle>, standard: DictationStyle): DictationStyle {
  const name = app?.toLowerCase()
  if (!name) return standard
  const key = Object.keys(styles).filter((k) => styles[k] && k.trim() && name.includes(k.trim().toLowerCase())).sort((a, b) => b.length - a.length)[0]
  return key ? styles[key] : standard
}

/** Text put right behind other text needs a space, unless it starts with a mark that hugs the word before. */
export const joinAfter = (before: string, text: string): string =>
  before && /[^\s([{"'“‘/\-–—@#]$/u.test(before) && /^[^\s.,;:!?)\]}%…]/u.test(text) ? ` ${text}` : text

const terminals = /terminal|konsole|alacritty|kitty|wezterm|tilix|terminator|ghostty|xterm|rxvt|^st(-|$)|^foot$|guake|yakuake|ptyxis|^kgx$|gnome-console|conhost|^cmd$|powershell|^pwsh$|iterm|warp/i
export const isTerminal = (app?: string): boolean => !!app && terminals.test(app)
/** These have no key that pastes the clipboard, only the middle mouse button for the selection. */
export const isOldTerminal = (app?: string): boolean => !!app && /xterm|rxvt/i.test(app)
/** A line break could run a command, so there are none in a terminal. */
export const forTerminal = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, ' ').trim()
