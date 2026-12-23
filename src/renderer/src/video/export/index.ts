import type { CursorTrack, VideoProject } from '@shared/types'
import type { MicProfile } from './audio/clean'

export { exportShape } from './size'
export { canMake } from './encoders'

/** mp4 is H.264, hevc is an MP4 file too; m4a and wav are the sound alone */
export type ExportFormat = 'mp4' | 'hevc' | 'webm' | 'mov' | 'gif' | 'm4a' | 'wav'
export const fileKind = (format: ExportFormat): 'mp4' | 'webm' | 'mov' | 'gif' | 'm4a' | 'wav' => (format === 'hevc' ? 'mp4' : format)
export const soundOnly = (format: ExportFormat): boolean => format === 'm4a' || format === 'wav'

export interface ExportOptions {
  format: ExportFormat
  height: 720 | 1080 | 1440 | 2160
  fps: 15 | 24 | 30 | 60
  quality: 'small' | 'good' | 'best'
}

/** Kept while the window is open, so that every change in the editor does not study the microphone again */
const mics = new Map<string, MicProfile | null>()
type Mics = [string, MicProfile | null][]

export type ToWorker =
  | { type: 'export'; project: VideoProject; cursor: CursorTrack; options: ExportOptions; mics: Mics }
  | { type: 'mix'; project: VideoProject; cursor: CursorTrack; rate: number; mics: Mics }
  | { type: 'speech'; project: VideoProject }
  | { type: 'written'; id: number; error?: string }
export type FromWorker =
  | { type: 'ready' }
  | { type: 'write'; id: number; data: Uint8Array; position: number }
  | { type: 'progress'; fraction: number }
  | { type: 'note'; text: string }
  | { type: 'mic'; key: string; profile: MicProfile | null }
  | { type: 'sound'; data: Float32Array[]; at: number }
  | { type: 'done' }
  | { type: 'error'; message: string }

/** Runs one job in its own worker, so that the window keeps responding. Every message is handled before the next. */
function inWorker(job: ToWorker, signal: AbortSignal | null, handle: (message: FromWorker, reply: (message: ToWorker) => void) => void | Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    let over = false
    let busy: Promise<void> = Promise.resolve()
    const end = (settle: () => void): void => {
      if (over) return
      over = true
      worker.terminate()
      signal?.removeEventListener('abort', stop)
      // A write that is under way ends first, so that the caller can close the file safely.
      void busy.catch(() => {}).then(settle)
    }
    const stop = (): void => end(() => reject(signal!.reason))
    worker.onerror = (event) => {
      event.preventDefault()
      end(() => reject(new Error(event.message || 'The part of the app that makes videos could not start.')))
    }
    worker.onmessage = ({ data: message }: MessageEvent<FromWorker>) => {
      if (over) return
      if (message.type === 'ready') worker.postMessage(job)
      else if (message.type === 'done') end(resolve)
      else if (message.type === 'error') end(() => reject(new Error(message.message)))
      else if (message.type === 'mic') mics.set(message.key, message.profile)
      else busy = busy.then(() => (over ? undefined : handle(message, (reply) => worker.postMessage(reply)))).catch((error) => end(() => reject(error)))
    }
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop)
  })
}

/**
 * Makes the finished video. `hooks.onNote` gets short sentences for the person, for example that this computer has no
 * H.264 encoder. Rejects with the signal's reason when it is stopped.
 */
export async function exportVideo(
  project: VideoProject,
  cursor: CursorTrack,
  options: ExportOptions,
  sink: { write(data: Uint8Array, position: number): Promise<void> },
  hooks: { onProgress(fraction: number): void; signal: AbortSignal; onNote?(text: string): void }
): Promise<void> {
  await inWorker({ type: 'export', project, cursor, options, mics: [...mics] }, hooks.signal, async (message, reply) => {
    if (message.type === 'progress') hooks.onProgress(message.fraction)
    else if (message.type === 'note') hooks.onNote ? hooks.onNote(message.text) : console.info(message.text)
    else if (message.type === 'write') {
      try {
        await sink.write(message.data, message.position)
      } catch (error) {
        reply({ type: 'written', id: message.id, error: error instanceof Error ? error.message : String(error) })
        return
      }
      reply({ type: 'written', id: message.id })
    }
  })
}

/** An AudioBuffer holds everything at once: up to 460 MB, then the sample rate goes down (16 kHz for an hour). */
const mostSamples = 58_000_000

/** Mic, system sound, music and click sounds, with cuts and speeds applied. Also used by the preview. */
export async function mixAudio(project: VideoProject, cursor: CursorTrack, sampleRate: number): Promise<AudioBuffer> {
  const seconds = project.clips.reduce((sum, c) => sum + (c.end - c.start) / c.speed, 0)
  const rate = [sampleRate, 32_000, 24_000, 16_000, 12_000].find((r) => r <= sampleRate && r * seconds <= mostSamples) ?? 8000
  const buffer = new AudioBuffer({ length: Math.max(1, Math.round(seconds * rate)), numberOfChannels: 2, sampleRate: rate })
  await inWorker({ type: 'mix', project, cursor, rate, mics: [...mics] }, null, (message) => {
    if (message.type === 'sound') message.data.forEach((data, c) => buffer.copyToChannel(data as Float32Array<ArrayBuffer>, c, message.at))
  })
  return buffer
}

/** Mic (or system) sound of the recording as 16 kHz mono in recorded time, for transcription */
export async function speechAudio(project: VideoProject): Promise<Float32Array> {
  let out: Float32Array = new Float32Array(0)
  await inWorker({ type: 'speech', project }, null, (message) => {
    if (message.type === 'sound') out = message.data[0]
  })
  return out
}
