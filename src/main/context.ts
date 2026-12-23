import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron'
import type { EventName, Events, RequestName, Requests } from '@shared/api'
import type { DeepPartial, Settings } from '@shared/types'

export type WindowName = 'main' | 'dictation-overlay' | 'meeting-capture' | 'recorder-capture' | 'recorder-bar' | 'region-picker'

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
  /** Filled in as features register, in this order: speech, text, dictation, meetings, recorder */
  services: { speech: SpeechService; text: TextService }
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
  summarize(meeting: import('@shared/types').Meeting, template: import('@shared/types').SummaryTemplate): Promise<{
    title?: string
    summary: import('@shared/types').Summary
    actions: import('@shared/types').ActionItem[]
  }>
  ask(question: string, meetings: import('@shared/types').Meeting[]): Promise<import('@shared/types').AskAnswer>
  templates(): import('@shared/types').SummaryTemplate[]
}

/** Each feature's src/main/<feature>/index.ts exports this as `register`. */
export type Register = (ctx: Context) => void | Promise<void>
