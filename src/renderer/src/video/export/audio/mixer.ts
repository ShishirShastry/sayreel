import { mediaUrl } from '@shared/api'
import type { CursorTrack, VideoClip, VideoProject } from '@shared/types'
import { toOutput } from '@/video/engine'
import { CleanSound, studyMic, type MicProfile } from './clean'
import { Limiter } from './dsp'
import { openSound, type Sound } from './source'
import { Stretch } from './stretch'

const fade = 0.006

/** Recorded sound of one track, with cuts and speeds applied */
class Voice {
  private readonly parts: { from: number; to: number; stretch: Stretch }[] = []
  private at = 0

  constructor(private readonly sound: Sound, clips: VideoClip[], private readonly volume: number) {
    const { rate } = sound
    let time = 0
    for (const clip of joined(clips)) {
      const from = Math.round(time * rate)
      time += (clip.end - clip.start) / clip.speed
      const to = Math.round(time * rate)
      this.parts.push({ from, to, stretch: new Stretch(sound, Math.round(clip.start * rate), Math.round(clip.end * rate), clip.speed, to - from) })
    }
  }

  async addTo(out: Float32Array[]): Promise<void> {
    const count = out[0].length
    const edge = Math.round(fade * this.sound.rate)
    while (this.parts.length && this.parts[0].from < this.at + count) {
      const part = this.parts[0]
      const a = Math.max(this.at, part.from)
      const b = Math.min(this.at + count, part.to)
      if (b > a) {
        const data = await part.stretch.read(b - a)
        for (let c = 0; c < out.length; c++) {
          const from = data[c] ?? data[0]
          const to = out[c]
          for (let i = 0; i < b - a; i++) {
            const n = a + i
            // Fades of a few milliseconds at each cut, so that it does not click
            const soft = Math.min(1, (n - part.from + 0.5) / edge, (part.to - n - 0.5) / edge)
            to[a - this.at + i] += from[i] * this.volume * soft
          }
        }
      }
      if (part.to > this.at + count) break
      this.parts.shift()
    }
    this.at += count
  }

  close(): void {
    this.sound.close()
  }
}

/** Neighbouring clips that simply go on are one clip for the sound. */
export function joined(clips: VideoClip[]): VideoClip[] {
  const out: VideoClip[] = []
  for (const clip of clips) {
    const last = out[out.length - 1]
    if (last && last.speed === clip.speed && Math.abs(last.end - clip.start) < 1e-4) last.end = clip.end
    else if (clip.end > clip.start) out.push({ ...clip })
  }
  return out
}

/** Repeats a piece of music, lowers it while somebody speaks, and lets it end softly. */
class Music {
  private at = 0
  private readonly length: number
  private power = 0
  private duck = 1
  private hold = 0

  constructor(private readonly sound: Sound, duration: number, private readonly volume: number, private readonly total: number) {
    this.length = Math.max(1, Math.floor(duration * sound.rate))
  }

  async addTo(out: Float32Array[]): Promise<void> {
    const { rate } = this.sound
    const count = out[0].length
    const gain = this.follow(out)
    const seam = Math.min(rate * 0.05, this.length / 4)
    const intro = Math.min(rate * 0.5, this.total / 4)
    const outro = Math.min(rate * 2, this.total / 3)
    for (let done = 0; done < count; ) {
      const inLoop = this.at % this.length
      const n = Math.min(count - done, this.length - inLoop)
      const data = await this.sound.read(inLoop, n)
      for (let i = 0; i < n; i++) {
        const p = inLoop + i
        const soft = Math.min(1, (p + 1) / seam, (this.length - p) / seam, (this.at + i) / intro, Math.max(0, this.total - this.at - i) / outro)
        const g = gain[done + i] * soft * this.volume
        for (let c = 0; c < out.length; c++) out[c][done + i] += (data[c] ?? data[0])[i] * g
      }
      this.at += n
      done += n
    }
  }

  /** How loud the music may be, given the voices that are already in the mix */
  private follow(voices: Float32Array[]): Float32Array {
    const { rate } = this.sound
    const gain = new Float32Array(voices[0].length)
    const smooth = 1 - Math.exp(-1 / (0.03 * rate))
    const down = 1 - Math.exp(-1 / (0.1 * rate))
    const up = 1 - Math.exp(-1 / (0.6 * rate))
    for (let i = 0; i < gain.length; i++) {
      let peak = 0
      for (const v of voices) peak = Math.max(peak, v[i] * v[i])
      this.power += (peak - this.power) * smooth
      if (this.power > 1e-4) this.hold = rate * 0.4 // louder than -40 dB
      else if (this.hold > 0) this.hold--
      const wanted = this.hold > 0 ? 0.28 : 1
      this.duck += (wanted - this.duck) * (wanted < this.duck ? down : up)
      gain[i] = this.duck
    }
    return gain
  }

  close(): void {
    this.sound.close()
  }
}

