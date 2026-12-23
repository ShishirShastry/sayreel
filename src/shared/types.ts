/** Times are in seconds unless a name says otherwise. Dates are ISO strings. */

export type ModelState = 'missing' | 'downloading' | 'ready' | 'error'

export interface ModelInfo {
  id: string
  /** 'translation': optional, only translates; without it the text model does */
  kind: 'speech' | 'text' | 'translation'
  name: string
  description: string
  sizeMB: number
  /** Free space needed while it installs, when that is more than sizeMB */
  spaceMB?: number
  license: string
  state: ModelState
  /** 0..1 while downloading */
  progress?: number
  error?: string
  recommended?: boolean
}

// ---------- Speech ----------
export interface Word {
  text: string
  start: number
  end: number
}

export interface Segment {
  id: string
  start: number
  end: number
  text: string
  /** Stable key such as "me", "s1", "s2"; the shown name comes from Meeting.speakers. */
  speaker?: string
  words?: Word[]
}

export interface Transcript {
  language?: string
  segments: Segment[]
}

// ---------- Meetings ----------
export interface ActionItem {
  id: string
  text: string
  owner?: string
  done: boolean
  /** Where in the recording it was said */
  at?: number
}

export interface Summary {
  templateId: string
  markdown: string
  createdAt: string
  /** 'model' = written by the local text model, 'basic' = picked sentences, no model installed */
  source: 'model' | 'basic'
  /** Set when it was asked for in another language than was spoken */
  language?: string
}

export interface TranslatedLine {
  text: string
  /** The words this was made from. When they were corrected since, the line is out of date. */
  of: string
  /** Something may be wrong or missing; says what */
  check?: string
}
/** Segment id or action id -> line */
export type Translation = Record<string, TranslatedLine>

export interface Highlight {
  id: string
  start: number
  end: number
  note?: string
}

export type MeetingStatus = 'recording' | 'processing' | 'ready' | 'error'

export interface Meeting {
  id: string
  title: string
  createdAt: string
  duration: number
  app?: 'zoom' | 'meet' | 'teams' | 'slack' | 'other'
  status: MeetingStatus
  statusText?: string
  error?: string
  /** speaker key -> shown name */
  speakers: Record<string, string>
  transcript: Transcript
  summary?: Summary
  actions: ActionItem[]
  highlights: Highlight[]
  notes: string
  /** By language code */
  translations?: Record<string, Translation>
  /** The translation that is shown */
  translateTo?: string | null
  /** File names inside the meeting's folder */
  audioFile?: string
  videoFile?: string
}

export type MeetingListItem = Pick<Meeting, 'id' | 'title' | 'createdAt' | 'duration' | 'app' | 'status' | 'statusText'> & {
  preview: string
}

export interface SummaryTemplate {
  id: string
  name: string
  prompt: string
  builtIn: boolean
}

export interface AskAnswer {
  text: string
  citations: { meetingId: string; at: number; quote: string }[]
}

// ---------- Dictation ----------
export type DictationStyle = 'verbatim' | 'clean' | 'formal' | 'casual'

export interface DictationEntry {
  id: string
  createdAt: string
  raw: string
  text: string
  app?: string
  duration: number
  inserted: boolean
}

export interface Snippet {
  id: string
  cue: string
  text: string
}

export interface DictationState {
  phase: 'idle' | 'listening' | 'working' | 'done' | 'error'
  message?: string
  text?: string
}

export interface DictationStatus {
  /** ok = works; reason = plain sentence for the person */
  shortcut: { ok: boolean; reason?: string }
  hold: { ok: boolean; reason?: string }
  paste: { ok: boolean; reason?: string }
}

// ---------- Screen videos ----------
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface CaptureSource {
  /** Electron desktopCapturer id */
  id: string
  kind: 'screen' | 'window'
  name: string
  thumbnail: string
  icon?: string
  displayId?: string
}

