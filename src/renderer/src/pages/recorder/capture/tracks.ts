import { EncodedAudioPacketSource, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output, StreamTarget, type StreamTargetChunk } from 'mediabunny'
import type { Timeline } from '../../../../../main/recorder/timeline'
import { alignSound, fit } from './align'
import { chooseCodec } from './codec'

export type Send = (data: Uint8Array) => Promise<void>

/** Frames and sound carry times of the system clock. This turns them into performance.now() times. */
export class MediaClock {
  private offset = -Infinity
  /** The quickest delivery seen is the closest to the truth */
  learn(timestamp: number): void {
    this.offset = Math.max(this.offset, timestamp / 1000 - performance.now())
  }
  /** Milliseconds of performance.now() */
  moment(timestamp: number): number {
    const at = timestamp / 1000 - this.offset
    const now = performance.now()
    // Some devices count from their own start. Then the moment of arrival is the best guess.
    return at > now + 5 || at < now - 1000 ? now : at
  }
}

/** A file that is written piece by piece and can be read up to its last whole piece */
function openFile(send: Send): Output {
  let position = 0
  const target = new StreamTarget(new WritableStream<StreamTargetChunk>({
    async write({ data, position: at }) {
      if (at !== position) throw new Error('Pieces of the recording came out of order.')
      position += data.length
      // A view would send the whole buffer behind it.
      await send(data.byteLength === data.buffer.byteLength ? data : data.slice())
    }
  }))
  return new Output({ format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 1 }), target })
}

interface Common {
  track: MediaStreamTrack
  clock: MediaClock
  timeline: Timeline
  send: Send
  onError: (error: unknown) => void
}

export class VideoRecorder {
  dropped = 0
  frames = 0
  width = 0
  height = 0
  /** Settles when the first picture has arrived and the encoder is ready */
  readonly ready: Promise<void>
  private reader: ReadableStreamDefaultReader<VideoFrame>
  private encoder?: VideoEncoder
  private output?: Output
  private last?: VideoFrame
  private lastT = -1
  private lastKey = -Infinity
  private adding: Promise<unknown> = Promise.resolve()
  private canvas?: OffscreenCanvas
  private closed = false

  constructor(private o: Common & { fps: number; bitrate?: number }) {
    this.reader = new MediaStreamTrackProcessor({ track: o.track as MediaStreamVideoTrack }).readable.getReader()
    this.ready = this.open()
  }

  private async open(): Promise<void> {
    const { value: frame } = await this.reader.read()
    if (!frame) throw new Error('No picture arrived.')
    this.o.clock.learn(frame.timestamp)
    this.last = frame
    const { codec, config } = await chooseCodec(frame.displayWidth, frame.displayHeight, this.o.fps, this.o.bitrate)
    this.width = config.width
    this.height = config.height
    this.output = openFile(this.o.send)
    const source = new EncodedVideoPacketSource(codec)
    this.output.addVideoTrack(source)
    await this.output.start()
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        const packet = EncodedPacket.fromEncodedChunk(chunk)
        this.adding = this.adding.then(() => source.add(packet, meta)).catch(this.o.onError)
      },
      error: this.o.onError
    })
    this.encoder.configure(config)
    void this.pump().catch(this.o.onError)
  }

  private async pump(): Promise<void> {
    for (;;) {
      const { value: frame, done } = await this.reader.read()
      if (done || this.closed) { frame?.close(); return }
      if (!this.o.timeline.started) this.o.clock.learn(frame.timestamp)
      this.last?.close()
      this.last = frame
      const t = this.o.timeline.at(this.o.clock.moment(frame.timestamp))
      if (t !== null) this.encode(t)
    }
  }

  /** Writes the newest picture at this time. Also used where a still screen sends nothing. */
  encode(t: number, always = false): void {
    if (!this.last || !this.encoder || this.encoder.state !== 'configured' || this.closed) return
    const step = 1 / this.o.fps
    // Screens faster than the chosen rate
    if (!always && t - this.lastT < step * 0.6) return
    if (t <= this.lastT) return
    if (!always && this.encoder.encodeQueueSize > 8) { this.dropped++; return }
    const keyFrame = t - this.lastKey >= 1
    if (keyFrame) this.lastKey = t
    this.lastT = t
    this.frames++
    const frame = this.shape(this.last, { timestamp: Math.round(t * 1e6), duration: Math.round(step * 1e6) })
    this.encoder.encode(frame, { keyFrame })
    frame.close()
  }

  private shape(frame: VideoFrame, times: { timestamp: number; duration: number }): VideoFrame {
    const { displayWidth: w, displayHeight: h } = frame
    if (w === this.width && h === this.height) return new VideoFrame(frame, times)
    const [vw, vh] = [frame.visibleRect!.width, frame.visibleRect!.height]
    // One row or column too many: cut it off, because scaling by a pixel would blur everything.
    if (w === vw && h === vh && w - this.width <= 1 && h - this.height <= 1 && w >= this.width && h >= this.height) {
      const { x, y } = frame.visibleRect!
      return new VideoFrame(frame, { ...times, visibleRect: { x, y, width: this.width, height: this.height } })
    }
    const canvas = this.canvas ??= new OffscreenCanvas(this.width, this.height)
    const g = canvas.getContext('2d', { alpha: false })!
    g.fillRect(0, 0, this.width, this.height)
    g.drawImage(frame, ...fit(w, h, this.width, this.height))
    return new VideoFrame(canvas, times)
  }

  /** Called a few times a second: a still screen sends no frames, but the file has to keep growing. */
  beat(now: number): void {
    const t = this.o.timeline.at(now)
    if (t !== null && t - this.lastT > 0.9) this.encode(t, true)
  }

  async picture(maxWidth: number, crop: { x: number; y: number; width: number; height: number }): Promise<Uint8Array | null> {
    const f = this.last
    if (!f) return null
    const [sw, sh] = [f.displayWidth * crop.width, f.displayHeight * crop.height]
    const width = Math.max(1, Math.round(Math.min(maxWidth, sw)))
    const canvas = new OffscreenCanvas(width, Math.max(1, Math.round((width * sh) / sw)))
    canvas.getContext('2d')!.drawImage(f, f.displayWidth * crop.x, f.displayHeight * crop.y, sw, sh, 0, 0, canvas.width, canvas.height)
    return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
  }

  async finish(total: number): Promise<void> {
    // The last picture lasts until the end, so that every track has the same length.
    this.encode(Math.max(this.lastT + 0.001, total - 1 / this.o.fps), true)
    this.closed = true
    await this.encoder?.flush()
    await this.adding
    await this.output?.finalize()
    this.close()
  }

  close(): void {
    this.closed = true
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close()
    this.last?.close()
    this.last = undefined
    this.o.track.stop()
    void this.reader.cancel().catch(() => {})
  }
}

