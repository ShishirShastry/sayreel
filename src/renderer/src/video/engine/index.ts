import type { CursorTrack, VideoClip, VideoProject, ZoomRange } from '@shared/types'

export interface FrameInput {
  /** Decoded pictures for this moment. Missing ones are left out. */
  screen?: CanvasImageSource
  camera?: CanvasImageSource
  image?: CanvasImageSource
}

/** Draws one finished frame. The preview and the export both use it, so they always look the same. */
export interface Compositor {
  /** t = recorded time. The result depends only on t, never on earlier calls. */
  draw(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, t: number, input: FrameInput): void
}

export declare function createCompositor(project: VideoProject, cursor: CursorTrack, size: { width: number; height: number }): Compositor
/** Size of the finished video for a height such as 1080; even numbers */
export declare function outputSize(project: VideoProject, height: number): { width: number; height: number }
export declare function autoZooms(cursor: CursorTrack, duration: number): ZoomRange[]

// Time: finished video <-> recording
export declare function outputDuration(clips: VideoClip[]): number
export declare function toSource(clips: VideoClip[], output: number): { clip: VideoClip; t: number } | null
/** null when that moment was cut */
export declare function toOutput(clips: VideoClip[], source: number): number | null
export declare const gradients: { id: string; name: string; css: string; stops: [number, string][]; angle: number }[]
