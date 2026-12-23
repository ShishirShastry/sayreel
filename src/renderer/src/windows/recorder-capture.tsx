import { useEffect } from 'react'
import type { RecordOptions } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { AudioRecorder, MediaClock, VideoRecorder, type Send } from '@/pages/recorder/capture/tracks'
import { Timeline } from '../../../main/recorder/timeline'

type Name = 'screen' | 'camera' | 'mic' | 'system'

const reason = (error: unknown, what: string, setting: string): string => {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError') return `${what} may not be used. Allow it under ${setting} and try again.`
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return `${what} was not found. Choose another one and try again.`
  if (name === 'NotReadableError') return `${what} is used by another app. Close that app and try again.`
  console.error(what, error)
  return `${what} could not be opened. It may have been closed or unplugged. Choose it again and try once more.`
}

/** Opens everything, waits for 'resume', and writes each track to its own file. */
class Capture {
  private clock = new MediaClock()
  private timeline = new Timeline()
  private streams: MediaStream[] = []
  private video = new Map<Name, VideoRecorder>()
  private audio = new Map<Name, AudioRecorder>()
  private timer?: ReturnType<typeof setInterval>
  private ending = false
  private options!: RecordOptions
  private error?: string
  private picture?: Promise<Uint8Array | null>

  private common(name: Name, track: MediaStreamTrack) {
    const send: Send = (data) => invoke('recorder:chunk', name, data)
    return {
      track, clock: this.clock, timeline: this.timeline, send,
      onError: (e: unknown) => {
        console.error(name, e)
        if (this.ending) { this.error ??= this.text(e); return }
        this.error = this.text(e)
        void this.end(performance.now())
      }
    }
  }
  private text = (e: unknown): string =>
    (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')

  async open(options: RecordOptions, cursor: 'never' | 'always', withScreen: boolean): Promise<void> {
    this.options = options
    let screen: MediaStream | undefined
    let silent = false
    // The computer's sound only comes together with a picture. Without the screen, that is a small one of this window.
    if (withScreen || options.systemAudio) try {
      const picture = (withScreen ? { frameRate: { ideal: options.fps, max: options.fps }, cursor } : { frameRate: 1 }) as MediaTrackConstraints
      const sound = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000, channelCount: 2 }
      screen = await navigator.mediaDevices.getDisplayMedia({ video: picture, audio: options.systemAudio && sound })
      this.streams.push(screen)
    } catch (e) {
      silent = true
      const text = reason(e, 'The screen or window', 'screen recording in your system settings')
      if (withScreen) throw new Error(options.systemAudio ? `${text} If that doesn’t help, turn off computer sound.` : text)
    }
    const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000 }
    const [mic, camera] = await Promise.all([
      options.micId && this.device({ audio: { deviceId: options.micId === 'default' ? undefined : { exact: options.micId }, ...raw } }, 'The microphone', 'microphone in your system settings'),
      options.cameraId && this.device({ video: { deviceId: { exact: options.cameraId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } } }, 'The camera', 'camera in your system settings')
    ])

    const track = withScreen ? screen!.getVideoTracks()[0] : undefined
    if (track) {
      track.contentHint = 'detail'
      track.addEventListener('ended', () => void this.end(performance.now()))
      this.video.set('screen', new VideoRecorder({ ...this.common('screen', track), fps: options.fps }))
    }
    if (camera) this.video.set('camera', new VideoRecorder({ ...this.common('camera', camera.getVideoTracks()[0]), fps: 30, bitrate: 10e6 }))
    if (mic) this.audio.set('mic', new AudioRecorder({ ...this.common('mic', mic.getAudioTracks()[0]), bitrate: 128_000 }))
    const system = silent ? undefined : screen?.getAudioTracks()[0]
    if (system) this.audio.set('system', new AudioRecorder({ ...this.common('system', system), bitrate: 192_000 }))
    await Promise.all([...[...this.video.values()].map((v) => v.ready), this.audio.get('mic')?.ready])

