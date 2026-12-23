import { mediaUrl } from '@shared/api'
import type { CursorTrack, MediaTrackFile, VideoClip, VideoProject } from '@shared/types'
import { createCompositor, outputSize, toSource, type Compositor, type FrameInput } from '@/video/engine'
import { mixAudio } from '@/video/export'
import { clamp, totalOf } from './edit'
import { withShownWords } from './transcript-edit'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** One recorded picture track. A second element waits at the next clip, so that cuts play without a stop. */
class Deck {
  private elements: [HTMLVideoElement, HTMLVideoElement]
  private clip = ''
  private ready = ''
  constructor(url: string, private offset: number, onPicture: () => void, onError: () => void) {
    const make = (): HTMLVideoElement => {
      const v = document.createElement('video')
      Object.assign(v, { crossOrigin: 'anonymous', muted: true, preload: 'auto', playsInline: true, disablePictureInPicture: true, src: url })
      // A slow disk may give the picture long after it was asked for.
      for (const name of ['loadeddata', 'seeked']) v.addEventListener(name, () => { if (v === this.elements[0]) onPicture() })
      return v
    }
    this.elements = [make(), make()]
    this.elements[0].addEventListener('error', onError)
  }
  private fileTime(t: number): number {
    const v = this.elements[0]
    const end = Number.isFinite(v.duration) ? v.duration : Infinity
    return clamp(t - this.offset + 0.0005, 0, Math.max(0, end - 0.02))
  }
  /** The picture to draw, or undefined when there is none to trust yet */
  picture(): HTMLVideoElement | undefined {
    const v = this.elements[0]
    return v.readyState >= 2 && !v.seeking ? v : undefined
  }
  /** The track has nothing at this moment (the camera started late) */
  empty(t: number): boolean {
    return t < this.offset - 0.1
  }
  /** Stops and shows exactly this moment */
  async show(t: number): Promise<void> {
    const v = this.elements[0]
    this.clip = ''
    this.pause()
    if (v.error) return
    if (v.readyState < 1) await Promise.race([new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true })), wait(5000)])
    const to = this.fileTime(t)
    if (Math.abs(v.currentTime - to) < 0.002 && this.picture()) return
    await new Promise<void>((resolve) => {
      let shown = false
      const done = (): void => { if (!shown) { shown = true; clearTimeout(limit); resolve() } }
      const limit = setTimeout(done, 3000)
      v.requestVideoFrameCallback(done)
      // The same picture again gives no frame callback.
      v.addEventListener('seeked', () => setTimeout(done, 50), { once: true })
      v.currentTime = to
    })
  }
  follow(t: number, clip: VideoClip, next: VideoClip | undefined, rate: number): void {
    if (this.clip !== clip.id) {
      if (this.ready === clip.id) {
        this.elements.reverse()
        this.elements[1].pause()
      }
      this.clip = clip.id
      this.ready = ''
    }
    const [v, waiting] = this.elements
    const to = this.fileTime(t)
    const speed = clamp(clip.speed * rate, 0.0625, 16)
    if (!v.seeking && v.readyState >= 1) {
      const late = to - v.currentTime
      if (Math.abs(late) > 0.25 * Math.max(1, speed)) v.currentTime = to + (v.paused ? 0 : 0.05 * speed)
      const wanted = Math.abs(late) > 0.025 * speed ? clamp(speed + late * 2, speed * 0.7, Math.min(16, speed * 1.4)) : speed
      if (Math.abs(v.playbackRate - wanted) > 0.01) v.playbackRate = wanted
      if (v.paused && !v.ended) void v.play().catch(() => {})
    }
    // Without a gap the same element simply plays on.
    if (next && Math.abs(next.start - clip.end) >= 0.02 && this.ready !== next.id && !waiting.seeking) {
      this.ready = next.id
      waiting.pause()
      waiting.currentTime = this.fileTime(next.start)
    }
  }
  /** The clips changed: what waits may be the wrong place */
  forget(): void {
    this.ready = ''
  }
  pause(): void {
    for (const v of this.elements) if (!v.paused) v.pause()
  }
  close(): void {
    for (const v of this.elements) {
      v.pause()
      v.removeAttribute('src')
      v.load()
    }
  }
}

/**
 * Plays the finished video from the recording, without React. Everything that shows the
 * playhead listens through onTime.
 */
