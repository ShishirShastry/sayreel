export interface VideoChoice { codec: 'avc' | 'hevc' | 'vp9'; config: VideoEncoderConfig }

const even = (n: number): number => Math.max(2, Math.floor(n / 2) * 2)

/** Bits per second that keep small text sharp */
export const bitrateFor = (width: number, height: number, fps: number): number =>
  Math.round(Math.min(80e6, Math.max(6e6, width * height * fps * 0.1)))

const avcLevel = (pixelsPerSecond: number): string =>
  pixelsPerSecond <= 1920 * 1088 * 64 ? '2a' : pixelsPerSecond <= 4096 * 2304 * 30 ? '33' : pixelsPerSecond <= 4096 * 2304 * 60 ? '34' : '3e'

/** What to try, best first: the graphics chip, then software that can keep up. Pictures wider than 4096 are often HEVC only. */
export function candidates(width: number, height: number, fps: number, bitrate = bitrateFor(width, height, fps)): VideoChoice[] {
  const [w, h] = [even(width), even(height)]
  const base = { width: w, height: h, bitrate, framerate: fps, bitrateMode: 'variable' as const }
  const avc = { ...base, codec: `avc1.6400${avcLevel(w * h * fps)}`, avc: { format: 'avc' as const } }
  const hevc = { ...base, codec: `hvc1.1.6.L${w * h * fps > 4096 * 2304 * 60 ? '183' : '156'}.B0`, hevc: { format: 'hevc' as const } }
  const small = Math.min(1, 3840 / w, 2160 / h)
  const fits = { width: even(w * small), height: even(h * small) }
  const list: VideoChoice[] = [
    { codec: 'avc', config: { ...avc, hardwareAcceleration: 'prefer-hardware', latencyMode: 'quality' } },
    { codec: 'hevc', config: { ...hevc, hardwareAcceleration: 'prefer-hardware', latencyMode: 'quality' } }
  ]
  if (small < 1) list.push({ codec: 'avc', config: { ...avc, ...fits, codec: `avc1.6400${avcLevel(fits.width * fits.height * fps)}`, hardwareAcceleration: 'prefer-hardware', latencyMode: 'quality' } })
  list.push(
    { codec: 'avc', config: { ...avc, latencyMode: 'realtime' } },
    { codec: 'vp9', config: { ...base, codec: 'vp09.00.51.08', latencyMode: 'realtime' } },
    { codec: 'vp9', config: { ...base, ...fits, codec: 'vp09.00.51.08', latencyMode: 'realtime' } }
  )
  return list
}

export async function chooseCodec(width: number, height: number, fps: number, bitrate?: number): Promise<VideoChoice> {
  for (const choice of candidates(width, height, fps, bitrate)) {
    const answer = await VideoEncoder.isConfigSupported(choice.config).catch(() => null)
    if (answer?.supported) return choice
  }
  throw new Error('This computer can’t make a video of this size.')
}
