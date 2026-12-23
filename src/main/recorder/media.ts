import {
  ALL_FORMATS, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource, FilePathSource, FilePathTarget,
  Input, Mp4OutputFormat, Output
} from 'mediabunny'

export interface MediaInfo {
  duration: number
  width?: number
  height?: number
}

const open = (path: string): Input => new Input({ source: new FilePathSource(path), formats: ALL_FORMATS })

/**
 * Copies one track into a plain MP4 with a full index, without encoding again. Recordings are first written in small
 * pieces that survive a crash; this makes them quick to seek and gives them the right length. A cut-off end is left out.
 */
export async function copyTrack(from: string, to: string, kind: 'video' | 'audio'): Promise<MediaInfo | null> {
  const input = open(from)
  let output: Output | undefined
  try {
    const track = kind === 'video' ? await input.getPrimaryVideoTrack() : await input.getPrimaryAudioTrack()
    if (!track) return null
    const codec = await track.getCodec()
    const decoderConfig = await track.getDecoderConfig()
    if (!codec || !decoderConfig) return null
    const sink = new EncodedPacketSink(track)
    output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new FilePathTarget(to) })
    const video = kind === 'video' ? new EncodedVideoPacketSource(codec as 'avc') : null
    const audio = kind === 'audio' ? new EncodedAudioPacketSource(codec as 'opus') : null
    if (video) output.addVideoTrack(video)
    if (audio) output.addAudioTrack(audio)
    await output.start()
    let duration = 0
    let first = true
    try {
      for await (const packet of sink.packets()) {
        const meta = first ? { decoderConfig } : undefined
        if (video) await video.add(packet, meta as EncodedVideoChunkMetadata)
        else await audio!.add(packet, meta as EncodedAudioChunkMetadata)
        first = false
        duration = Math.max(duration, packet.timestamp + packet.duration)
      }
    } catch (error) {
      // The last piece of an unfinished file may be cut off. Everything before it is good.
      if (first || (error as NodeJS.ErrnoException).code) throw error
      console.error('A recording ended early:', error)
    }
    if (first) return null
    await output.finalize()
    output = undefined
    return { duration, ...(video && 'codedWidth' in decoderConfig ? { width: decoderConfig.codedWidth, height: decoderConfig.codedHeight } : {}) }
  } finally {
    await output?.cancel().catch(() => {})
    input.dispose()
  }
}

export interface VideoFileInfo { duration: number; width: number; height: number; hasAudio: boolean }

const playable = ['avc', 'hevc', 'vp8', 'vp9', 'av1']

/** Reads an existing video. Throws a message for the person when it can't be used. */
export async function readVideo(path: string): Promise<VideoFileInfo> {
  const input = open(path)
  try {
    const track = await input.getPrimaryVideoTrack().catch(() => null)
    if (!track) throw new Error('No video was found in this file. Try an MP4, MOV, WebM or MKV file.')
    const codec = await track.getCodec()
    if (!codec || !playable.includes(codec)) throw new Error('This kind of video can’t be opened. Save it as an MP4 with H.264 and try again.')
    const duration = await input.computeDuration()
    if (!(duration > 0)) throw new Error('This video is empty.')
    return {
      duration,
      width: await track.getDisplayWidth(),
      height: await track.getDisplayHeight(),
      hasAudio: !!(await input.getPrimaryAudioTrack())
    }
  } finally {
    input.dispose()
  }
}