export class Player {
  readonly canvas = document.createElement('canvas')
  time = 0
  /** 0 = stopped, negative = backwards */
  rate = 0
  /** "source" shows the bare recording, for picking places on it */
  view: 'finished' | 'source' = 'finished'
  /** Sound is being prepared after a change */
  onSound?: (busy: boolean, error?: string) => void
  onState?: () => void
  onError?: (message: string) => void
  onSize?: () => void
  private screen: Deck
  private camera?: Deck
  private image?: { file: string; element: HTMLImageElement }
  private compositor?: Compositor
  private stale = true
  private box = { width: 960, height: 540 }
  private size = { width: 0, height: 0 }
  private listeners = new Set<(time: number) => void>()
  private frame = 0
  private settling = false
  private again = false
  private closed = false
  private from = { clock: 0, time: 0 }
  private audio = new AudioContext({ latencyHint: 'interactive' })
  private mix?: AudioBuffer
  private mixKey = ''
  private mixTimer?: ReturnType<typeof setTimeout>
  private playing?: { node: AudioBufferSourceNode; context: number; time: number; rate: number; last: number }

  constructor(private project: VideoProject, private cursor: CursorTrack) {
    const open = (track: MediaTrackFile): Deck =>
      new Deck(mediaUrl('projects', project.id, track.file), track.offset, () => this.request(), () => this.onError?.('The recording can’t be opened. Its file may be damaged or missing.'))
    this.screen = open(project.screen)
    if (project.camera) this.camera = open(project.camera)
    void this.audio.suspend()
    this.setProject(project)
    this.settle()
  }

  get duration(): number {
    return totalOf(this.project.clips)
  }

  setProject(project: VideoProject): void {
    const clipsChanged = project.clips !== this.project.clips
    this.project = project
    this.stale = true
    const bg = project.style.background
    if (bg.type === 'image' && this.image?.file !== bg.file) {
      const element = new Image()
      element.crossOrigin = 'anonymous'
      element.onload = () => { this.stale = true; this.request() }
      element.src = mediaUrl('projects', project.id, bg.file)
      this.image = { file: bg.file, element }
    }
    this.prepareSound()
    if (clipsChanged) {
      this.screen.forget()
      this.camera?.forget()
      if (this.rate) this.play(this.rate, Math.min(this.time, this.duration))
      else this.seek(Math.min(this.time, this.duration))
    } else this.request()
  }

  onTime(fn: (time: number) => void): () => void {
    this.listeners.add(fn)
    fn(this.time)
    return () => this.listeners.delete(fn)
  }

  resize(width: number, height: number): void {
    this.box = { width, height }
    this.stale = true
    this.request()
  }

  setView(view: Player['view']): void {
    if (view === this.view) return
    this.view = view
    if (view === 'source') this.pause()
    this.stale = true
    this.request()
  }

  /** Width / height of what is shown */
  aspect(): number {
    if (this.view === 'source') return this.project.screen.width / this.project.screen.height
    const s = outputSize(this.project, 1080)
    return s.width / s.height
  }

  seek(time: number): void {
    this.time = clamp(time, 0, this.duration)
    this.tell()
    if (this.rate) this.play(this.rate, this.time)
    else this.settle()
  }

  toggle(): void {
    if (this.rate) this.pause()
    else this.play(1)
  }

  play(rate = 1, time = this.time): void {
    if (this.closed) return
    if (this.view === 'source') this.setView('finished')
    this.time = rate > 0 && time >= this.duration - 0.02 ? 0 : time
    this.rate = rate
    this.from = { clock: performance.now(), time: this.time }
    this.startSound()
    this.onState?.()
    this.request()
  }

  pause(): void {
    if (!this.rate) return
    this.rate = 0
    this.stopSound()
    this.screen.pause()
    this.camera?.pause()
    this.onState?.()
    this.settle()
  }

  /** The finished frame at the playhead, in another size */
  async still(height: number): Promise<OffscreenCanvas> {
    this.pause()
    while (this.settling) await wait(20)
    const size = outputSize(this.project, height)
    const canvas = new OffscreenCanvas(size.width, size.height)
    const at = toSource(this.project.clips, this.time)
    const input = at && this.pictures(at.t)
    if (at && input) createCompositor(withShownWords(this.project), this.cursor, size).draw(canvas.getContext('2d')!, at.t, input)
    return canvas
  }

  close(): void {
    this.closed = true
    cancelAnimationFrame(this.frame)
    clearTimeout(this.mixTimer)
    this.stopSound()
    this.screen.close()
    this.camera?.close()
    this.listeners.clear()
    void this.audio.close()
  }

  private tell(): void {
    for (const fn of this.listeners) fn(this.time)
  }

  private request(): void {
    if (!this.frame && !this.closed) this.frame = requestAnimationFrame(this.tick)
  }

  private tick = (now: number): void => {
    this.frame = 0
    if (this.closed) return
    if (this.rate) {
      this.followSound(now)
      const time = this.from.time + (Math.max(0, now - this.from.clock) / 1000) * this.rate
      const end = this.rate > 0 ? time >= this.duration : time <= 0
      this.time = clamp(time, 0, this.duration)
      this.tell()
      if (end) return this.pause()
      this.request()
      if (this.rate < 0) {
        // Browsers can't play backwards: show one frame after the other.
        if (!this.settling) this.settle()
        return
      }
      const at = toSource(this.project.clips, this.time)
      if (!at) return
      const next = this.project.clips[this.project.clips.indexOf(at.clip) + 1]
      this.screen.follow(at.t, at.clip, next, this.rate)
      this.camera?.follow(at.t, at.clip, next, this.rate)
    }
    this.draw()
  }

