import type { CursorTrack, VideoProject } from '@shared/types'

export interface ExportOptions {
  format: 'mp4' | 'gif'
  height: 720 | 1080 | 1440 | 2160
  fps: 15 | 24 | 30 | 60
  quality: 'small' | 'good' | 'best'
}
export declare function exportVideo(
  project: VideoProject,
  cursor: CursorTrack,
  options: ExportOptions,
  sink: { write(data: Uint8Array, position: number): Promise<void> },
  hooks: { onProgress(fraction: number): void; signal: AbortSignal }
): Promise<void>
/** Mic, system sound, music and click sounds, with cuts and speeds applied. Also used by the preview. */
export declare function mixAudio(project: VideoProject, cursor: CursorTrack, sampleRate: number): Promise<AudioBuffer>
/** Mic (or system) sound of the recording as 16 kHz mono in recorded time, for transcription */
export declare function speechAudio(project: VideoProject): Promise<Float32Array>