    // Only trust what the system says it really does.
    const settings = (track?.getSettings() ?? {}) as MediaTrackSettings & { cursor?: string }
    await invoke('recorder:captureReady', 'streams', {
      cursorHidden: cursor === 'never' && settings.cursor === 'never',
      warning: options.systemAudio && !system ? 'The computer’s sound can’t be recorded here.' : undefined
    })
  }

  private async device(constraints: MediaStreamConstraints, what: string, setting: string): Promise<MediaStream> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints)
      this.streams.push(stream)
      return stream
    } catch (e) {
      throw new Error(reason(e, what, setting))
    }
  }

  resume(at: number): void {
    const first = !this.timeline.started
    this.timeline.resume(at)
    // A still screen may not send a frame for a long time, so start with the picture that is there.
    const t = this.timeline.elapsed(at)
    for (const v of this.video.values()) v.encode(t, true)
    if (!first) return
    const wall = Date.now() - (performance.now() - at)
    for (const [name, v] of this.video) void invoke('recorder:trackInfo', name, { startedAt: wall, width: v.width, height: v.height, mime: 'video/mp4' })
    for (const name of this.audio.keys()) void invoke('recorder:trackInfo', name, { startedAt: wall, mime: 'audio/mp4' })
    this.timer = setInterval(() => {
      const now = performance.now()
      for (const r of [...this.video.values(), ...this.audio.values()]) r.beat(now)
      if (this.video.has('screen') && !this.picture && this.timeline.elapsed(now) > 1) this.picture = this.takePicture()
    }, 300)
  }

  private takePicture = (): Promise<Uint8Array | null> =>
    this.video.get('screen')!.picture(960, this.options.region ?? { x: 0, y: 0, width: 1, height: 1 }).catch(() => null)

  pause(at: number): void { this.timeline.pause(at) }

  async end(at: number): Promise<void> {
    if (this.ending) return
    this.ending = true
    clearInterval(this.timer)
    this.timeline.pause(at)
    const total = this.timeline.elapsed(at)
    this.picture ??= this.timeline.started && this.video.has('screen') ? this.takePicture() : Promise.resolve(null)
    const png = await this.picture
    if (this.timeline.started) {
      const results = await Promise.allSettled([...this.video.values(), ...this.audio.values()].map((r) => r.finish(total)))
      for (const r of results) if (r.status === 'rejected') this.error ??= this.text(r.reason)
      const screen = this.video.get('screen')
      if (screen?.dropped) console.warn(`${screen.dropped} of ${screen.frames + screen.dropped} frames were left out: the computer was too busy.`)
      const { projectId } = await invoke('recorder:state')
      if (png && projectId) await invoke('projects:thumbnail', projectId, png).catch(console.error)
    }
    this.close()
    await invoke('recorder:captureDone', this.error)
  }

  close(): void {
    for (const r of [...this.video.values(), ...this.audio.values()]) r.close()
    for (const s of this.streams) s.getTracks().forEach((t) => t.stop())
  }
}

export default function Window() {
  useEffect(() => {
    const capture = new Capture()
    const off = on('recorder:capture', ({ action, options, at, cursor, screen }) => {
      // Both processes read the same wall clock; the difference is applied to a clock that never jumps.
      const moment = performance.now() - (at === undefined ? 0 : Date.now() - at)
      if (action === 'start' && options) {
        capture.open(options, cursor ?? 'always', screen !== false).catch((error: unknown) => {
          capture.close()
          void invoke('recorder:captureDone', error instanceof Error ? error.message : String(error))
        })
      } else if (action === 'resume') capture.resume(moment)
      else if (action === 'pause') capture.pause(moment)
      else if (action === 'stop') void capture.end(moment)
    })
    void invoke('recorder:captureReady', 'window')
    return off
  }, [])
  return null
}
