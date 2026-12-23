import type * as T from './types'

/** Every request from a window to the main process. Names are "feature:action". */
export interface Requests {
  // shell
  'settings:get': () => T.Settings
  'settings:set': (patch: T.DeepPartial<T.Settings>) => T.Settings
  'app:info': () => { version: string; platform: 'darwin' | 'win32' | 'linux'; wayland: boolean; dataFolder: string }
  'app:openExternal': (url: string) => void
  'app:showInFolder': (path: string) => void
  'app:navigate': (route: string) => void
  /** Where models and recordings are, and how much room there is */
  'app:storage': () => Record<T.StorageName, T.StorageArea>
  /** 'pick' opens a folder dialog. The files move at the next start. False when cancelled. */
  'app:setStorage': (area: T.StorageName, to: 'pick' | 'standard' | 'keep') => boolean
  'app:restart': () => void
  'permissions:get': () => Record<T.PermissionName, T.PermissionState>
  'permissions:request': (name: T.PermissionName) => T.PermissionState

  // models
  'models:list': () => T.ModelInfo[]
  'models:download': (id: string) => void
  'models:cancel': (id: string) => void
  'models:remove': (id: string) => void

  // dictation
  'dictation:start': () => void
  'dictation:stop': () => void
  'dictation:cancel': () => void
  /** 16 kHz mono, from the overlay window that holds the microphone */
  'dictation:audio': (pcm: Float32Array) => void
  /** The overlay's microphone is closed and every audio piece was sent */
  'dictation:audioDone': (error?: string) => void
  'dictation:history': () => T.DictationEntry[]
  'dictation:deleteEntry': (id: string) => void
  'dictation:clearHistory': () => void
  'dictation:copy': (id: string) => void
  /** Try polishing on a piece of text without speaking */
  'dictation:preview': (text: string, style: T.DictationStyle) => string
  /** What works on this computer: shortcut taken, permission missing and so on */
  'dictation:status': () => T.DictationStatus
  /** Lets go of the shortcuts while the person presses a new one */
  'dictation:pauseShortcuts': (paused: boolean) => void
  /** The overlay asks once when it opens, so that it misses nothing */
  'dictation:overlayReady': () => { state: T.DictationState; mic: Events['dictation:mic'] }

  // meetings
  'meetings:list': (query?: string) => T.MeetingListItem[]
  'meetings:get': (id: string) => T.Meeting
  'meetings:update': (id: string, patch: Partial<Pick<T.Meeting, 'title' | 'notes' | 'speakers' | 'actions' | 'highlights' | 'summary' | 'transcript' | 'translateTo'>>) => T.Meeting
  'meetings:delete': (id: string) => void
  'meetings:start': (opts?: { title?: string; app?: T.Meeting['app'] }) => string
  'meetings:stop': () => string | null
  /** elapsed: recorded seconds */
  'meetings:active': () => { id: string; startedAt: string; paused: boolean; elapsed: number } | null
  'meetings:pause': (paused: boolean) => void
  /** From the hidden capture window. source: 'mic' is the person, 'system' is everybody else. 16 kHz mono. t = seconds since start */
  'meetings:audio': (source: 'mic' | 'system', pcm: Float32Array, t: number) => void
  'meetings:captureError': (source: 'mic' | 'system', message: string) => void
  'meetings:captureDone': () => void
  /** 'window': the capture window listens now. 'system': it is about to ask for the computer's sound. */
  'meetings:captureReady': (what: 'window' | 'system') => void
  /** Opens a file picker when no path is given */
  'meetings:import': (path?: string) => string | null
  /** The capture window decodes imported files: whole file, 16 kHz mono, in pieces */
  'meetings:importAudio': (id: string, pcm: Float32Array, last: boolean) => void
  'meetings:retranscribe': (id: string) => void
  'meetings:summarize': (id: string, templateId?: string) => T.Meeting
  /** Translates what is not translated yet. Resolves when done or stopped; lines arrive through meetings:changed. */
  'meetings:translate': (id: string, to: string) => T.Meeting
  'meetings:stopTranslating': (id: string) => void
  /** What is being translated right now */
  'meetings:translating': () => Events['meetings:translating'][]
  'meetings:templates': () => T.SummaryTemplate[]
  /** meetingId null asks across all meetings */
  'meetings:ask': (question: string, meetingId: string | null) => T.AskAnswer
  /** Opens a save dialog. Returns the path, or null when cancelled. words: which text, when there is a translation */
  /** Every finished meeting with its whole conversation in one Word file, oldest first. Opens a save dialog. */
  'meetings:exportAll': () => string | null
  'meetings:export': (id: string, format: 'md' | 'txt' | 'srt' | 'docx' | 'json' | 'wav', words?: 'original' | 'translation' | 'both') => string | null
  'meetings:copy': (id: string, what: 'summary' | 'transcript' | 'actions', words?: 'original' | 'translation' | 'both') => void

  // screen recorder
  'recorder:sources': () => T.CaptureSource[]
  'recorder:pickRegion': (displayId?: string) => { displayId: string; rect: T.Rect } | null
  'recorder:start': (options: T.RecordOptions) => void
  'recorder:pause': (paused: boolean) => void
  'recorder:stop': () => string | null
  'recorder:cancel': () => void
  'recorder:state': () => T.RecorderState
  /** From the hidden capture window, which runs the MediaRecorders */
  'recorder:chunk': (track: 'screen' | 'camera' | 'mic' | 'system', data: Uint8Array) => void
  'recorder:trackInfo': (track: 'screen' | 'camera' | 'mic' | 'system', info: { startedAt: number; width?: number; height?: number; mime: string }) => void
  'recorder:captureDone': (error?: string) => void
  /** From the hidden capture window: 'window' = listening, 'streams' = everything is open and waits for 'resume' */
  'recorder:captureReady': (step: 'window' | 'streams', info?: { cursorHidden: boolean; warning?: string }) => void
  /** Throws the recording away and starts again with the same choices */
  'recorder:restart': () => void
  /** From the region picker */
  'recorder:regionDone': (choice: { displayId: string; rect: T.Rect } | null) => void

