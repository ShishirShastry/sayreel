import { canEncodeAudio, type VideoCodec } from 'mediabunny'
import type { ExportFormat } from './index'

export interface VideoChoice {
  codec: VideoCodec
  /** Full codec string such as avc1.640028 */
  string: string
  acceleration: 'prefer-hardware' | 'prefer-software'
  bitrate: number
}

export interface Shape {
  width: number
  height: number
  fps: number
}

// Level, macroblocks per frame, macroblocks per second, bits per second in the High profile (H.264 table A-1)
const avcLevels: [number, number, number, number][] = [
  [0x1f, 3600, 108_000, 17_500_000],
  [0x20, 5120, 216_000, 25_000_000],
  [0x28, 8192, 245_760, 25_000_000],
  [0x2a, 8704, 522_240, 62_500_000],
  [0x32, 22_080, 589_824, 168_750_000],
  [0x33, 36_864, 983_040, 300_000_000],
  [0x34, 36_864, 2_073_600, 300_000_000]
]
const longestSide = 4096

/** Level number for an H.264 codec string, null when the video is too large or too fast for H.264 as players support it */
export function avcLevel({ width, height, fps }: Shape, bitrate: number): number | null {
  if (width > longestSide || height > longestSide) return null
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16)
  return avcLevels.find(([, frame, second, bits]) => blocks <= frame && blocks * fps <= second && bitrate <= bits)?.[0] ?? null
}

/** Shrinks a size so that common encoders and players can take it. Both numbers stay even. */
export function fitSize(size: { width: number; height: number }, fps: number): { width: number; height: number } {
  let { width, height } = size
  const even = (n: number): number => Math.max(2, Math.floor(n / 2) * 2)
  let scale = Math.min(1, longestSide / Math.max(width, height))
  while (avcLevel({ width: even(width * scale), height: even(height * scale), fps }, 0) === null) scale *= 0.98
  if (scale < 1) {
    width = even(width * scale)
    height = even(height * scale)
  }
  return { width, height }
}

export function videoBitrate({ width, height, fps }: Shape, quality: 'small' | 'good' | 'best'): number {
  // 1080p at 30 frames: 3, 6 and 12 Mbit/s. Larger and faster videos need fewer bits for each pixel.
  const base = { small: 3e6, good: 6e6, best: 12e6 }[quality]
  return Math.round(base * ((width * height) / (1920 * 1080)) ** 0.8 * (fps / 30) ** 0.6)
}

// Level times 30, pixels per frame, pixels per second in the Main tier (H.265 table A.8)
const hevcLevels: [number, number, number][] = [
  [93, 983_040, 33_177_600],
  [120, 2_228_224, 66_846_720],
  [123, 2_228_224, 133_693_440],
  [150, 8_912_896, 267_386_880],
  [153, 8_912_896, 534_773_760],
  [156, 8_912_896, 1_069_547_520],
  [180, 35_651_584, 1_069_547_520],
  [183, 35_651_584, 2_139_095_040]
]
export function hevcLevel({ width, height, fps }: Shape): number {
  const pixels = width * height
  return hevcLevels.find(([, frame, second]) => pixels <= frame && pixels * fps <= second)?.[0] ?? 186
}

/** What can go into each kind of file, best first */
const codecsOf: Record<ExportFormat, VideoCodec[]> = {
  mp4: ['avc', 'av1', 'vp9'], hevc: ['hevc'], webm: ['vp9', 'av1'], mov: ['avc', 'hevc'], gif: [], m4a: [], wav: []
}
/** Newer kinds need fewer bits for the same picture */
export const bitsFor: Partial<Record<VideoCodec, number>> = { avc: 1, hevc: 0.65, av1: 0.65, vp9: 0.75 }

export function candidates(shape: Shape, bitrate: number, format: ExportFormat = 'mp4'): VideoChoice[] {
  const list: VideoChoice[] = []
  const add = (codec: VideoCodec, string: string, rate: number, ...accelerations: VideoChoice['acceleration'][]): void => {
    for (const acceleration of accelerations) list.push({ codec, string, acceleration, bitrate: Math.round(rate) })
  }
  const level = avcLevel(shape, bitrate)?.toString(16).padStart(2, '0')
  if (level) {
    // High, Main, then constrained Baseline, which is all some software encoders can do
    for (const acceleration of ['prefer-hardware', 'prefer-software'] as const)
      for (const profile of ['6400', '4d00', '42e0']) add('avc', `avc1.${profile}${level}`, bitrate, acceleration)
  }
  const samples = shape.width * shape.height * shape.fps
  const av1 = samples <= 70e6 ? '08M' : samples <= 141.6e6 ? '09M' : samples <= 267e6 ? '12M' : '13M'
  const vp9 = samples <= 36.9e6 ? '31' : samples <= 83.6e6 ? '40' : samples <= 160.5e6 ? '41' : samples <= 312e6 ? '50' : samples <= 588.3e6 ? '51' : '52'
  add('av1', `av01.0.${av1}.08`, bitrate * 0.65, 'prefer-hardware')
  add('vp9', `vp09.00.${vp9}.08`, bitrate * 0.75, 'prefer-hardware', 'prefer-software')
  add('av1', `av01.0.${av1}.08`, bitrate * 0.65, 'prefer-software')
  add('hevc', `hvc1.1.6.L${hevcLevel(shape)}.B0`, bitrate * 0.65, 'prefer-hardware', 'prefer-software')
  return list.filter((c) => codecsOf[format].includes(c.codec))
}

/** A quick question to the computer, for the choices in the window. The export itself tries the encoder for real. */
export async function canMake(format: ExportFormat, shape: Shape): Promise<boolean> {
  if (format === 'gif' || format === 'wav') return true
  if (format === 'm4a') return canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48_000, bitrate: 160_000 }).catch(() => false)
  for (const c of candidates(shape, videoBitrate(shape, 'good'), format)) {
    const answer = await VideoEncoder.isConfigSupported(configOf(c, shape)).catch(() => null)
    if (answer?.supported) return true
  }
  return false
}

const configOf = (choice: VideoChoice, { width, height, fps }: Shape): VideoEncoderConfig => ({
  codec: choice.string, width, height, bitrate: choice.bitrate, framerate: fps, hardwareAcceleration: choice.acceleration
})

/** Encoders sometimes promise more than they do, so each one has to make a real frame first. */
async function works(choice: VideoChoice, { width, height, fps }: Shape): Promise<boolean> {
  const config = configOf(choice, { width, height, fps })
  let encoder: VideoEncoder | undefined
  try {
    if (!(await VideoEncoder.isConfigSupported(config)).supported) return false
    let chunks = 0
    let failed = false
    const canvas = new OffscreenCanvas(width, height)
    canvas.getContext('2d')!.fillRect(0, 0, width, height)
    encoder = new VideoEncoder({ output: () => chunks++, error: () => (failed = true) })
    encoder.configure(config)
    for (let i = 0; i < 2; i++) {
      const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps) })
      encoder.encode(frame)
      frame.close()
    }
    const late = new Promise<never>((_, no) => setTimeout(() => no(new Error('No answer')), 8000))
    await Promise.race([encoder.flush(), late])
    return chunks === 2 && !failed
  } catch {
    return false
  } finally {
    if (encoder && encoder.state !== 'closed') encoder.close()
  }
}

export async function chooseVideo(shape: Shape, bitrate: number, format: ExportFormat): Promise<VideoChoice> {
  for (const choice of candidates(shape, bitrate, format)) if (await works(choice, shape)) return choice
  throw new Error('This computer has no video encoder that can make this size. Choose a smaller size and try again.')
}
