
export { createCompositor } from './compositor'
export { autoZooms } from './autozoom'
export { gradients } from './gradients'
export { outputSize } from './size'
export { outputDuration, toOutput, toSource } from './time'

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