/** A short soft tick, made here: a bit of noise and a quickly fading low tone */
export function clickSound(rate: number): Float32Array {
  const out = new Float32Array(Math.round(rate * 0.035))
  let seed = 7
  let low = 0
  for (let i = 0; i < out.length; i++) {
    const t = i / rate
    seed = (seed * 16807) % 2147483647
    const noise = (seed / 2147483647) * 2 - 1
    low += (noise - low) * 0.35
    const start = Math.min(1, t / 0.0005)
    out[i] = start * (0.5 * low * Math.exp(-t / 0.0022) + 0.28 * Math.sin(2 * Math.PI * 1750 * t) * Math.exp(-t / 0.005) + 0.2 * Math.sin(2 * Math.PI * 420 * t) * Math.exp(-t / 0.008))
  }
  return out
}

/** What was learned about microphone files, so that a second mix starts sooner */
export interface KnownMics {
  get(key: string): MicProfile | null | undefined
  set(key: string, profile: MicProfile | null): void
}

/** Makes the finished sound from start to end, in pieces, so that length does not matter for memory. */
export class Mixer {
  readonly channels = 2
  private at = 0
  private made = 0
  private readonly limiter: Limiter
  private started = false

  private constructor(readonly rate: number, readonly length: number, private readonly voices: Voice[], private readonly music: Music | null, private readonly clicks: number[]) {
    this.limiter = new Limiter(rate, 2)
  }

  /** null when the video has no sound at all */
  static async open(project: VideoProject, cursor: CursorTrack, rate: number, known?: KnownMics): Promise<Mixer | null> {
    const { audio, clips, style } = project
    const url = (file: string): string => mediaUrl('projects', project.id, file)
    const total = Math.round(clips.reduce((sum, c) => sum + (c.end - c.start) / c.speed, 0) * rate)
    const voices: Voice[] = []
    let music: Music | null = null
    try {
      if (project.mic && audio.micVolume > 0) {
        const mic = await openSound(url(project.mic.file), project.mic.offset, rate, 1)
        if (mic) {
          let sound = mic.sound
          voices.push(new Voice(sound, [], 0)) // closed with the others if the next step fails
          const key = `${project.id}/${project.mic.file}@${rate}`
          let profile = audio.cleanMic ? known?.get(key) : null
          if (profile === undefined) {
            profile = await studyMic(sound, Math.max(project.duration, ...clips.map((c) => c.end)))
            known?.set(key, profile)
          }
          if (profile) sound = new CleanSound(sound, profile)
          voices[0] = new Voice(sound, clips, audio.micVolume)
        }
      }
      if (project.system && audio.systemVolume > 0) {
        const system = await openSound(url(project.system.file), project.system.offset, rate)
        if (system) voices.push(new Voice(system.sound, clips, audio.systemVolume))
      }
      if (audio.music && audio.music.volume > 0) {
        const file = await openSound(url(audio.music.file), 0, rate)
        if (file && file.duration > 0.1) music = new Music(file.sound, file.duration, audio.music.volume, total)
        else file?.sound.close()
      }
    } catch (error) {
      for (const voice of voices) voice.close()
      throw error
    }
    const clicks: number[] = []
    if (style.cursor.clickSound)
      for (const click of cursor.clicks) {
        const t = click.type === 'down' ? toOutput(clips, click.t) : null
        if (t !== null) clicks.push(Math.round(t * rate))
      }
    clicks.sort((a, b) => a - b)
    // In sped-up parts many clicks fall together; a rattle helps nobody.
    const spaced = clicks.filter((c, i) => !i || c - clicks[i - 1] > rate * 0.04)
    if (!voices.length && !music && !spaced.length) return null
    return new Mixer(rate, total, voices, music, spaced)
  }

  /** The next samples, fewer at the end, null when finished */
  async next(count: number): Promise<Float32Array[] | null> {
    const size = Math.min(count, this.length - this.at)
    if (size <= 0) return null
    if (!this.started) {
      this.started = true
      await this.make(this.limiter.delay)
    }
    this.at += size
    return this.make(size)
  }

  private async make(size: number): Promise<Float32Array[]> {
    const out = [new Float32Array(size), new Float32Array(size)]
    for (const voice of this.voices) await voice.addTo(out)
    if (this.music) await this.music.addTo(out)
    const tick = this.clicks.length ? clickSound(this.rate) : null
    while (tick && this.clicks.length && this.clicks[0] < this.made + size) {
      const from = this.clicks[0] - this.made
      for (let i = Math.max(0, -from); i < tick.length && from + i < size; i++) for (const o of out) o[from + i] += tick[i] * 0.5
      if (from + tick.length > size) break // goes on in the next piece
      this.clicks.shift()
    }
    this.made += size
    this.limiter.run(out)
    return out
  }

  close(): void {
    for (const voice of this.voices) voice.close()
    this.music?.close()
  }
}
