import type { AudioMix, Settings, VideoStyle } from './types'

export const defaultStyle: VideoStyle = {
  aspect: '16:9',
  background: { type: 'gradient', id: 'dusk' },
  padding: 0.08,
  radius: 0.02,
  shadow: 0.6,
  cursor: { visible: true, size: 1.6, style: 'arrow', smoothing: 0.6, hideWhenIdle: true, clickEffect: 'ripple', clickSound: false },
  motionBlur: 0.4,
  zoomSpeed: 'medium',
  camera: { visible: true, mirror: true, shape: 'rounded', size: 0.24, corner: 'br', shrinkOnZoom: true },
  keys: { visible: false },
  captions: { visible: false, size: 1, position: 'bottom' }
}

export const defaultAudio: AudioMix = { micVolume: 1, systemVolume: 0.8, cleanMic: true }

export const defaultSettings: Settings = {
  onboarded: false,
  theme: 'system',
  launchAtLogin: false,
  speechModel: 'parakeet-v3',
  textModel: 'gemma4-e4b',
  language: 'auto',
  micId: null,
  dictionary: [],
  dictation: {
    toggleShortcut: 'CommandOrControl+Shift+Space',
    holdKey: null,
    style: 'clean',
    appStyles: { slack: 'casual', whatsapp: 'casual', messages: 'casual', mail: 'formal', outlook: 'formal' },
    snippets: [],
    keepHistory: true,
    useModel: false,
    translateTo: null
  },
  meetings: { detectCalls: true, autoSummary: true, translateTo: null, templateId: 'general', templates: [], keepAudio: true, myName: 'Me' },
  recorder: { shortcut: 'CommandOrControl+Shift+2', fps: 60, countdown: 3, presets: [], defaultPresetId: null },
  extension: false,
  screenshots: { shortcuts: { area: 'CommandOrControl+Shift+1', window: '', screen: '' }, folder: null, pointer: false, delay: 0 }
}
