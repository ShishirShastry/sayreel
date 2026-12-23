import { useCallback, useEffect, useRef, useState } from 'react'
import type { CaptureSource, PermissionName, PermissionState, RecorderState, RecordOptions, Rect } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { Button, Icon, Menu, Segmented, toast, toastError } from '@/ui'
import { useCamera, useDevices, useLevel, useVisible } from './devices'
import { Library } from './library'
import './recorder.css'

type Kind = 'screen' | 'window' | 'area'
interface Choices {
  kind: Kind
  micId: string | null
  cameraId: string | null
  systemAudio: boolean
}
const key = 'recorder-choices'
const readChoices = (): Choices => {
  const first: Choices = { kind: 'screen', micId: 'default', cameraId: null, systemAudio: true }
  try { return { ...first, ...(JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Choices>) } } catch { return first }
}
const permissionText: Record<PermissionName, string> = {
  screen: 'This app may not see your screen yet.',
  microphone: 'The microphone needs your permission.',
  camera: 'The camera needs your permission.',
  accessibility: 'Without the Accessibility permission there are no automatic zooms on clicks.'
}

export default function Page(_: { id?: string }) {
  const [choices, setChoices] = useState(readChoices)
  const [fps, setFps] = useState<30 | 60>(60)
  const [countdown, setCountdown] = useState(3)
  const [sources, setSources] = useState<CaptureSource[] | null>(null)
  const [sourceId, setSourceId] = useState<string | null>(null)
  const [region, setRegion] = useState<{ displayId: string; rect: Rect } | null>(null)
  const [state, setState] = useState<RecorderState>({ phase: 'idle', elapsed: 0 })
  const [permissions, setPermissions] = useState<Record<PermissionName, PermissionState> | null>(null)
  const [wayland, setWayland] = useState(false)
  const [starting, setStarting] = useState(false)
  const [opened, setOpened] = useState(0)
  const visible = useVisible()
  const devices = useDevices(opened)
  const camera = useRef<HTMLVideoElement>(null)
  const level = useRef<HTMLDivElement>(null)

  const choose = (patch: Partial<Choices>): void => setChoices((c) => {
    const next = { ...c, ...patch }
    localStorage.setItem(key, JSON.stringify(next))
    return next
  })
  const saveSetting = (recorder: { fps?: 30 | 60; countdown?: number }): void => void invoke('settings:set', { recorder }).catch(toastError)
  const checkPermissions = useCallback(() => void invoke('permissions:get').then(setPermissions).catch(() => {}), [])

  useEffect(() => {
    void invoke('settings:get').then(({ recorder }) => { setFps(recorder.fps); setCountdown(recorder.countdown) }).catch(toastError)
    void invoke('app:info').then((i) => setWayland(i.wayland)).catch(() => {})
    void invoke('recorder:state').then(setState).catch(toastError)
    checkPermissions()
    // People come back here from the system settings.
    window.addEventListener('focus', checkPermissions)
    const off = on('recorder:state', setState)
    return () => { off(); window.removeEventListener('focus', checkPermissions) }
  }, [checkPermissions])

  const idle = !starting && (state.phase === 'idle' || state.phase === 'error')
  const allowed = (name: PermissionName): boolean => !permissions || permissions[name] === 'granted' || permissions[name] === 'not-needed'
  const watching = idle && visible && (allowed('screen') || !!wayland)

  useEffect(() => {
    if (!watching) return
    let timer: ReturnType<typeof setTimeout>
    let over = false
    const load = (): void => void invoke('recorder:sources').then((s) => { if (!over) setSources(s) }).catch((e: unknown) => {
      if (!over) setSources((now) => { if (!now) toastError(e); return now ?? [] })
    }).finally(() => { if (!over) timer = setTimeout(load, 2500) })
    load()
    return () => { over = true; clearTimeout(timer) }
  }, [watching])

  const openAgain = useCallback(() => setOpened((n) => n + 1), [])
  const live = idle && visible
  // Opening this page must not open the microphone. The level shows once one was picked here.
  const [listening, setListening] = useState(false)
  const cameras = devices.filter((d) => d.kind === 'videoinput')
  const mics = devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
  const cameraError = useCamera(live && allowed('camera') ? choices.cameraId : null, camera, openAgain)
  const micError = useLevel(live && listening && allowed('microphone') ? choices.micId : null, level, openAgain)

  const screens = sources?.filter((s) => s.kind === 'screen') ?? []
  const shown = choices.kind === 'window' ? sources?.filter((s) => s.kind === 'window') ?? [] : screens
  const picked = choices.kind === 'area'
    ? screens.find((s) => s.displayId === region?.displayId) ?? null
    : shown.find((s) => s.id === sourceId) ?? (choices.kind === 'screen' ? shown[0] ?? null : null)
  const ready = !!picked && (choices.kind !== 'area' || !!region)

  const pickArea = async (): Promise<void> => {
    const answer = await invoke('recorder:pickRegion', region?.displayId)
    if (answer) setRegion(answer)
  }
  const record = async (): Promise<void> => {
    if (!picked) return
    const options: RecordOptions = {
      sourceId: picked.id, sourceKind: picked.kind, sourceName: picked.name, displayId: picked.displayId,
      region: choices.kind === 'area' ? region?.rect : undefined,
      micId: choices.micId, cameraId: choices.cameraId, systemAudio: choices.systemAudio, fps, countdown
    }
    // Lets go of the camera and microphone first
    setStarting(true)
    try { await invoke('recorder:start', options) } catch (e) { toastError(e) } finally { setStarting(false) }
  }
  const askPermission = async (name: PermissionName): Promise<void> => {
    try {
      const answer = await invoke('permissions:request', name)
      setPermissions((p) => p && { ...p, [name]: answer })
      if (name === 'screen' && answer !== 'granted') toast('After you allow it, macOS may ask to open the app again.')
      openAgain()
    } catch (e) { toastError(e) }
  }
  const notice = (name: PermissionName) => !allowed(name) && (
    <div className="rec-notice"><Icon name="lock" /><span>{permissionText[name]}</span><Button onClick={() => void askPermission(name)}>Allow</Button></div>
  )

  const known = (list: MediaDeviceInfo[], id: string | null): boolean => !id || id === 'default' || list.some((d) => d.deviceId === id)
  const off = (name: string): string => `tog${name ? '' : ' off'}`
  const count = (n: number): void => { setCountdown(n); saveSetting({ countdown: n }) }
  const smooth = (n: 30 | 60): void => { setFps(n); saveSetting({ fps: n }) }
  const problems = [state.phase === 'error' && state.message, state.phase === 'idle' && state.message && `The last recording ended early, and what was recorded is kept. ${state.message}`,
    cameraError && `Camera: ${cameraError}`, micError && `Microphone: ${micError}`].filter((m): m is string => !!m)

  return (
    <div className="rec">
      <section className="rec-new" aria-label="New recording">
        <header className="rec-head">
          <h1>Record the screen</h1>
          <Segmented<Kind> label="What to record" value={wayland ? 'screen' : choices.kind} onChange={(kind) => choose({ kind })}
            options={wayland ? [['screen', 'Screen or window']] : [['screen', 'Screen'], ['window', 'Window'], ['area', 'Area']]} />
        </header>

        {notice('screen')}
        {problems.map((text) => <div key={text} className="rec-notice" role="alert"><Icon name="warning" /><span>{text}</span></div>)}

        <div className="rec-stage">
          {choices.kind === 'area' && !wayland ? (
            region && picked?.thumbnail ? (
              <button type="button" className="rec-source only" onClick={() => void pickArea().catch(toastError)}>
                <div className="rec-shot rec-area-shot"><div><img src={picked.thumbnail} alt="" /><i style={{ left: `${region.rect.x * 100}%`, top: `${region.rect.y * 100}%`, width: `${region.rect.width * 100}%`, height: `${region.rect.height * 100}%` }} /></div></div>
                <div className="rec-name"><Icon name="crop" size={16} /><span>Change the area</span></div>
              </button>
            ) : (
              <button type="button" className="rec-draw" onClick={() => void pickArea().catch(toastError)}><Icon name="crop" size={28} /><strong>Choose an area</strong><span>Draw a rectangle over what you want to show.</span></button>
            )
          ) : shown.length > 0 && (
            <div className={shown.length > 1 ? 'rec-sources' : 'rec-sources one'}>
              {shown.map((s) => (
                <button type="button" key={s.id} className={shown.length === 1 ? 'rec-source only' : 'rec-source'} aria-pressed={picked?.id === s.id} onClick={() => setSourceId(s.id)}>
                  <div className="rec-shot">{s.thumbnail ? <img src={s.thumbnail} alt="" /> : <Icon name={s.kind === 'window' ? 'window' : 'recorder'} size={28} />}</div>
                  <div className="rec-name">{s.icon && <img src={s.icon} alt="" />}<span title={s.name}>{s.name}</span></div>
                </button>
              ))}
            </div>
          )}
          {sources && !shown.length && choices.kind !== 'area' && <p className="hint">{choices.kind === 'window' ? 'No open windows were found. Open the one you want to record; minimised windows don’t show here.' : 'No screen was found.'}</p>}
        </div>

        <div className="rec-dock">
          {choices.cameraId && allowed('camera') && !cameraError && <video ref={camera} className="rec-camera" autoPlay muted playsInline aria-label="Your camera" />}
          <Menu align="start" label={choices.cameraId ? 'Camera: on' : 'Camera: off'} buttonClass={off(choices.cameraId ?? '')} button={<Icon name="camera" size={20} />} items={[
            { label: 'No camera', checked: !choices.cameraId, onSelect: () => choose({ cameraId: null }) },
            ...cameras.map((d, i) => ({ label: d.label || `Camera ${i + 1}`, checked: choices.cameraId === (d.deviceId || 'default'), onSelect: () => choose({ cameraId: d.deviceId || 'default' }) })),
            ...(known(cameras, choices.cameraId) ? [] : [{ label: 'Camera not connected', checked: true, onSelect: () => {} }])
          ]} />
          <Menu align="start" label={choices.micId ? 'Microphone: on' : 'Microphone: off'} buttonClass={off(choices.micId ?? '')} button={<><Icon name="dictation" size={20} /><span className="rec-level" aria-hidden="true"><div ref={level} /></span></>} items={[
            { label: 'No microphone', checked: !choices.micId, onSelect: () => choose({ micId: null }) },
            { label: 'Same as the system', checked: choices.micId === 'default', onSelect: () => { setListening(true); choose({ micId: 'default' }) } },
            ...mics.map((d, i) => ({ label: d.label || `Microphone ${i + 1}`, checked: choices.micId === d.deviceId, onSelect: () => { setListening(true); choose({ micId: d.deviceId }) } })),
            ...(known(mics, choices.micId) ? [] : [{ label: 'Microphone not connected', checked: true, onSelect: () => {} }])
          ]} />
          <button type="button" className={off(choices.systemAudio ? 'on' : '')} aria-pressed={choices.systemAudio} aria-label="Computer sound" title={choices.systemAudio ? 'Computer sound: on' : 'Computer sound: off'} onClick={() => choose({ systemAudio: !choices.systemAudio })}><Icon name="speaker" size={20} /></button>
          <Menu align="start" label={countdown ? `Countdown: ${countdown} seconds` : 'Countdown: off'} buttonClass={off(countdown ? 'on' : '')} button={<><Icon name="clock" size={20} />{countdown > 0 && <span>{countdown}</span>}</>} items={
            [0, 3, 5, 10].map((n) => ({ label: n ? `${n} seconds` : 'No countdown', checked: countdown === n, onSelect: () => count(n) }))} />
          <Menu align="start" label="More" buttonClass="tog" items={[
            { label: '60 fps, smoother', checked: fps === 60, onSelect: () => smooth(60) },
            { label: '30 fps, smaller files', checked: fps === 30, onSelect: () => smooth(30) }
          ]} />
          <Button kind="primary" className="rec-go" disabled={!ready || !idle} onClick={() => void record()}><Icon name="record" />Record</Button>
        </div>
        {choices.cameraId && notice('camera')}
        {choices.micId && notice('microphone')}
        {!wayland && notice('accessibility')}
        {wayland && <p className="hint">Your desktop asks which screen or window to share when you start. The pointer can’t be followed there, so there are no automatic zooms.</p>}
      </section>

      <Library />
    </div>
  )
}
