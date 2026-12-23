/**
 * Recorded time: seconds since the start with the pauses taken out. The capture window and the cursor recorder
 * both follow the same begin, pause and resume moments, so every track agrees. Moments are in milliseconds of any one clock.
 */
export class Timeline {
  private parts: { from: number; to: number; base: number }[] = []

  get started(): boolean { return this.parts.length > 0 }
  get running(): boolean { return this.parts.at(-1)?.to === Infinity }

  resume(at: number): void {
    if (this.running) return
    this.parts.push({ from: Math.max(at, this.parts.at(-1)?.to ?? at), to: Infinity, base: this.elapsed(at) })
  }

  pause(at: number): void {
    const last = this.parts.at(-1)
    if (last && last.to === Infinity) last.to = Math.max(at, last.from)
  }

  /** Seconds recorded up to this moment */
  elapsed(at: number): number {
    const last = this.parts.at(-1)
    return last ? last.base + Math.max(0, Math.min(at, last.to) - last.from) / 1000 : 0
  }

  /** Recorded time of a moment, or null when nothing was being recorded then */
  at(moment: number): number | null {
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i]
      if (moment >= p.from) return moment < p.to ? p.base + (moment - p.from) / 1000 : null
    }
    return null
  }
}
