import { AudioSample, AudioSampleSource, canEncodeAudio, MovOutputFormat, Mp4OutputFormat, Output, StreamTarget, VideoSample, VideoSampleSink, VideoSampleSource, WavOutputFormat, WebMOutputFormat, type AudioCodec, type Input, type OutputFormat } from 'mediabunny'
import { mediaUrl } from '@shared/api'
import type { CursorTrack, MediaTrackFile, VideoProject } from '@shared/types'
import { createCompositor, outputDuration, toSource } from '@/video/engine'
import { Mixer, type KnownMics } from './audio/mixer'
import { openMedia, openSound } from './audio/source'
import { VideoColours } from './colours'
import { chooseVideo, videoBitrate } from './encoders'
import { GifEncoder } from './gif'
import { soundOnly, type ExportOptions } from './index'
import { exportShape } from './size'

export interface Job {
  project: VideoProject
  cursor: CursorTrack
  options: ExportOptions
}
export interface JobHooks {
  write(data: Uint8Array, position: number): Promise<void>
  progress(fraction: number): void
  /** Something the person should know, in plain words */
  note(text: string): void
  signal: AbortSignal
  known?: KnownMics
}

const soundRate = 48_000

export function runExport(job: Job, hooks: JobHooks): Promise<void> {
  if (!job.project.clips.some((c) => c.end > c.start)) throw new Error('There is nothing to export: every part of the video was cut.')
  return job.options.format === 'gif' ? exportGif(job, hooks) : exportMedia(job, hooks)
}

/** The kind of file and of sound. The index goes to the start where there is room to keep for it, so that players can begin early. */
async function container(format: ExportOptions['format'], bitrate: number, samples: number, note: JobHooks['note']): Promise<{ file: OutputFormat; sound: AudioCodec }> {
  if (format === 'wav') return { file: new WavOutputFormat({ large: samples * 4 > 4e9 }), sound: 'pcm-s16' }
  if (format === 'webm') return { file: new WebMOutputFormat(), sound: 'opus' }
  const aac = await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: soundRate, bitrate })
  if (format === 'mov') return aac ? { file: new MovOutputFormat({ fastStart: 'reserve' }), sound: 'aac' } : { file: new MovOutputFormat({ fastStart: false }), sound: 'pcm-s16' }
  if (format === 'm4a' && !aac) throw new Error('This computer can’t make M4A files. Choose WAV and try again.')
  if (!aac && samples) note('This computer has no AAC encoder, so the sound uses Opus. Older players may play the video without sound.')
  return { file: new Mp4OutputFormat({ fastStart: 'reserve' }), sound: aac ? 'aac' : 'opus' }
}

