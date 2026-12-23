import type { InputEvent } from '../lib/input'

/**
 * Hold to talk. Two quick taps keep listening without holding; the next tap stops.
 * Using the key together with another one (Ctrl and C) is not dictation and cancels.
 */
export class HoldKey {
  private mode: 'off' | 'held' | 'tapped' | 'locked' = 'off'
  private downAt = 0
  private isDown = false
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly act: { start: () => void; stop: () => void; cancel: () => void; listening: () => boolean },
    private readonly tap = 300,
    private readonly now: () => number = Date.now
  ) {}

  reset(): void {
    clearTimeout(this.timer)
    this.mode = 'off'
    this.isDown = false
  }

  handle(event: InputEvent, key: string): void {
    if (event.type !== 'keydown' && event.type !== 'keyup') return
    if (this.mode !== 'off' && !this.act.listening()) this.mode = 'off'
    if (event.key !== key) {
      if (event.type === 'keydown' && this.mode === 'held' && this.now() - this.downAt < 1000) {
        this.mode = 'off'
        this.act.cancel()
      }
      return
    }
    if (event.type === 'keydown') {
      // Systems repeat the event while a key is held.
      if (this.isDown) return
      this.isDown = true
      if (this.mode === 'locked') {
        this.mode = 'off'
        this.act.stop()
      } else if (this.mode === 'tapped') {
        clearTimeout(this.timer)
        this.mode = 'locked'
      } else if (!this.act.listening()) {
        this.mode = 'held'
        this.downAt = this.now()
        this.act.start()
      } else this.act.stop()
      return
    }
    this.isDown = false
    if (this.mode !== 'held') return
    if (this.now() - this.downAt >= this.tap) {
      this.mode = 'off'
      this.act.stop()
    } else {
      this.mode = 'tapped'
      this.timer = setTimeout(() => {
        this.mode = 'off'
        this.act.cancel()
      }, this.tap)
    }
  }
}
