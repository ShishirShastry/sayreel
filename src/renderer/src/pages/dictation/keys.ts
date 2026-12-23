type Press = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>

const named: Record<string, string> = {
  Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End',
  PageUp: 'PageUp', PageDown: 'PageDown', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", Backquote: '`', BracketLeft: '[', BracketRight: ']'
}
export const isModifier = (code: string): boolean => /^(Control|Alt|Shift|Meta|OS)(Left|Right)$/.test(code)

/** Electron's name for a pressed combination, or what is wrong with it. Nothing while only modifiers are down. */
export function toAccelerator(e: Press, mac: boolean): { accelerator: string } | { problem: string } | null {
  if (isModifier(e.code)) return null
  const fn = /^F\d{1,2}$/.test(e.code)
  // The letter that the person's keyboard layout gives, unless a modifier turned it into something else (Option on macOS).
  const key = fn ? e.code : named[e.code] ?? (/^[a-z0-9]$/i.test(e.key) ? e.key.toUpperCase() : /^(?:Key|Digit)([A-Z0-9])$/.exec(e.code)?.[1])
  if (!key) return { problem: 'This key cannot be used. Try another one.' }
  if (!fn && !e.ctrlKey && !e.altKey && !e.metaKey) return { problem: `Hold ${mac ? 'Command, Option or Control' : 'Ctrl or Alt'} together with the key.` }
  const parts = [
    mac ? e.metaKey && 'CommandOrControl' : e.ctrlKey && 'CommandOrControl',
    mac ? e.ctrlKey && 'Control' : e.metaKey && 'Super',
    e.altKey && 'Alt', e.shiftKey && 'Shift', key
  ]
  return { accelerator: parts.filter(Boolean).join('+') }
}

/** The key listener's name for a key to hold. Only keys that type nothing. */
export function toHoldKey(code: string): string | null {
  if (/^F\d{1,2}$/.test(code)) return code
  const m = /^(Control|Alt|Shift|Meta|OS)(Left|Right)$/.exec(code)
  if (!m) return null
  return ({ Control: 'Ctrl', OS: 'Meta' }[m[1]] ?? m[1]) + (m[2] === 'Right' ? 'Right' : '')
}

export function showKeys(accelerator: string, mac: boolean): string[] {
  const names: Record<string, string> = mac
    ? { CommandOrControl: '⌘', Command: '⌘', Control: '⌃', Alt: '⌥', Shift: '⇧' }
    : { CommandOrControl: 'Ctrl', Control: 'Ctrl', Super: 'Super' }
  return accelerator.split('+').map((p) => names[p] ?? p)
}

export function showHoldKey(key: string, mac: boolean): string {
  const m = /^(Ctrl|Alt|Shift|Meta)(Right)?$/.exec(key)
  if (!m) return key
  const name = mac ? { Ctrl: 'Control', Alt: 'Option', Meta: 'Command' }[m[1]] : { Meta: 'Windows' }[m[1]]
  return `${m[2] ? 'Right' : 'Left'} ${name ?? m[1]}`
}
