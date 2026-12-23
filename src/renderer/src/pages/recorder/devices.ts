import { useEffect, useRef, useState, type RefObject } from 'react'
import { useSyncExternalStore } from 'react'

const onVisible = (fn: () => void): (() => void) => {
  document.addEventListener('visibilitychange', fn)
  return () => document.removeEventListener('visibilitychange', fn)
}
export const useVisible = (): boolean => useSyncExternalStore(onVisible, () => document.visibilityState === 'visible')

/** Microphones and cameras. Names are empty until the person allows their use, so ask again when that changes. */
export function useDevices(again: unknown): MediaDeviceInfo[] {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  useEffect(() => {
    let live = true
    const load = (): void => void navigator.mediaDevices.enumerateDevices().then((d) => { if (live) setDevices(d) }).catch(() => {})
    load()
    navigator.mediaDevices.addEventListener('devicechange', load)
    return () => { live = false; navigator.mediaDevices.removeEventListener('devicechange', load) }
  }, [again])
  return devices
}

const problem = (e: unknown): string => {
  const name = e instanceof Error ? e.name : ''
  return name === 'NotAllowedError' ? 'Its use is not allowed. Change that in your system settings.'
    : name === 'NotReadableError' ? 'Another app is using it. Close that app and choose it again.'
    : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'It is not connected. Choose another one.' : 'It could not be opened.'
}

/** Opens a stream while `id` is set and gives it to `use`, which returns its clean-up. */
function useStream(id: string | null, constraints: (id: string) => MediaStreamConstraints, use: (s: MediaStream) => () => void, onOpen: () => void): string | null {
  const [error, setError] = useState<string | null>(null)
  const latest = useRef({ constraints, use, onOpen })
  latest.current = { constraints, use, onOpen }
  useEffect(() => {
    setError(null)
    if (!id) return
    let over = false
    let stream: MediaStream | undefined
    let clean = (): void => {}
    navigator.mediaDevices.getUserMedia(latest.current.constraints(id)).then((s) => {
      stream = s
      if (over) return s.getTracks().forEach((t) => t.stop())
      clean = latest.current.use(s)
      latest.current.onOpen()
    }).catch((e: unknown) => { if (!over) setError(problem(e)) })
    return () => {
      over = true
      clean()
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [id])
  return error
}

export const useCamera = (id: string | null, video: RefObject<HTMLVideoElement | null>, onOpen: () => void): string | null =>
  useStream(id, (deviceId) => ({ video: { deviceId: { exact: deviceId }, width: { ideal: 640 } } }), (stream) => {
    const element = video.current
    if (element) element.srcObject = stream
    return () => { if (element) element.srcObject = null }
  }, onOpen)

/** Moves the level bar without drawing the page again */
export const useLevel = (id: string | null, bar: RefObject<HTMLDivElement | null>, onOpen: () => void): string | null =>
  useStream(id, (deviceId) => ({ audio: deviceId === 'default' ? true : { deviceId: { exact: deviceId } } }), (stream) => {
    const context = new AudioContext()
    const meter = context.createAnalyser()
    meter.fftSize = 1024
    context.createMediaStreamSource(stream).connect(meter)
    const data = new Float32Array(meter.fftSize)
    let shown = 0
    let frame = 0
    const draw = (): void => {
      meter.getFloatTimeDomainData(data)
      const loudness = Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length)
      // -55 dB to -5 dB
      const level = Math.min(1, Math.max(0, (20 * Math.log10(loudness + 1e-6) + 55) / 50))
      shown = Math.max(level, shown * 0.92)
      if (bar.current) bar.current.style.transform = `scaleX(${shown.toFixed(3)})`
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => {
      cancelAnimationFrame(frame)
      if (bar.current) bar.current.style.transform = 'scaleX(0)'
      void context.close()
    }
  }, onOpen)