/** Every kind of file with video, with sound, or both */
async function exportMedia({ project, cursor, options }: Job, hooks: JobHooks): Promise<void> {
  const { signal } = hooks
  const { fps, quality, format } = options
  const { width, height } = exportShape(project, options)
  const size = { width, height }
  const duration = outputDuration(project.clips)
  const frames = Math.max(1, Math.round(duration * fps))
  const video = soundOnly(format) ? null : await chooseVideo({ ...size, fps }, videoBitrate({ ...size, fps }, quality), format)
  if (video && Math.min(width, height) < options.height) hooks.note(`The video is ${size.width} × ${size.height}, the largest size that players can show.`)
  if (format === 'mp4' && video && video.codec !== 'avc')
    hooks.note(`This computer has no H.264 encoder, so the video uses ${video.codec === 'vp9' ? 'VP9' : 'AV1'}. It plays in browsers and VLC, but some players and apps cannot open it.`)
  signal.throwIfAborted()

  const mixer = await Mixer.open(project, cursor, soundRate, hooks.known)
  let output: Output | undefined
  try {
    signal.throwIfAborted()
    if (!video && !mixer) throw new Error('This video has no sound to save.')
    const bitrate = { small: 128_000, good: 160_000, best: 192_000 }[quality]
    const kind = await container(format, bitrate, mixer?.length ?? 0, hooks.note)
    output = new Output({
      format: kind.file,
      target: new StreamTarget(
        new WritableStream({ write: ({ data, position }) => hooks.write(data, position) }),
        { chunked: true, chunkSize: 4 << 20 }
      )
    })
    const pictures = video && new VideoSampleSource({
      codec: video.codec,
      fullCodecString: video.string,
      hardwareAcceleration: video.acceleration,
      bitrate: video.bitrate,
      keyFrameInterval: 2,
      latencyMode: 'quality'
    })
    if (pictures) output.addVideoTrack(pictures, { frameRate: fps, maximumPacketCount: frames + 8 })
    let sound: AudioSampleSource | undefined
    if (mixer) {
      sound = new AudioSampleSource(kind.sound === 'pcm-s16' ? { codec: kind.sound } : { codec: kind.sound, bitrate })
      output.addAudioTrack(sound, { maximumPacketCount: Math.ceil(mixer.length / 480) + 64 })
    }
    await output.start()

    let soundAt = 0
    let soundDone = !mixer
    const feedSound = async (until: number): Promise<void> => {
      while (!soundDone && soundAt < until * soundRate) {
        const data = await mixer!.next(soundRate / 4)
        if (!data) {
          soundDone = true
          sound!.close()
          break
        }
        const planar = new Float32Array(data[0].length * 2)
        planar.set(data[0])
        planar.set(data[1], data[0].length)
        const sample = new AudioSample({ data: planar, format: 'f32-planar', numberOfChannels: 2, sampleRate: soundRate, timestamp: soundAt / soundRate })
        soundAt += data[0].length
        await sound!.add(sample)
        sample.close()
        if (!video) hooks.progress(Math.min(1, soundAt / mixer!.length) * 0.99)
      }
    }

    if (video && pictures) {
      const canvas = new OffscreenCanvas(size.width, size.height)
      const ctx = canvas.getContext('2d', { alpha: false })!
      const convert = video.acceleration === 'prefer-software' ? new VideoColours(size.width, size.height) : null
      await eachFrame(project, cursor, size, fps, frames, ctx, signal, async (i) => {
        await feedSound(i / fps + 0.5)
        const picture = convert ? await convert.sample(canvas, i / fps, 1 / fps) : new VideoSample(canvas, { timestamp: i / fps, duration: 1 / fps })
        try {
          await pictures.add(picture)
        } finally {
          picture.close()
        }
        hooks.progress(((i + 1) / frames) * 0.99)
      })
      pictures.close()
    }
    await feedSound(Infinity)
    signal.throwIfAborted()
    await output.finalize()
    hooks.progress(1)
  } catch (error) {
    if (output && output.state !== 'finalized') await output.cancel().catch(() => {})
    throw error
  } finally {
    mixer?.close()
  }
}

async function exportGif({ project, cursor, options }: Job, hooks: JobHooks): Promise<void> {
  const { width, height, fps } = exportShape(project, options)
  const size = { width, height }
  const duration = outputDuration(project.clips)
  const frames = Math.max(1, Math.round(duration * fps))
  const gif = new GifEncoder(size.width, size.height, { small: 8, good: 4, best: 2 }[options.quality])
  const canvas = new OffscreenCanvas(size.width, size.height)
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!
  let position = 0
  let waiting: Uint8Array[] = []
  let held = 0
  const write = async (parts: Uint8Array[], now: boolean): Promise<void> => {
    waiting.push(...parts)
    held += parts.reduce((sum, p) => sum + p.length, 0)
    if (!held || (!now && held < 1 << 20)) return
    const data = new Uint8Array(held)
    let at = 0
    for (const part of waiting) {
      data.set(part, at)
      at += part.length
    }
    waiting = []
    held = 0
    await hooks.write(data, position)
    position += at
  }
  await eachFrame(project, cursor, size, fps, frames, ctx, hooks.signal, async (i) => {
    await write(gif.add(ctx.getImageData(0, 0, size.width, size.height).data, i / fps), false)
    hooks.progress(((i + 1) / frames) * 0.99)
  })
  await write(gif.finish(frames / fps), true)
  hooks.progress(1)
}