  /** Shows the frame at the playhead. While dragging, only the newest place counts. */
  private settle(): void {
    if (this.settling) {
      this.again = true
      return
    }
    this.settling = true
    void (async () => {
      do {
        this.again = false
        const at = toSource(this.project.clips, this.time)
        if (at) await Promise.all([this.screen.show(at.t), this.camera?.show(at.t)])
        if (this.closed) return
        if (this.rate <= 0) this.draw()
      } while (this.again && this.rate <= 0)
      this.settling = false
    })()
  }

  private pictures(t: number): FrameInput | null {
    const screen = this.screen.picture()
    if (!screen) return null
    const input: FrameInput = { screen }
    if (this.camera && !this.camera.empty(t)) {
      const camera = this.camera.picture()
      // Keep the last finished frame instead of flashing one without the camera.
      if (!camera) return null
      input.camera = camera
    }
    const image = this.image?.element
    if (this.project.style.background.type === 'image' && image?.complete && image.naturalWidth) input.image = image
    return input
  }

  private draw(): void {
    const at = toSource(this.project.clips, this.time)
    const input = at && this.pictures(at.t)
    if (!at || !input) return
    if (this.stale) {
      this.stale = false
      const { width, height } = this.project.screen
      const size = this.view === 'source'
        ? { width, height }
        : outputSize(this.project, Math.round(clamp(this.box.height, 240, Math.max(240, Math.min(1080, 1920 / this.aspect())))))
      // Changing the size clears a canvas, so only when needed.
      if (size.width !== this.size.width || size.height !== this.size.height) {
        this.size = size
        this.canvas.width = size.width
        this.canvas.height = size.height
        this.onSize?.()
      }
      this.compositor = createCompositor(withShownWords(this.project), this.cursor, size)
    }
    const ctx = this.canvas.getContext('2d', { alpha: this.project.style.background.type === 'none' })
    if (!ctx) return
    if (this.view === 'source') ctx.drawImage(input.screen!, 0, 0, this.size.width, this.size.height)
    else this.compositor!.draw(ctx, at.t, input)
  }

  // ---------- sound ----------
  private prepareSound(): void {
    const p = this.project
    if (!p.mic && !p.system && !p.audio.music && !p.style.cursor.clickSound) {
      this.mix = undefined
      this.mixKey = ''
      this.stopSound()
      return
    }
    const key = JSON.stringify([p.clips, p.audio, p.style.cursor.clickSound])
    if (key === this.mixKey) return
    this.mixKey = key
    // The old sound no longer fits the picture.
    this.mix = undefined
    this.stopSound()
    clearTimeout(this.mixTimer)
    this.onSound?.(true)
    this.mixTimer = setTimeout(() => {
      // Long videos get plainer sound here to save memory; the exported file doesn't.
      const rate = this.duration > 1200 ? 24000 : 48000
      mixAudio(this.project, this.cursor, rate).then((mix) => {
        if (this.closed || this.mixKey !== key) return
        this.mix = mix
        this.onSound?.(false)
        if (this.rate > 0) this.startSound()
      }).catch((error: unknown) => {
        if (this.closed || this.mixKey !== key) return
        console.error('Sound for the preview failed:', error)
        this.onSound?.(false, 'The sound could not be prepared. The preview plays without it.')
      })
    }, 250)
  }

  private startSound(): void {
    this.stopSound()
    if (this.rate <= 0 || !this.mix || this.time >= this.mix.duration) return
    const node = this.audio.createBufferSource()
    node.buffer = this.mix
    node.playbackRate.value = this.rate
    node.connect(this.audio.destination)
    void this.audio.resume()
    node.start(0, this.time)
    this.playing = { node, context: this.audio.currentTime, time: this.time, rate: this.rate, last: -1 }
  }

  /** The sound card has the last word on time: ears notice a jump, eyes don't. */
  private followSound(now: number): void {
    const p = this.playing
    if (!p || this.audio.state !== 'running') return
    const context = this.audio.currentTime
    const moves = p.last >= 0 && context > p.last
    if (p.last < 0 && context <= p.context) return
    p.last = context
    if (!moves) return
    const heard = p.time + (context - p.context - (this.audio.outputLatency || 0)) * p.rate
    const clock = this.from.time + ((now - this.from.clock) / 1000) * this.rate
    if (Math.abs(heard - clock) > 0.04 * Math.abs(this.rate)) this.from = { clock: now, time: clamp(heard, 0, this.duration) }
  }

  private stopSound(): void {
    if (!this.playing) return
    this.playing.node.stop()
    this.playing.node.disconnect()
    this.playing = undefined
  }
}
