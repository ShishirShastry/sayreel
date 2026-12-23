/** Sound as 16 kHz mono Float32 pieces, from a live stream or from a file. */
export const RATE = 16000

const workletCode = `
registerProcessor('pcm-pieces', class extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.piece = new Float32Array(options.processorOptions.size)
    this.used = 0
    this.port.onmessage = () => { this.send(); this.port.postMessage('flushed') }
  }
  send() {
    if (!this.used) return
    const out = this.piece.slice(0, this.used)
    this.used = 0
    this.port.postMessage(out, [out.buffer])
  }
  process(inputs) {
    const channels = inputs[0]
    const n = channels.length ? channels[0].length : 128
    for (let i = 0; i < n; i++) {
      let v = 0
      for (const c of channels) v += c[i]
      this.piece[this.used++] = channels.length ? v / channels.length : 0
      if (this.used === this.piece.length) this.send()
    }
    return true
  }
})`

export interface PcmTap {
  /** Sends what is left and lets go of the audio machinery. Does not stop the stream's tracks. */
  close(): Promise<void>
}

/** Pieces keep coming, as silence, while the source is quiet or its track has ended. */
export async function tapPcm(stream: MediaStream, onPiece: (pcm: Float32Array) => void, pieceSeconds = 0.1): Promise<PcmTap> {
  // Chromium resamples the source to the context's rate. WebKit gives only silence then, so there it is done here.
  const chromium = navigator.userAgent.includes('Chrome/')
  // No loudspeaker is needed.
  const context = new AudioContext({ sampleRate: chromium ? RATE : undefined, sinkId: { type: 'none' } } as AudioContextOptions)
  const resampler = new Resampler(context.sampleRate)
  try {
    const url = URL.createObjectURL(new Blob([workletCode], { type: 'text/javascript' }))
    await context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url))
    const source = context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()))
    const node = new AudioWorkletNode(context, 'pcm-pieces', {
      numberOfOutputs: 1, processorOptions: { size: Math.round(context.sampleRate * pieceSeconds) }
    })
    let flushed = (): void => {}
    node.port.onmessage = ({ data }) => (data === 'flushed' ? flushed() : onPiece(resampler.push(data as Float32Array)))
    source.connect(node).connect(context.destination)
    if (context.state !== 'running') await context.resume()
    return {
      close: async () => {
        await new Promise<void>((resolve) => {
          flushed = resolve
          setTimeout(resolve, 500)
          node.port.postMessage('flush')
        })
        source.disconnect()
        node.disconnect()
        await context.close().catch(() => {})
      }
    }
  } catch (error) {
    await context.close().catch(() => {})
    throw error
  }
}

/** Changes the sample rate of a mono signal that arrives in pieces. */
export class Resampler {
  private kept: Float32Array
  /** Place of the next output sample, in input samples counted from the start of `kept` */
  private at: number
  private readonly step: number
  private readonly half: number
  private readonly table: Float32Array
  private static readonly fine = 64

  constructor(from: number, to: number = RATE) {
    this.step = from / to
    const cutoff = Math.min(1, to / from) * 0.94
    this.half = Math.ceil(12 / cutoff)
    // One side of a windowed sinc, `fine` entries per input sample
    this.table = new Float32Array(this.half * Resampler.fine + 2)
    for (let i = 0; i < this.table.length; i++) {
      const x = i / Resampler.fine
      const edge = x / this.half
      if (edge >= 1) continue
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x * cutoff) / (Math.PI * x * cutoff)
      this.table[i] = cutoff * sinc * (0.5 + 0.5 * Math.cos(Math.PI * edge))
    }
    this.kept = new Float32Array(this.half)
    this.at = this.half
  }

  push(input: Float32Array): Float32Array {
    if (this.step === 1) return input
    const all = new Float32Array(this.kept.length + input.length)
    all.set(this.kept)
    all.set(input, this.kept.length)
    const { half, table, step } = this
    const out = new Float32Array(Math.max(0, Math.ceil((all.length - half - this.at) / step)))
    let n = 0
    for (; n < out.length && this.at + half < all.length; n++, this.at += step) {
      const first = Math.ceil(this.at - half)
      const last = Math.floor(this.at + half)
      let sum = 0
      for (let i = Math.max(0, first); i <= last; i++) sum += all[i] * table[Math.round(Math.abs(this.at - i) * Resampler.fine)]
      out[n] = sum
    }
    const drop = Math.max(0, Math.min(all.length, Math.floor(this.at) - half))
    this.kept = all.slice(drop)
    this.at -= drop
    return out.subarray(0, n)
  }

  finish(): Float32Array {
    return this.step === 1 ? new Float32Array(0) : this.push(new Float32Array(this.half))
  }
}

/** Decodes a sound or video file of any length. The pieces are sent one after another; each waits for the one before. */
export async function decodeToPcm(url: string, onPiece: (pcm: Float32Array) => Promise<void>): Promise<void> {
  let sent = false
  try {
    await decodeStreaming(url, async (pcm) => { sent = true; await onPiece(pcm) })
  } catch (error) {
    if (sent) throw error
    // Kinds that the streaming reader does not know. Needs the whole file in memory.
    const bytes = await (await fetch(url)).arrayBuffer()
    const buffer = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes)
    const size = RATE * 30
    for (let start = 0; start < buffer.length; start += size) {
      const pcm = new Float32Array(Math.min(size, buffer.length - start))
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const data = buffer.getChannelData(c)
        for (let i = 0; i < pcm.length; i++) pcm[i] += data[start + i] / buffer.numberOfChannels
      }
      await onPiece(pcm)
    }
  }
}

async function decodeStreaming(url: string, onPiece: (pcm: Float32Array) => Promise<void>): Promise<void> {
  const { ALL_FORMATS, AudioSampleSink, Input, UrlSource } = await import('mediabunny')
  const input = new Input({ source: new UrlSource(url), formats: ALL_FORMATS })
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track) throw new Error('No sound in this file')
    if (!(await track.canDecode())) throw new Error('Unknown sound format')
    let resampler: Resampler | undefined
    let rate = 0
    let pending: Float32Array[] = []
    let count = 0
    let position = 0
    const flush = async (): Promise<void> => {
      if (!count) return
      const all = new Float32Array(count)
      let at = 0
      for (const p of pending) { all.set(p, at); at += p.length }
      pending = []
      count = 0
      await onPiece(all)
    }
    const add = (p: Float32Array): void => { pending.push(p); count += p.length; position += p.length }
    for await (const sample of new AudioSampleSink(track).samples()) {
      const { numberOfFrames, numberOfChannels, sampleRate, timestamp } = sample
      if (!resampler || rate !== sampleRate) {
        if (resampler) add(resampler.finish())
        resampler = new Resampler(sampleRate)
        rate = sampleRate
      }
      // Sound that starts late, or has holes, keeps its place in time.
      const gap = Math.round(timestamp * RATE) - position
      if (gap > RATE * 0.2) for (let left = gap; left > 0; left -= RATE * 30) add(new Float32Array(Math.min(left, RATE * 30)))
      const mono = new Float32Array(numberOfFrames)
      const plane = new Float32Array(numberOfFrames)
      for (let c = 0; c < numberOfChannels; c++) {
        sample.copyTo(plane, { planeIndex: c, format: 'f32-planar' })
        for (let i = 0; i < numberOfFrames; i++) mono[i] += plane[i] / numberOfChannels
      }
      sample.close()
      add(resampler.push(mono))
      if (count >= RATE * 30) await flush()
    }
    if (resampler) add(resampler.finish())
    await flush()
  } finally {
    input.dispose()
  }
}
