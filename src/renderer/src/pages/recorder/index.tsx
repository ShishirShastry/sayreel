import { useCallback, useEffect, useRef, useState } from 'react'
import type { CaptureSource, PermissionName, PermissionState, RecorderState, RecordOptions, Rect } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, Field, Icon, Segmented, Switch, toast, toastError } from '@/ui'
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
  accessibility: 'Clicks and shortcuts can’t be seen without the Accessibility permission. You can still record, but there will be no automatic zooms on clicks.'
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
  const cameras = devices.filter((d) => d.kind === 'videoinput')
  const mics = devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
  const cameraError = useCamera(live && allowed('camera') ? choices.cameraId : null, camera, openAgain)
  const micError = useLevel(live && allowed('microphone') ? choices.micId : null, level, openAgain)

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

  return (
    <div className="rec">
      <header className="rec-head">
        <h1>Screen videos</h1>
        <Button onClick={() => void invoke('projects:importVideo').then((id) => { if (id) go(`editor/${id}`) }).catch(toastError)}><Icon name="upload" />Open a video</Button>
      </header>

      {state.phase === 'error' && state.message && <div className="rec-notice" role="alert"><Icon name="warning" /><span>{state.message}</span></div>}
      {state.phase === 'idle' && state.message && <div className="rec-notice" role="alert"><Icon name="warning" /><span>The last recording ended early, and what was recorded is kept. {state.message}</span></div>}
      {notice('screen')}

      <section className="card rec-setup" aria-label="New recording">
        <div className="rec-what">
          <div><Segmented<Kind> label="What to record" value={choices.kind} onChange={(kind) => choose({ kind })}
            options={wayland ? [['screen', 'Screen or window']] : [['screen', 'Screen'], ['window', 'Window'], ['area', 'Area']]} /></div>
          {choices.kind === 'area' && !wayland ? (
            <div className="rec-area">
              {region && picked?.thumbnail && (
                <div className="rec-area-shot"><img src={picked.thumbnail} alt="" />
                  <div style={{ left: `${region.rect.x * 100}%`, top: `${region.rect.y * 100}%`, width: `${region.rect.width * 100}%`, height: `${region.rect.height * 100}%` }} /></div>
              )}
              {!region && <p className="hint">Draw a rectangle over the part of the screen you want to show.</p>}
              <Button kind={region ? undefined : 'primary'} onClick={() => void pickArea().catch(toastError)}><Icon name="crop" />{region ? 'Change the area' : 'Choose an area'}</Button>
            </div>
          ) : (
            <div className="rec-sources">
              {shown.map((s) => (
                <button type="button" key={s.id} className={shown.length === 1 ? 'rec-source only' : 'rec-source'} aria-pressed={picked?.id === s.id} onClick={() => setSourceId(s.id)}>
                  <div className="rec-shot">{s.thumbnail ? <img src={s.thumbnail} alt="" /> : <Icon name={s.kind === 'window' ? 'window' : 'recorder'} size={28} />}</div>
                  <div className="rec-name">{s.icon && <img src={s.icon} alt="" />}<span title={s.name}>{s.name}</span></div>
                </button>
              ))}
            </div>
          )}
          {sources && !shown.length && choices.kind !== 'area' && <p className="hint">{choices.kind === 'window' ? 'No open windows were found. Open the one you want to record; minimised windows don’t show here.' : 'No screen was found.'}</p>}
          {wayland && <p className="hint">Your desktop uses Wayland, so you choose the screen or window in its own dialog. The pointer can’t be followed there, so there are no automatic zooms.</p>}
          {!wayland && permissions?.accessibility !== undefined && notice('accessibility')}
        </div>

        <div className="rec-options">
          <Field label="Camera">
            <select className="input" value={choices.cameraId ?? ''} onChange={(e) => choose({ cameraId: e.target.value || null })}>
              <option value="">No camera</option>
              {cameras.map((d, i) => <option key={d.deviceId || i} value={d.deviceId || 'default'}>{d.label || `Camera ${i + 1}`}</option>)}
              {choices.cameraId && !cameras.some((d) => d.deviceId === choices.cameraId) && <option value={choices.cameraId}>Camera not connected</option>}
            </select>
          </Field>
          {choices.cameraId && (allowed('camera') ? !cameraError && <video ref={camera} className="rec-camera" autoPlay muted playsInline /> : notice('camera'))}
          {cameraError && <small role="alert">{cameraError}</small>}
          <div className="field">
            <Field label="Microphone">
              <select className="input" value={choices.micId ?? ''} onChange={(e) => choose({ micId: e.target.value || null })}>
                <option value="">No microphone</option>
                <option value="default">System default</option>
                {mics.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}
                {choices.micId && choices.micId !== 'default' && !mics.some((d) => d.deviceId === choices.micId) && <option value={choices.micId}>Microphone not connected</option>}
              </select>
            </Field>
            {choices.micId && allowed('microphone') && <div className="rec-level" aria-hidden="true"><div ref={level} /></div>}
            {micError && <small role="alert">{micError}</small>}
          </div>
          {choices.micId && notice('microphone')}
          <div className="rec-line"><span>Computer sound</span><Switch label="Record the computer’s sound" checked={choices.systemAudio} onChange={(systemAudio) => choose({ systemAudio })} /></div>
          <div className="rec-line"><span>Smoothness</span><Segmented label="Frames per second" value={String(fps) as '30' | '60'} options={[['30', '30 fps'], ['60', '60 fps']]}
            onChange={(v) => { const n = Number(v) as 30 | 60; setFps(n); saveSetting({ fps: n }) }} /></div>
          <div className="rec-line"><span>Countdown</span><Segmented label="Countdown in seconds" value={String(countdown)} options={[['0', 'Off'], ['3', '3 s'], ['5', '5 s']]}
            onChange={(v) => { setCountdown(Number(v)); saveSetting({ countdown: Number(v) }) }} /></div>
          <Button kind="primary" className="rec-go" disabled={!ready || !idle} onClick={() => void record()}><Icon name="record" />Record</Button>
        </div>
      </section>

      <Library />
    </div>
  )
}
