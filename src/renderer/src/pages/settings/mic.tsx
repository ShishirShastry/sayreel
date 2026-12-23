import { useEffect, useRef, useState } from 'react'
import { Button, Row, toast } from '@/ui'
import { invoke } from '@/lib/api'
import { save, useApp } from './state'

const codes = ['en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'cs', 'sk', 'sl', 'hr', 'hu', 'ro', 'bg', 'el', 'da', 'sv', 'no', 'fi', 'et', 'lv', 'lt', 'uk', 'ru', 'tr', 'ar', 'he', 'hi', 'bn', 'gu', 'kn', 'ml', 'mr', 'pa', 'ta', 'te', 'ur', 'fa', 'id', 'ms', 'tl', 'sw', 'ca', 'vi', 'th', 'ja', 'ko', 'zh']
const names = new Intl.DisplayNames('en', { type: 'language' })
export const languages = codes.map((c) => [c, names.of(c) ?? c] as const).sort((a, b) => a[1].localeCompare(b[1]))

export function Mic() {
  const settings = useApp((s) => s.settings)
  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [testing, setTesting] = useState(false)
  const bar = useRef<HTMLDivElement>(null)
  const micId = settings?.micId ?? null

  useEffect(() => {
    const read = async (): Promise<void> => {
      // On a Mac even the list of microphones makes the system ask. That waits until one is used.
      if ((await invoke('permissions:get')).microphone === 'ask') return
      const all = await navigator.mediaDevices.enumerateDevices()
      setMics(all.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications'))
    }
    void read()
    navigator.mediaDevices.addEventListener('devicechange', read)
    return () => navigator.mediaDevices.removeEventListener('devicechange', read)
  }, [testing])

  useEffect(() => {
    if (!testing) return
    let stream: MediaStream | undefined
    let frame = 0
    let over = false
    const audio = new AudioContext()
    navigator.mediaDevices.getUserMedia({ audio: micId ? { deviceId: { exact: micId } } : true }).then((s) => {
      stream = s
      if (over) return s.getTracks().forEach((t) => t.stop())
      const meter = audio.createAnalyser()
      meter.fftSize = 1024
      audio.createMediaStreamSource(s).connect(meter)
      const data = new Float32Array(meter.fftSize)
      const draw = (): void => {
        meter.getFloatTimeDomainData(data)
        const level = Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length)
        // -60 dB to 0 dB over the whole bar
        if (bar.current) bar.current.style.transform = `scaleX(${Math.max(0, Math.min(1, 1 + (20 * Math.log10(level + 1e-6)) / 60))})`
        frame = requestAnimationFrame(draw)
      }
      draw()
    }).catch(() => {
      if (over) return
      toast('This microphone can’t be opened. Check that it is plugged in and allowed in the system settings.', { kind: 'error' })
      setTesting(false)
    })
    return () => {
      over = true
      cancelAnimationFrame(frame)
      stream?.getTracks().forEach((t) => t.stop())
      void audio.close()
    }
  }, [testing, micId])

  if (!settings) return null
  const lost = micId && mics.length > 0 && !mics.some((m) => m.deviceId === micId)
  return (
    <div className="rows">
      <Row title="Microphone" hint={lost ? 'The chosen microphone is not connected.' : testing ? 'Say something. The bar should move.' : undefined}>
        {testing && <div className="level" aria-hidden="true"><div ref={bar} /></div>}
        <select className="input" aria-label="Microphone" value={micId ?? ''} onChange={(e) => void save({ micId: e.target.value || null })}>
          <option value="">Same as the system</option>
          {mics.map((m, i) => <option key={m.deviceId} value={m.deviceId}>{m.label || `Microphone ${i + 1}`}</option>)}
          {lost && <option value={micId}>Not connected</option>}
        </select>
        <Button kind="quiet" aria-label={testing ? 'Stop the test' : 'Test the microphone'} onClick={() => setTesting(!testing)}>{testing ? 'Stop' : 'Test'}</Button>
      </Row>
      <Row title="Language you speak" hint="Choose one if text comes out in the wrong language.">
        <select className="input" aria-label="Language you speak" value={settings.language} onChange={(e) => void save({ language: e.target.value })}>
          <option value="auto">Detect it</option>
          {languages.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
        </select>
      </Row>
    </div>
  )
}
