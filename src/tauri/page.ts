import { Channel, invoke } from '@tauri-apps/api/core'
import { pack, unpack } from './pack'

/** Gives a page the same `window.sayreel` as src/preload does in Electron, and what the system's web view lacks. Runs before the page. */
const listeners = new Map<string, Set<(payload: unknown) => void>>()
const name = /^[a-z]+:[A-Za-z]+$/

const ask = async (channel: string, ...args: unknown[]): Promise<unknown> => {
  if (!name.test(channel)) throw new Error(`Bad channel: ${channel}`)
  try {
    return unpack(new Uint8Array(await invoke<ArrayBuffer>('page_call', pack([location.href, channel, args]))))
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
}
const on = (event: string, listener: (payload: unknown) => void): (() => void) => {
  if (!name.test(event)) throw new Error(`Bad event: ${event}`)
  if (!listeners.has(event)) listeners.set(event, new Set())
  listeners.get(event)!.add(listener)
  return () => void listeners.get(event)?.delete(listener)
}

if (location.protocol !== 'data:' && window.top === window) {
  Object.defineProperty(window, 'sayreel', { value: Object.freeze({ invoke: ask, on }) })
  const channel = new Channel<ArrayBuffer>((data) => {
    const [event, payload] = unpack(new Uint8Array(data)) as [string, unknown]
    for (const fn of [...(listeners.get(event) ?? [])]) {
      try { fn(payload) } catch (error) { setTimeout(() => { throw error }) }
    }
  })
  // The page's own listeners come first, so that nothing is missed.
  const listen = (): void => void invoke('page_listen', { channel })
  if (document.readyState === 'complete') listen()
  else addEventListener('load', listen)

  // Electron moves a window by its bare parts; web views of the system don't know that CSS.
  addEventListener('mousedown', (e) => {
    const at = e.target instanceof Element ? e.target : null
    if (e.button !== 0 || !at || at.closest('button, a, input, select, textarea, [role="button"], [contenteditable], .ed-head > *')) return
    const mac = document.documentElement.dataset.platform === 'mac'
    if (at.closest('.recbar, .ed-head') || (mac && at.closest('.drag, .brand'))) void invoke('page_drag')
  })
  // Reloading or going back would lose what is open.
  addEventListener('contextmenu', (e) => {
    if (!(e.target instanceof Element && e.target.closest('input, textarea, [contenteditable]')) && !getSelection()?.toString()) e.preventDefault()
  })
  computerSound()
  trackReader()
  webp()
}

/**
 * getDisplayMedia gives the computer's sound in Electron. Web views of the system don't offer that, so a program of our own
 * listens (native/, --sound) and its samples become a stream here. The picture is only there because the callers expect one.
 */
function computerSound(): void {
  if (!('MediaDevices' in window)) return
  // On the prototype, because the object itself may be made anew.
  const getDisplayMedia = async (options?: DisplayMediaStreamOptions): Promise<MediaStream> => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 })
    canvas.getContext('2d')
    const stream = canvas.captureStream(1)
    if (!options?.audio) return stream
    const { id, rate } = await ask('shell:soundStart') as { id: number; rate: number }
    const context = new AudioContext({ sampleRate: rate, latencyHint: 'playback' })
    await addWorklet(context, player)
    const node = new AudioWorkletNode(context, 'computer-sound', { numberOfInputs: 0, outputChannelCount: [2] })
    const out = context.createMediaStreamDestination()
    node.connect(out)
    const [track] = out.stream.getAudioTracks()
    const off = [
      on('shell:sound', (m) => {
        const { id: from, samples } = m as { id: number; samples: Float32Array }
        if (from === id) node.port.postMessage(samples, [samples.buffer])
      }),
      on('shell:soundEnded', (m) => {
        if ((m as { id: number }).id !== id) return
        stop()
        track.dispatchEvent(new Event('ended'))
      })
    ]
    let over = false
    const stop = (): void => {
      if (over) return
      over = true
      off.forEach((f) => f())
      halt()
      void ask('shell:soundStop', id)
      void context.close()
    }
    const halt = track.stop.bind(track)
    track.stop = stop
    await context.resume()
    stream.addTrack(track)
    return stream
  }
  Object.defineProperty(MediaDevices.prototype, 'getDisplayMedia', { value: getDisplayMedia, configurable: true })
}