export interface RecordOptions {
  sourceId: string
  sourceKind: 'screen' | 'window'
  sourceName: string
  displayId?: string
  /** Part of the screen, in 0..1 of the display. Applied as a crop in the project. */
  region?: Rect
  micId?: string | null
  cameraId?: string | null
  systemAudio: boolean
  fps: 30 | 60
  countdown: number
}

/** x and y are 0..1 of the recorded screen or window. t is seconds of recorded (unpaused) time. */
export interface CursorSample {
  t: number
  x: number
  y: number
}
export interface ClickEvent extends CursorSample {
  button: 'left' | 'right' | 'middle'
  type: 'down' | 'up'
}
export interface KeyEvent {
  t: number
  /** Shown text such as "⌘ C" or "Ctrl C". Only shortcuts are stored, never typed text. */
  label: string
}
export interface TypingSpan {
  start: number
  end: number
}
export interface CursorTrack {
  samples: CursorSample[]
  clicks: ClickEvent[]
  keys: KeyEvent[]
  /** When the person was typing. No content. */
  typing: TypingSpan[]
}

export interface MediaTrackFile {
  file: string
  /** Seconds to add to the file's time to get recorded time */
  offset: number
  width?: number
  height?: number
}

export interface VideoClip {
  id: string
  /** Range of recorded time */
  start: number
  end: number
  speed: number
}

/** Ranges below are in recorded time, so that they survive cuts and speed changes. */
export interface ZoomRange {
  id: string
  start: number
  end: number
  /** 1 = none */
  scale: number
  mode: 'follow' | 'fixed'
  /** Centre for 'fixed', 0..1 of the source */
  x: number
  y: number
  auto: boolean
}
export type CameraLayout = 'overlay' | 'fullscreen' | 'split' | 'hidden'
export interface LayoutRange {
  id: string
  start: number
  end: number
  layout: CameraLayout
}
export interface MaskRange {
  id: string
  start: number
  end: number
  rect: Rect
  kind: 'blur' | 'highlight'
}

export type Background =
  | { type: 'gradient'; id: string }
  | { type: 'color'; color: string }
  | { type: 'image'; file: string; blur: number }
  | { type: 'none' }

export type AspectRatio = 'source' | '16:9' | '9:16' | '1:1' | '4:3' | '4:5'

export interface VideoStyle {
  aspect: AspectRatio
  background: Background
  /** 0..0.3 of the short side */
  padding: number
  /** 0..0.1 of the short side */
  radius: number
  /** 0..1 */
  shadow: number
  cursor: {
    visible: boolean
    size: number
    style: 'arrow' | 'touch' | 'dark'
    /** 0..1 */
    smoothing: number
    hideWhenIdle: boolean
    clickEffect: 'none' | 'ripple' | 'circle'
    clickSound: boolean
  }
  /** 0..1 */
  motionBlur: number
  zoomSpeed: 'slow' | 'medium' | 'fast'
  camera: {
    visible: boolean
    mirror: boolean
    shape: 'circle' | 'rounded' | 'square'
    /** 0..1 of the short side */
    size: number
    corner: 'tl' | 'tr' | 'bl' | 'br'
    shrinkOnZoom: boolean
  }
  keys: { visible: boolean }
  captions: { visible: boolean; size: number; position: 'top' | 'bottom' }
}

export interface AudioMix {
  micVolume: number
  systemVolume: number
  cleanMic: boolean
  music?: { file: string; volume: number }
}

export interface VideoProject {
  version: 1
  id: string
  title: string
  createdAt: string
  duration: number
  screen: MediaTrackFile & { width: number; height: number }
  camera?: MediaTrackFile
  mic?: MediaTrackFile
  system?: MediaTrackFile
  /** File name of the CursorTrack JSON */
  cursorFile?: string
  /** 0..1 of the source */
  crop: Rect
  clips: VideoClip[]
  zooms: ZoomRange[]
  layouts: LayoutRange[]
  masks: MaskRange[]
  style: VideoStyle
  audio: AudioMix
  transcript?: Transcript
}

