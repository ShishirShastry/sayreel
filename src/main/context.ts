import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron'
import type { EventName, Events, RequestName, Requests } from '@shared/api'
import type { DeepPartial, Settings } from '@shared/types'

export type WindowName = 'main' | 'dictation-overlay' | 'meeting-capture' | 'recorder-capture' | 'recorder-bar' | 'region-picker' | 'shot-preview'

/** What each feature gets from the shell. Features talk to each other only through the services below. */
export interface Context {
  /** Answers a request. Requests from anything but our own windows are refused. */
  handle<K extends RequestName>(
    channel: K,
    fn: (...args: Parameters<Requests[K]>) => ReturnType<Requests[K]> | Promise<ReturnType<Requests[K]>>
  ): void
  /** Sends to every window, or to one */
  emit<K extends EventName>(event: K, payload: Events[K], to?: WindowName): void
  /** Opens a window that shows src/renderer/src/windows/<name>.tsx. An open one is returned as it is. */
  openWindow(name: WindowName, options?: BrowserWindowConstructorOptions): Promise<BrowserWindow>
  getWindow(name: WindowName): BrowserWindow | undefined
  showMain(route?: string): Promise<void>
  settings: {
    get(): Settings
    set(patch: DeepPartial<Settings>): Settings
    onChange(fn: (now: Settings, before: Settings) => void): void
  }
  paths: { data: string; models: string; meetings: string; projects: string }
  /** Runs before the app quits */
  onQuit(fn: () => void | Promise<void>): void
  /** Filled in as features register, in this order: speech, text, dictation, meetings, recorder, screenshots, extension */
  services: { speech: SpeechService; text: TextService; calls?: CallsService }
}

/** A call page in the browser, as its extension sees it */
export interface BrowserCall {
  page: string
  app: 'meet' | 'zoom' | 'teams'
  title?: string
  /** false: the page is open, but the person isn't in the call */
  joined: boolean
}

export interface CallsService {
  /** Every call page that is open now, the newest last. While there is one, it counts and not the browser's use of the microphone. */
  browser(calls: BrowserCall[]): void
  /** Somebody else in the call starts or stops talking */
  speaking(name: string, on: boolean): void
}

export interface TranscribeOptions {
  language?: string
  dictionary?: string[]
  /** Tell apart voices. speakers = known number, if any */
  diarize?: boolean | { speakers?: number }
  onProgress?: (fraction: number) => void
}

export interface LiveSession {
  /** 16 kHz mono */
  push(pcm: Float32Array): void
  /** Flushes what is left. Resolves with every segment of the session. */
  finish(): Promise<import('@shared/types').Segment[]>
  cancel(): void
}

export interface SpeechService {
  ready(): boolean
  /** Loads the model ahead of time, so that the first dictation is quick */
  warmUp(): Promise<void>
  transcribe(pcm: Float32Array, options?: TranscribeOptions): Promise<import('@shared/types').Transcript>
  /** Segments arrive while the person speaks */
  live(options: TranscribeOptions & { onSegment: (s: import('@shared/types').Segment) => void; onPartial?: (text: string) => void }): LiveSession
}

export interface TextService {
  /** A text model is installed */
  ready(): boolean
  /** Always works: rules only when there is no model. "um", "2 actually 3", spoken lists, punctuation, dictionary spelling. */
  polish(raw: string, options: { style: import('@shared/types').DictationStyle; app?: string; dictionary?: string[]; useModel?: boolean }): Promise<string>
  /** Always works: picked sentences when there is no model */
  summarize(meeting: import('@shared/types').Meeting, template: import('@shared/types').SummaryTemplate, options?: { language?: string }): Promise<{
    title?: string
    summary: import('@shared/types').Summary
    actions: import('@shared/types').ActionItem[]
  }>
  ask(question: string, meetings: import('@shared/types').Meeting[]): Promise<import('@shared/types').AskAnswer>
  templates(): import('@shared/types').SummaryTemplate[]
  /**
   * One line after the other, each with its neighbours in mind. Every segment gets a line; a doubtful one carries `check`.
   * onLine: called for each finished line, so that work can be kept and carried on later (`have`).
   * Rejects when no model is installed, when the model fails for good, or when stopped.
   */
  translate(segments: Pick<import('@shared/types').Segment, 'id' | 'text'>[], options: TranslateOptions): Promise<import('@shared/types').Translation>
  /** For short texts such as dictation. Line breaks stay. Rejects when it can't be done. */
  translateText(text: string, to: string, options?: { dictionary?: string[]; signal?: AbortSignal }): Promise<string>
}

export interface TranslateOptions {
  /** Language codes */
  to: string
  from?: string
  /** Words that stay as they are written */
  dictionary?: string[]
  /** Names of the people, kept between languages that share an alphabet */
  names?: string[]
  /** Lines from an earlier run; those that still match are kept */
  have?: import('@shared/types').Translation
  onLine?: (id: string, line: import('@shared/types').TranslatedLine) => void
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}

/** Each feature's src/main/<feature>/index.ts exports this as `register`. */
export type Register = (ctx: Context) => void | Promise<void>