/** Plays samples as they come, and keeps about a tenth of a second in hand. Too much is let go bit by bit, so that sound and picture stay together. */
const player = `registerProcessor('computer-sound', class extends AudioWorkletProcessor {
  list = []; at = 0; have = 0; going = false
  constructor() { super(); this.port.onmessage = (e) => { this.list.push(e.data); this.have += e.data.length / 2 } }
  process(_, [out]) {
    const n = out[0].length
    if (!this.going) { if (this.have < sampleRate * 0.06) return true; this.going = true }
    if (this.have > sampleRate * 0.4) { let drop = this.have - Math.round(sampleRate * 0.1); this.have -= drop; while (drop > 0) { const left = this.list[0].length / 2 - this.at; if (left <= drop) { this.list.shift(); this.at = 0; drop -= left } else { this.at += drop; drop = 0 } } }
    for (let i = 0; i < n; i++) {
      const now = this.list[0]
      if (!now) { this.going = false; this.have = 0; break }
      out[0][i] = now[this.at * 2]; out[1][i] = now[this.at * 2 + 1]
      this.have--
      if (++this.at * 2 >= now.length) { this.list.shift(); this.at = 0 }
    }
    return true
  }
})`

/** WebKit writes a PNG when it is asked for WebP. */
function webp(): void {
  const { convertToBlob } = OffscreenCanvas.prototype
  OffscreenCanvas.prototype.convertToBlob = async function (options) {
    const blob = await convertToBlob.call(this, options)
    if (options?.type !== 'image/webp' || blob.type === options.type) return blob
    const png = new Uint8Array(await blob.arrayBuffer())
    return new Blob([await ask('shell:webp', png, options.quality ?? 0.8) as Uint8Array<ArrayBuffer>], { type: options.type })
  }
}

/** WebKit has no MediaStreamTrackProcessor. The recorder reads pictures of the camera and sound through it. */
function trackReader(): void {
  if ('MediaStreamTrackProcessor' in window) return
  const micro = (ms: number): number => Math.round(ms * 1000)
  const pictures = (track: MediaStreamTrack): ReadableStream => {
    const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, srcObject: new MediaStream([track]) })
    let over = false
    return new ReadableStream<VideoFrame>({
      start(out) {
        const next = (now: number): void => {
          if (over) return
          // Whoever reads too slowly gets the newest picture later, as in Chromium.
          if ((out.desiredSize ?? 0) > 0) out.enqueue(new VideoFrame(video, { timestamp: micro(now) }))
          video.requestVideoFrameCallback(next)
        }
        video.requestVideoFrameCallback(next)
        track.addEventListener('ended', () => { if (!over) { over = true; out.close() } })
        return video.play()
      },
      cancel() {
        over = true
        ;(video as HTMLVideoElement).srcObject = null
      }
    }, { highWaterMark: 3 })
  }
  const sound = (track: MediaStreamTrack): ReadableStream => {
    let context: AudioContext | undefined
    let over = false
    return new ReadableStream<AudioData>({
      async start(out) {
        const own = context = new AudioContext({ latencyHint: 'interactive' })
        await addWorklet(own, tap)
        const node = new AudioWorkletNode(own, 'tap', { numberOfOutputs: 1 })
        // Messages arrive late now and then, never early: the earliest gives the true start.
        let zero = Infinity
        node.port.onmessage = ({ data: { at, planes } }: { data: { at: number; planes: Float32Array[] } }) => {
          if (over) return
          const [frames, rate] = [planes[0].length, own.sampleRate]
          zero = Math.min(zero, performance.now() - ((at + frames) / rate) * 1000)
          const all = new Float32Array(frames * planes.length)
          planes.forEach((p, i) => all.set(p, i * frames))
          out.enqueue(new AudioData({ format: 'f32-planar', sampleRate: rate, numberOfChannels: planes.length, numberOfFrames: frames, timestamp: micro(zero + (at / rate) * 1000), data: all }))
        }
        own.createMediaStreamSource(new MediaStream([track])).connect(node)
        node.connect(own.destination) // It gives silence, but only what leads somewhere is run.
        await own.resume()
        track.addEventListener('ended', () => { if (!over) { over = true; out.close(); void own.close() } })
      },
      cancel() { over = true; void context?.close() }
    }, { highWaterMark: 100 })
  }
  Object.defineProperty(window, 'MediaStreamTrackProcessor', {
    value: class { readonly readable: ReadableStream; constructor({ track }: { track: MediaStreamTrack }) { this.readable = track.kind === 'video' ? pictures(track) : sound(track) } }
  })
}

const tap = `registerProcessor('tap', class extends AudioWorkletProcessor {
  have = 0; at = 0; planes = []
  process([input]) {
    if (!input.length) return true
    if (this.planes.length !== input.length) { this.planes = input.map(() => new Float32Array(1024)); this.have = 0 }
    if (!this.have) this.at = currentFrame
    input.forEach((c, i) => this.planes[i].set(c, this.have))
    this.have += input[0].length
    if (this.have >= 1024) {
      this.port.postMessage({ at: this.at, planes: this.planes }, this.planes.map((p) => p.buffer))
      this.planes = input.map(() => new Float32Array(1024)); this.have = 0
    }
    return true
  }
})`

async function addWorklet(context: AudioContext, code: string): Promise<void> {
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
  await context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url))
}