/** Draws every frame of the finished video in order and calls `use` after each one. */
async function eachFrame(
  project: VideoProject,
  cursor: CursorTrack,
  size: { width: number; height: number },
  fps: number,
  count: number,
  ctx: OffscreenCanvasRenderingContext2D,
  signal: AbortSignal,
  use: (index: number) => Promise<void>
): Promise<void> {
  const { clips, style } = project
  const last = clips[clips.length - 1]
  const moments = (index: number): { clip: { end: number }; t: number } => toSource(clips, index / fps) ?? { clip: last, t: last.end }
  const open: PictureTrack[] = []
  let image: ImageBitmap | undefined
  try {
    const url = (file: string): string => mediaUrl('projects', project.id, file)
    const times = (index: number): number => {
      const { clip, t } = moments(index)
      // Files often round their times to milliseconds. Looking a little ahead avoids showing a frame twice.
      return Math.max(0, Math.min(t + Math.min(0.004, 0.25 / fps), clip.end - 0.0005))
    }
    const screen = await PictureTrack.open(url(project.screen.file), project.screen, count, times)
    open.push(screen)
    let camera: PictureTrack | undefined
    if (project.camera && style.camera.visible) open.push((camera = await PictureTrack.open(url(project.camera.file), project.camera, count, times)))
    if (style.background.type === 'image') {
      const answer = await fetch(url(style.background.file)).catch(() => null)
      if (!answer?.ok) throw new Error('The background picture could not be read. Choose another background and try again.')
      image = await createImageBitmap(await answer.blob())
    }
    const compositor = createCompositor(project, cursor, size)
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted()
      const [a, b] = await Promise.all([screen.next(), camera?.next()])
      try {
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        compositor.draw(ctx, moments(i).t, { screen: a?.picture, camera: b?.picture, image })
      } finally {
        a?.close()
        b?.close()
      }
      await use(i)
    }
  } finally {
    for (const track of open) await track.close()
    image?.close()
  }
}

/** The pictures of one recorded file, decoded once from front to back */
class PictureTrack {
  private constructor(private readonly input: Input, private readonly samples: AsyncGenerator<VideoSample | null, void, unknown>) {}

  static async open(url: string, file: MediaTrackFile, count: number, times: (index: number) => number): Promise<PictureTrack> {
    const input = openMedia(url)
    try {
      const track = await input.getPrimaryVideoTrack()
      if (!track) throw new Error('It has no picture.')
      if (!(await track.canDecode())) throw new Error(`This computer cannot play videos of the type ${await track.getCodec()}.`)
      const first = await track.getFirstTimestamp()
      function* wanted(): Generator<number> {
        for (let i = 0; i < count; i++) yield Math.max(first, times(i) - file.offset)
      }
      return new PictureTrack(input, new VideoSampleSink(track).samplesAtTimestamps(wanted()))
    } catch (error) {
      input.dispose()
      throw new Error(`The recording “${file.file}” could not be read. ${error instanceof Error ? error.message : ''}`.trim(), { cause: error })
    }
  }

  async next(): Promise<{ picture: CanvasImageSource; close(): void } | undefined> {
    const step = await this.samples.next()
    const sample = step.done ? null : step.value
    if (!sample) return undefined
    if (sample.rotation || sample.flip) {
      const canvas = new OffscreenCanvas(sample.displayWidth, sample.displayHeight)
      sample.draw(canvas.getContext('2d')!, 0, 0)
      sample.close()
      return { picture: canvas, close: () => {} }
    }
    const frame = sample.toVideoFrame()
    sample.close()
    return { picture: frame, close: () => frame.close() }
  }

  async close(): Promise<void> {
    await this.samples.return().catch(() => {})
    this.input.dispose()
  }
}

/** Mixes the whole sound and hands it over piece by piece. */
export async function runMix(project: VideoProject, cursor: CursorTrack, rate: number, use: (data: Float32Array[], at: number) => void, known?: KnownMics): Promise<void> {
  const mixer = await Mixer.open(project, cursor, rate, known)
  if (!mixer) return
  try {
    let at = 0
    for (let data = await mixer.next(rate); data; data = await mixer.next(rate)) {
      const length = data[0].length
      use(data, at)
      at += length
    }
  } finally {
    mixer.close()
  }
}

export async function runSpeech(project: VideoProject): Promise<Float32Array> {
  const rate = 16_000
  const out = new Float32Array(Math.max(0, Math.ceil(project.duration * rate)))
  for (const file of [project.mic, project.system]) {
    if (!file) continue
    const opened = await openSound(mediaUrl('projects', project.id, file.file), file.offset, rate, 1)
    if (!opened) continue
    try {
      for (let at = 0; at < out.length; at += rate) out.set((await opened.sound.read(at, Math.min(rate, out.length - at)))[0], at)
    } finally {
      opened.sound.close()
    }
    return out
  }
  return out
}