export type VideoProjectListItem = Pick<VideoProject, 'id' | 'title' | 'createdAt' | 'duration'> & { thumbnail?: string }

export interface StylePreset {
  id: string
  name: string
  style: VideoStyle
}

export interface RecorderState {
  phase: 'idle' | 'countdown' | 'recording' | 'paused' | 'saving' | 'error'
  elapsed: number
  countdown?: number
  message?: string
  projectId?: string
}

// ---------- Screenshots ----------
export type ShotKind = 'area' | 'window' | 'screen'
export interface Shot {
  id: string
  /** The untouched picture, in the person's own folder */
  file: string
  name: string
  createdAt: string
  /** Physical pixels */
  width: number
  height: number
  /** Physical pixels per screen point where it was taken */
  scale: number
}
export type ShotListItem = Shot & { thumbnail: string; edited: boolean }
/** What the picker shows: the screen as it was when the shortcut was pressed */
export interface FrozenScreen {
  kind: ShotKind
  display: { id: string; bounds: Rect; scale: number }
  width: number
  height: number
  /** Four bytes per pixel: blue, green, red, unused */
  pixels: Uint8Array
  /** Front to back, in screen points. Empty when this system does not tell. */
  windows: { id: string; name: string; bounds: Rect }[]
  /** Only filled when `windows` is empty: to choose from a list */
  list: { id: string; name: string; thumbnail: string }[]
}
export type ShotPreview =
  | { phase: 'countdown'; left: number }
  | { phase: 'done'; id: string; thumbnail: string }
  | { phase: 'error'; message: string }

// ---------- Settings ----------
export interface Settings {
  onboarded: boolean
  theme: 'system' | 'light' | 'dark'
  launchAtLogin: boolean
  speechModel: string
  textModel: string
  /** 'auto' or an ISO code */
  language: string
  micId: string | null
  dictionary: string[]
  dictation: {
    /** Electron accelerator for tap to start, tap to stop */
    toggleShortcut: string
    /** Key held while speaking, by uiohook key name; null = off */
    holdKey: string | null
    style: DictationStyle
    /** App name (lower case, part of it is enough) -> style */
    appStyles: Record<string, DictationStyle>
    snippets: Snippet[]
    keepHistory: boolean
    useModel: boolean
    /** Language code: speak in one language, write in this one. null = off. Needs a text model. */
    translateTo: string | null
  }
  meetings: {
    detectCalls: boolean
    autoSummary: boolean
    /** The language chosen last for a translation */
    translateTo: string | null
    templateId: string
    templates: SummaryTemplate[]
    keepAudio: boolean
    myName: string
  }
  recorder: {
    shortcut: string
    fps: 30 | 60
    countdown: number
    presets: StylePreset[]
    defaultPresetId: string | null
  }
  /** The browser extension may talk to the app */
  extension: boolean
  screenshots: {
    /** Electron accelerators; empty = off */
    shortcuts: Record<ShotKind, string>
    /** null = Pictures/Sayreel */
    folder: string | null
    pointer: boolean
    /** Seconds; for the button and the tray. Shortcuts take the picture at once. */
    delay: number
  }
}

export type DeepPartial<T> = T extends unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T

/** What can live in a folder of the person's choice */
export type StorageName = 'models' | 'recordings'
export interface StorageArea {
  folder: string
  /** It is the folder the app chose itself */
  standard: boolean
  /** Bytes */
  used: number
  free: number | null
  /** Chosen, used after a restart */
  next: string | null
  nextFree: number | null
}

export interface ExtensionStatus {
  browsers: string[]
  connected: boolean
  problem?: string
}

export type PermissionName = 'microphone' | 'camera' | 'screen' | 'accessibility'
export type PermissionState = 'granted' | 'denied' | 'ask' | 'not-needed'
