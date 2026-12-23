import { useEffect } from 'react'
import { invoke, on } from '@/lib/api'
import { decodeToPcm, tapPcm, type PcmTap } from '@/lib/pcm'

/** Hidden window: holds the microphone and the computer's sound, and decodes imported files. */
type Source = 'mic' | 'system'

interface Open {
  stream: MediaStream
  tap: PcmTap
  /** What the stream is tied to, to notice when another device takes over */
  device: string
}

const textOf = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error))

/** Chromium lists the current default device as "default"; its groupId names the real one. */
async function deviceOf(source: Source, micId: string | null): Promise<string> {
  const devices = await navigator.mediaDevices.enumerateDevices()
  const kind = source === 'mic' ? 'audioinput' : 'audiooutput'
  const list = devices.filter((d) => d.kind === kind)
  const chosen = (source === 'mic' && micId && list.find((d) => d.deviceId === micId)) || list.find((d) => d.deviceId === 'default') || list[0]
  return chosen ? `${chosen.deviceId}|${chosen.groupId}|${chosen.label}` : ''
}

async function openMic(micId: string | null): Promise<MediaStream> {
  // Echo cancellation keeps the others' voices, coming from the loudspeakers, out of the microphone.
  const audio: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  if (micId) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: micId } } })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotAllowedError') throw error
      // Unplugged: use the default one
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio })
}

async function openSystem(): Promise<MediaStream> {
  let failure: unknown
  try {
    await invoke('meetings:captureReady', 'system')
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: 16, height: 16, frameRate: 1 },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    })
    // The picture is only there because a request without one is refused.
    for (const track of stream.getVideoTracks()) { track.stop(); stream.removeTrack(track) }
    if (stream.getAudioTracks()[0]?.readyState === 'live') return stream
    failure = new Error(stream.getAudioTracks().length ? 'The sound ended at once' : 'No sound was given')
    for (const track of stream.getTracks()) track.stop()
  } catch (error) {
    failure = error
  }
  const monitor = (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'audioinput' && /monitor/i.test(d.label))
  if (!monitor) throw failure
  return navigator.mediaDevices.getUserMedia({
    audio: { deviceId: { exact: monitor.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
  })
}

class Recorder {
  private micId: string | null = null
  private running = false
  private paused = false
  private begun = 0
  private pausedFor = 0
  private pausedAt = 0
  private open: Partial<Record<Source, Open>> = {}
  private busy: Record<Source, Promise<void>> = { mic: Promise.resolve(), system: Promise.resolve() }
  private failures: Record<Source, number> = { mic: 0, system: 0 }
  private sending = new Set<Promise<unknown>>()
  private changeTimer = 0
  private sources: Source[] = ['mic', 'system']

  private now(): number {
    const until = this.paused ? this.pausedAt : performance.now()
    return Math.max(0, (until - this.begun - this.pausedFor) / 1000)
  }

  async start(micId: string | null, system: boolean): Promise<void> {
    if (this.running) {
      // The computer's sound is asked for later when the system's own tool can't record it.
      if (!system || this.sources.includes('system')) return
      this.sources = ['mic', 'system']
      return this.reopen('system')
    }
    this.micId = micId
    this.running = true
    this.paused = false
    this.pausedFor = 0
    this.begun = performance.now()
    this.failures = { mic: 0, system: 0 }
    this.sources = system ? ['mic', 'system'] : ['mic']
    navigator.mediaDevices.addEventListener('devicechange', this.devicesChanged)
    await Promise.all(this.sources.map((s) => this.reopen(s)))
  }

  /** Closes and opens one source. Calls for the same source wait for each other. */
  private reopen(source: Source): Promise<void> {
    return (this.busy[source] = this.busy[source].then(async () => {
      await this.shut(source)
      if (!this.running) return
      try {
        const stream = source === 'mic' ? await openMic(this.micId) : await openSystem()
        const tap = await tapPcm(stream, (pcm) => {
          if (this.paused || !this.running) return
          const sent = invoke('meetings:audio', source, pcm, Math.max(0, this.now() - pcm.length / 16000)).catch(() => {})
          this.sending.add(sent)
          void sent.finally(() => this.sending.delete(sent))
        })
        const track = stream.getAudioTracks()[0]
        track.enabled = !this.paused
        const openedAt = performance.now()
        // Without permission, macOS ends the computer's sound straight away and says nothing.
        const ended = (): void => {
          if (!this.running || this.open[source]?.stream !== stream) return
          // A device went away. Try again, but give up when it keeps ending at once.
          this.failures[source] = performance.now() - openedAt < 10_000 ? this.failures[source] + 1 : 1
          if (this.failures[source] > 3) {
            void this.shut(source)
            void invoke('meetings:captureError', source, 'The sound ended')
          } else setTimeout(() => void this.reopen(source), 500)
        }
        this.open[source] = { stream, tap, device: await deviceOf(source, this.micId) }
        if (track.readyState === 'ended') ended()
        else track.addEventListener('ended', ended)
      } catch (error) {
        await invoke('meetings:captureError', source, textOf(error)).catch(() => {})
      }
    }))
  }

  private async shut(source: Source): Promise<void> {
    const old = this.open[source]
    delete this.open[source]
    if (!old) return
    await old.tap.close()
    for (const track of old.stream.getTracks()) track.stop()
  }

  private devicesChanged = (): void => {
    clearTimeout(this.changeTimer)
    // Systems report one plugged-in headset as several changes.
    this.changeTimer = window.setTimeout(async () => {
      for (const source of this.sources) {
        await this.busy[source]
        if (!this.running) return
        const device = await deviceOf(source, this.micId)
        if (this.open[source]?.device === device) continue
        this.failures[source] = 0
        await this.reopen(source)
      }
    }, 700)
  }

  pause(paused: boolean): void {
    if (!this.running || this.paused === paused) return
    if (paused) this.pausedAt = performance.now()
    else this.pausedFor += performance.now() - this.pausedAt
    this.paused = paused
    for (const s of this.sources) for (const track of this.open[s]?.stream.getAudioTracks() ?? []) track.enabled = !paused
  }

  async stop(): Promise<void> {
    clearTimeout(this.changeTimer)
    navigator.mediaDevices.removeEventListener('devicechange', this.devicesChanged)
    await Promise.all(this.sources.map(async (s) => {
      await this.busy[s]
      await this.shut(s)
    }))
    this.running = false
    await Promise.allSettled([...this.sending])
    await invoke('meetings:captureDone')
  }
}

async function decode({ id, url }: { id: string; url: string }): Promise<void> {
  try {
    await decodeToPcm(url, (pcm) => invoke('meetings:importAudio', id, pcm, false))
    await invoke('meetings:importAudio', id, new Float32Array(0), true)
  } catch (error) {
    console.error('Import failed:', error)
    await invoke('meetings:importAudio', id, new Float32Array(0), true).catch(() => {})
  }
}

export default function Window() {
  useEffect(() => {
    const recorder = new Recorder()
    let decoding = Promise.resolve()
    const off = [
      on('meetings:capture', ({ action, micId, system }) => {
        if (action === 'start') void recorder.start(micId, system !== false)
        else if (action === 'stop') void recorder.stop()
        else recorder.pause(action === 'pause')
      }),
      on('meetings:decode', (job) => { decoding = decoding.then(() => decode(job)) })
    ]
    void invoke('meetings:captureReady', 'window')
    return () => off.forEach((f) => f())
  }, [])
  return null
}
