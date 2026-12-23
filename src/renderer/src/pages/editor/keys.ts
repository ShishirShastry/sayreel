import { useEffect } from 'react'
import * as A from './actions'
import { cancelStep, endStep, get, redo, set, undo } from './store'

export const FRAME = 1 / 30
const mac = navigator.platform.startsWith('Mac')
const mod = mac ? '⌘' : 'Ctrl'
/** Shown in the help */
export const shortcuts: [string, string][] = [
  ['Space', 'Play or stop'],
  ['J  K  L', 'Back, stop, forward. Again for faster'],
  ['← →', 'One frame. With Shift one second'],
  ['↑ ↓', 'Previous or next cut'],
  ['Home  End', 'Start or end'],
  ['S', 'Split at the playhead'],
  ['Z  M', 'Add a zoom or a mask'],
  ['Delete', 'Remove what is selected'],
  [`${mod} C  ${mod} V`, 'Copy and paste a zoom'],
  [`${mod} Z  ${mac ? '⇧ ⌘ Z' : 'Ctrl Y'}`, 'Undo, redo'],
  ['F', 'Full screen'],
  ['+  −  0', 'Timeline closer, wider, all of it'],
  ['Alt', 'Hold while dragging to not snap'],
  ['Esc', 'Cancel a drag or deselect']
]

const typing = (e: KeyboardEvent): boolean => {
  const t = e.target as HTMLElement
  return t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && !['checkbox', 'range', 'color', 'radio'].includes((t as HTMLInputElement).type))
}

export function useKeys(view: { fullscreen(): void; zoom(step: -1 | 0 | 1): void }): void {
  useEffect(() => {
    const down = (e: KeyboardEvent): void => {
      const { player } = get()
      if (e.defaultPrevented || !player || typing(e) || document.querySelector('dialog[open]')) return
      const target = e.target as HTMLElement
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
      const run = (fn: () => void): void => { e.preventDefault(); fn() }
      if (mac ? e.metaKey : e.ctrlKey) {
        if (key === 'z') run(e.shiftKey ? redo : undo)
        else if (key === 'y') run(redo)
        else if (key === 'c' && !getSelection()?.toString()) A.copyZoom()
        else if (key === 'v') run(A.pasteZoom)
        return
      }
      if (e.altKey || e.metaKey || e.ctrlKey) return
      // A slider keeps its arrow keys, an open menu keeps all of its keys.
      if (target.closest('[popover]') && key !== 'f') return
      const onSlider = target.matches('input[type=range]')
      const step = e.shiftKey ? 1 : FRAME
      const move = (to: number): void => { player.pause(); player.seek(to) }
      switch (key) {
        // Space presses a button that was reached with the keyboard, not one that was just clicked.
        case ' ': if (onSlider || !target.closest('button, input')?.matches(':focus-visible')) run(() => player.toggle()); break
        case 'k': run(() => player.pause()); break
        case 'l': if (!e.repeat) run(() => player.play(player.rate > 0 ? Math.min(4, player.rate * 2) : 1)); break
        case 'j': if (!e.repeat) run(() => player.play(player.rate < 0 ? Math.max(-4, player.rate * 2) : -1)); break
        case 'ArrowLeft': if (!onSlider) run(() => move(player.time - step)); break
        case 'ArrowRight': if (!onSlider) run(() => move(player.time + step)); break
        case 'ArrowUp': if (!onSlider) run(() => A.jump(-1)); break
        case 'ArrowDown': if (!onSlider) run(() => A.jump(1)); break
        case 'Home': if (!onSlider) run(() => player.seek(0)); break
        case 'End': if (!onSlider) run(() => { player.pause(); player.seek(player.duration) }); break
        case 's': run(A.splitHere); break
        case 'z': run(() => A.addRange('zoom')); break
        case 'm': run(() => A.addRange('mask')); break
        case 'f': run(view.fullscreen); break
        case '+': case '=': run(() => view.zoom(1)); break
        case '-': run(() => view.zoom(-1)); break
        case '0': run(() => view.zoom(0)); break
        case 'Delete': case 'Backspace': run(A.deleteSelected); break
        case 'Escape':
          if (get().history?.key) cancelStep()
          else set({ selection: null, tool: null, proposal: null })
      }
    }
    const up = (): void => endStep()
    window.addEventListener('keydown', down)
    window.addEventListener('pointerup', up)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('keyup', up)
    }
  }, [view])
}
