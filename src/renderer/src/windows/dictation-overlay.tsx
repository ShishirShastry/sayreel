import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DictationState, Settings } from '@shared/types'
import { invoke, on } from '@/lib/api'
import './dictation-overlay.css'

// Runs on the audio thread. Sends pieces of 50 ms; "flush" sends the rest and answers.
const worklet = `registerProcessor('dictation-mic', class extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(800)
    this.length = 0
    this.port.onmessage = () => { this.send(); this.port.postMessage('flushed') }
  }
  send() {
    if (this.length) this.port.postMessage(this.buffer.slice(0, this.length))
    this.length = 0
  }
  process([input]) {
    const from = input[0]
    if (from) for (let i = 0; i < from.length; i++) {
      this.buffer[this.length++] = from[i]
      if (this.length === this.buffer.length) this.send()
    }
    return true
  }
})`
/** People press stop on the last syllable; listening goes on for a moment. */
const TAIL = 280

/** Bars of the waveform; one is 50 ms */
const quiet: number[] = Array.from({ length: 18 }, () => 0)

interface Mic { close: () => Promise<void> }

function micMessage(error: unknown): string {
  const name = (error as DOMException)?.name
  if (name === 'NotAllowedError') return 'The microphone is not allowed. Turn it on in your system settings.'
  if (name === 'NotFoundError') return 'No microphone was found. Connect one and try again.'
  if (name === 'NotReadableError') return 'The microphone could not be opened. Another app may be using it.'
  return `The microphone could not be opened. ${error instanceof Error ? error.message : ''}`.trim()
}

/** `ended` is called once if the microphone goes away by itself. */
async function openMic(micId: string | null, onLevel: (level: number) => void, ended: () => void): Promise<Mic> {
  const audio = { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...audio, ...(micId ? { deviceId: { exact: micId } } : {}) } }).catch((error: DOMException) => {
    // The chosen microphone is not connected: any other one is better than none.
    if (micId && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')) return navigator.mediaDevices.getUserMedia({ audio })
    throw error
  })
  const context = new AudioContext({ sampleRate: 16000 })
  const release = async (): Promise<void> => {
    for (const track of stream.getTracks()) track.stop()
    if (context.state !== 'closed') await context.close()
  }
  try {
    const url = URL.createObjectURL(new Blob([worklet], { type: 'text/javascript' }))
    await context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url))
    const node = new AudioWorkletNode(context, 'dictation-mic', { numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' })
    let flushed = (): void => {}
    node.port.onmessage = ({ data }: MessageEvent<Float32Array | 'flushed'>) => {
      if (data === 'flushed') return flushed()
      let sum = 0
      for (const v of data) sum += v * v
      onLevel(Math.min(1, Math.sqrt(sum / data.length) * 7))
      void invoke('dictation:audio', data)
    }
    context.createMediaStreamSource(stream).connect(node)
    // The output is silent; being connected keeps the node running.
    node.connect(context.destination)
    await context.resume()
    stream.getAudioTracks()[0].onended = ended
    return {
      close: async () => {
        await new Promise((r) => setTimeout(r, TAIL))
        const done = new Promise<void>((r) => { flushed = r })
        node.port.postMessage('flush')
        await Promise.race([done, new Promise((r) => setTimeout(r, 500))])
        await release()
      }
    }
  } catch (error) {
    await release()
    throw error
  }
}

const icon = (path: string) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
)

export default function Overlay() {
  const [state, setState] = useState<DictationState>({ phase: 'idle' })
  const [levels, setLevels] = useState(quiet)
  const [hearing, setHearing] = useState(false)
  const [long, setLong] = useState(false)
  const text = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let queue: Promise<void> = Promise.resolve()
    let wanted = false
    let mic: Mic | undefined
    // Every opening is answered by exactly one audioDone, after its last piece of audio.
    let owed = false
    const answer = (error?: string): void => {
      if (!owed) return
      owed = false
      setHearing(false)
      setLevels(quiet)
      void invoke('dictation:audioDone', error)
    }
    const set = ({ open, micId }: { open: boolean; micId: string | null }): void => {
      if (open === wanted) return
      wanted = open
      queue = queue.then(async () => {
        if (!open) {
          const closing = mic
          mic = undefined
          await closing?.close().catch(console.error)
          return answer()
        }
        owed = true
        try {
          mic = await openMic(micId, (level) => {
            setHearing(true)
            setLevels((l) => [...l.slice(1), level])
          }, () => {
            const lost = mic
            mic = undefined
            wanted = false
            queue = queue.then(async () => { await lost?.close().catch(console.error); answer('The microphone was disconnected.') })
          })
        } catch (error) {
          console.error(error)
          wanted = false
          answer(micMessage(error))
        }
      })
    }
    const theme = (s: Settings): void => {
      const dark = s.theme === 'dark' || (s.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    }
    let settings: Settings | undefined
    const retheme = (): void => { if (settings) theme(settings) }
    const media = matchMedia('(prefers-color-scheme: dark)')
    media.addEventListener('change', retheme)
    const off = [
      on('dictation:state', setState),
      on('dictation:mic', set),
      on('settings:changed', (s) => { settings = s; retheme() })
    ]
    void invoke('settings:get').then((s) => { settings = s; retheme() })
    void invoke('dictation:overlayReady').then((now) => { setState(now.state); set(now.mic) })
    return () => { media.removeEventListener('change', retheme); off.forEach((f) => f()) }
  }, [])

  useLayoutEffect(() => {
    const e = text.current
    if (e) setLong((e.firstElementChild?.scrollWidth ?? 0) > e.clientWidth)
  }, [state])

  const { phase, message } = state
  if (phase === 'idle') return null
  const shown = message ?? (phase === 'done' ? 'Done' : state.text || (phase === 'working' ? 'Writing' : hearing ? 'Listening' : 'Opening the microphone'))
  const live = phase === 'listening' || phase === 'working'
  return (
    <div className="dict-wrap">
      <div className={`dict-pill ${phase}`}>
        {phase === 'listening' && (
          <div className={`dict-bars ${hearing ? '' : 'waiting'}`} aria-hidden="true">{levels.map((l, i) => <i key={i} style={{ height: 3 + l * 19 }} />)}</div>
        )}
        {phase === 'working' && <div className="dict-mark"><div className="dict-spin" /></div>}
        {phase === 'done' && <div className="dict-mark">{icon('M3 8.5l3.5 3.5L13 4.5')}</div>}
        {phase === 'error' && <div className="dict-mark error">{icon('M8 3v6M8 12.5v.01')}</div>}
        <div ref={text} role="status" className={`dict-text ${message ? 'message' : ''} ${live && long ? 'long' : 'short'} ${live && state.text ? '' : 'quiet'}`}
          style={live && long ? { justifyContent: 'flex-end' } : undefined}>
          <span>{shown}</span>
        </div>
        <div className="dict-buttons">
          {live && <button type="button" aria-label="Cancel" title="Cancel (Esc)" onClick={() => void invoke('dictation:cancel')}>{icon('M4 4l8 8M12 4l-8 8')}</button>}
          {phase === 'listening' && <button type="button" className="stop" aria-label="Stop and insert" title="Stop and insert" onClick={() => void invoke('dictation:stop')}><i className="square" /></button>}
        </div>
      </div>
    </div>
  )
}