export class AudioRecorder {
  private reader: ReadableStreamDefaultReader<AudioData>
  private encoder?: AudioEncoder
  private output?: Output
  private adding: Promise<unknown> = Promise.resolve()
  private rate = 48000
  private channels = 2
  private written = 0
  private fresh = true
  private closed = false
  private opening?: Promise<void>
  /** The first sound is there. Devices take a moment, and what is said until then would be lost. A silent computer may never send any. */
  readonly ready: Promise<void>
  private heard!: () => void

  constructor(private o: Common & { bitrate: number }) {
    this.reader = new MediaStreamTrackProcessor({ track: o.track as MediaStreamAudioTrack }).readable.getReader()
    this.ready = new Promise((resolve) => {
      this.heard = resolve
      setTimeout(resolve, 2000)
    })
    void this.pump().catch(o.onError)
  }

  private async open(first: AudioData): Promise<void> {
    this.rate = first.sampleRate
    this.channels = Math.min(2, first.numberOfChannels)
    this.output = openFile(this.o.send)
    const source = new EncodedAudioPacketSource('opus')
    this.output.addAudioTrack(source)
    await this.output.start()
    this.encoder = new AudioEncoder({
      output: (chunk, meta) => {
        const packet = EncodedPacket.fromEncodedChunk(chunk)
        this.adding = this.adding.then(() => source.add(packet, meta)).catch(this.o.onError)
      },
      error: this.o.onError
    })
    this.encoder.configure({ codec: 'opus', sampleRate: this.rate, numberOfChannels: this.channels, bitrate: this.o.bitrate })
  }

  private async pump(): Promise<void> {
    for (;;) {
      const { value: data, done } = await this.reader.read()
      if (done || this.closed) { data?.close(); return }
      this.heard()
      const t = this.o.timeline.at(this.o.clock.moment(data.timestamp))
      if (t === null) {
        this.fresh = true
        data.close()
        continue
      }
      await (this.opening ??= this.open(data))
      if (!this.closed) this.write(data, t)
      data.close()
    }
  }

  private write(data: AudioData, t: number): void {
    const length = data.numberOfFrames
    const { silence, skip } = alignSound(this.written, Math.round(t * this.rate), length, this.rate, this.fresh)
    this.quiet(silence)
    // Sound that came in before the news of a pause has to be given back in full, over as many pieces as it takes.
    if (skip >= length) return
    this.fresh = false
    const planes = new Float32Array(length * this.channels)
    for (let c = 0; c < this.channels; c++) data.copyTo(planes.subarray(c * length, (c + 1) * length), { planeIndex: Math.min(c, data.numberOfChannels - 1), format: 'f32-planar' })
    if (!skip) return this.push(planes, length)
    const rest = new Float32Array((length - skip) * this.channels)
    for (let c = 0; c < this.channels; c++) rest.set(planes.subarray(c * length + skip, (c + 1) * length), c * (length - skip))
    this.push(rest, length - skip)
  }

  private quiet(samples: number): void {
    for (let left = samples; left > 0;) {
      const n = Math.min(left, this.rate)
      this.push(new Float32Array(n * this.channels), n)
      left -= n
    }
  }

  private push(planes: Float32Array<ArrayBuffer>, frames: number): void {
    if (this.encoder?.state !== 'configured') return
    const piece = new AudioData({
      format: 'f32-planar', sampleRate: this.rate, numberOfChannels: this.channels, numberOfFrames: frames,
      timestamp: Math.round((this.written / this.rate) * 1e6), data: planes
    })
    this.encoder.encode(piece)
    piece.close()
    this.written += frames
  }

  beat(now: number): void {
    const t = this.o.timeline.at(now)
    // Two seconds behind means the computer is silent.
    if (t !== null && this.encoder && t - this.written / this.rate > 2) this.quiet(Math.round((t - 1) * this.rate) - this.written)
  }

  async finish(total: number): Promise<void> {
    this.closed = true
    await this.opening
    // A computer that made no sound at all leaves no file.
    if (this.encoder) {
      this.quiet(Math.round(total * this.rate) - this.written)
      await this.encoder.flush()
      await this.adding
      await this.output?.finalize()
    }
    this.close()
  }

  close(): void {
    this.closed = true
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close()
    this.o.track.stop()
    void this.reader.cancel().catch(() => {})
  }
}