  // video projects
  'projects:list': () => T.VideoProjectListItem[]
  'projects:get': (id: string) => { project: T.VideoProject; cursor: T.CursorTrack }
  'projects:save': (project: T.VideoProject) => void
  'projects:delete': (id: string) => void
  'projects:thumbnail': (id: string, png: Uint8Array) => void
  /** Opens a file picker and copies the picture or music into the project. Returns its file name. */
  'projects:addFile': (id: string, kind: 'image' | 'audio') => string | null
  /** Opens a file picker and makes a project from an existing video */
  'projects:importVideo': () => string | null
  /** Transcribes 16 kHz mono audio given by the editor */
  'projects:transcribe': (id: string, pcm: Float32Array) => T.Transcript

  // screenshots
  /** Resolves when the picture is taken, with its id, or null when cancelled. `now` skips the delay. */
  'screenshots:take': (kind: T.ShotKind, now?: boolean) => string | null
  'screenshots:list': (limit: number) => { items: T.ShotListItem[]; total: number }
  /** The original as PNG, and the edit as it was left */
  'screenshots:get': (id: string) => { shot: T.Shot; png: Uint8Array; edit: unknown }
  'screenshots:saveEdit': (id: string, edit: unknown, thumbnail: Uint8Array | null) => void
  /** Opens a save dialog; without data the original is saved. Returns the path, or null when cancelled. */
  'screenshots:saveAs': (id: string, format: 'png' | 'jpg' | 'webp', data?: Uint8Array) => string | null
  /** Copies the original */
  'screenshots:copy': (id: string) => void
  'screenshots:show': (id: string) => void
  /** To the bin of the system */
  'screenshots:delete': (id: string) => void
  /** Opens a folder dialog, or goes back to the standard folder */
  'screenshots:folder': (to: 'pick' | 'standard' | 'keep') => string
  /** What is wrong with a shortcut, per kind */
  'screenshots:problems': () => Partial<Record<T.ShotKind, string>>
  'screenshots:pauseShortcuts': (paused: boolean) => void
  /** From the picker. What was chosen, in 0..1 of the display for an area. */
  'screenshots:frozen': (displayId: string) => T.FrozenScreen
  'screenshots:picked': (choice: { displayId: string; area?: T.Rect; windowId?: string } | null) => void
  /** From the small preview */
  'screenshots:preview': () => T.ShotPreview | null
  'screenshots:closePreview': (openEditor?: boolean) => void

  // browser extension
  /** Which browsers are set up, and whether one is connected now */
  'extension:status': () => T.ExtensionStatus

  // writing big files from a window
  'files:beginSave': (suggestedName: string, ext: 'mp4' | 'webm' | 'mov' | 'gif' | 'png' | 'm4a' | 'wav' | 'srt') => { token: string; path: string } | null
  'files:write': (token: string, data: Uint8Array, position: number) => void
  'files:endSave': (token: string, ok: boolean) => void
  'files:copyImage': (png: Uint8Array) => void
}

/** Messages from the main process to windows */
export interface Events {
  'settings:changed': T.Settings
  'app:navigate': string
  'models:changed': T.ModelInfo[]
  'dictation:state': T.DictationState
  /** To the overlay: open or close the microphone */
  'dictation:mic': { open: boolean; micId: string | null }
  'dictation:historyChanged': null
  'meetings:changed': { id: string }
  /** done === total: finished or stopped */
  'meetings:translating': { id: string; to: string; done: number; total: number }
  'meetings:live': { id: string; segments: T.Segment[]; partial?: string }
  'meetings:level': { mic: number; system: number }
  'meetings:callDetected': { app: NonNullable<T.Meeting['app']> }
  /** The person left a call that was noticed in the browser */
  'meetings:callEnded': null
  'extension:changed': T.ExtensionStatus
  /** To the hidden capture window */
  'meetings:capture': { action: 'start' | 'stop' | 'pause' | 'resume'; micId: string | null; system?: boolean }
  'meetings:decode': { id: string; url: string }
  'recorder:state': T.RecorderState
  'recorder:capture': { action: 'start' | 'pause' | 'resume' | 'stop'; options?: T.RecordOptions; /** Date.now() of the moment it counts from */ at?: number; cursor?: 'never' | 'always'; /** false: another program records the screen, only the rest is wanted */ screen?: boolean }
  'projects:changed': null
  'screenshots:changed': null
  'screenshots:preview': T.ShotPreview
}

export type RequestName = keyof Requests
export type EventName = keyof Events

/** Address of a stored file, playable in a window: sayreel-media://meetings/<id>/<file> or sayreel-media://projects/<id>/<file>. The Tauri shell may have another base. */
export const mediaUrl = (area: 'meetings' | 'projects', id: string, file: string): string =>
  `${(globalThis as { sayreelMedia?: string }).sayreelMedia ?? 'sayreel-media://'}${area}/${encodeURIComponent(id)}/${encodeURIComponent(file)}`
