import type { Segment } from '@shared/types'

/** Full paths of one installed model and its helpers */
export interface ModelFiles {
  id: string
  kind: 'parakeet' | 'whisper' | 'qwen' | 'cohere'
  encoder: string
  decoder: string
  joiner?: string
  /** Qwen: the first part of the encoder */
  frontend?: string
  tokens: string
  bpeVocab?: string
  vad: string
  /** Voice prints, to tell speakers apart */
  voices: string
}

export interface JobOptions {
  live: boolean
  partials: boolean
  /** 'auto' or missing: the model finds out */
  language?: string
  dictionary: string[]
  diarize: boolean
  /** The model finds the language of each stretch by itself */
  byLanguage?: boolean
  speakers?: number
  /** Samples to come, for progress; 0 = unknown */
  total: number
}

export type ToWorker =
  | { type: 'warmUp'; job: number; model: ModelFiles }
  | { type: 'start'; job: number; model: ModelFiles; options: JobOptions }
  | { type: 'audio'; job: number; pcm: Float32Array }
  | { type: 'end'; job: number }
  | { type: 'cancel'; job: number }

export type FromWorker =
  /** Live: a finished segment. `until` = everything before this sample is dealt with */
  | { type: 'segments'; job: number; segments: Segment[]; until: number }
  | { type: 'partial'; job: number; text: string }
  /** One 'audio' message is dealt with */
  | { type: 'ack'; job: number; progress: number }
  | { type: 'done'; job: number; segments: Segment[]; language?: string }
  | { type: 'error'; job: number; message: string }

export type ToUnpacker =
  | { type: 'range'; archive: string; from: number; to: number; out: string }
  | { type: 'join'; parts: string[]; folder: string; files: string[]; ranges: import('./bz2').RangeResult[] }
export type FromUnpacker =
  | { type: 'progress'; bytes: number }
  | { type: 'range'; result: import('./bz2').RangeResult }
  | { type: 'joined' }
  | { type: 'error'; message: string; code?: string }
