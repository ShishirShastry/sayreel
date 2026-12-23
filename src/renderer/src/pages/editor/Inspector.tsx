import { useEffect, useState, type ReactNode } from 'react'
import type { AspectRatio, CameraLayout, Settings, VideoStyle } from '@shared/types'
import { defaultStyle } from '@shared/defaults'
import { mediaUrl } from '@shared/api'
import { invoke, on } from '@/lib/api'
import { Button, Icon, Menu, Segmented, Slider, Switch, toast, toastError, type IconName } from '@/ui'
import { autoZooms, gradients } from '@/video/engine'
import * as A from './actions'
import { lengthOf, newId, setSpeed } from './edit'
import { edit, editItem, editStyle, get, set, useEditor, useProject, type Tab } from './store'
import { layoutNames } from './Timeline'
import { TranscriptTab } from './TranscriptTab'
import { saveCaptions } from './exporting'

const tabs: [Tab, string, IconName][] = [
  ['look', 'Look', 'sparkle'], ['shape', 'Shape', 'crop'], ['cursor', 'Cursor', 'edit'], ['camera', 'Camera', 'camera'], ['zoom', 'Zoom', 'zoomIn'],
  ['sound', 'Sound', 'speaker'], ['captions', 'Captions', 'window'], ['transcript', 'Words', 'meetings']
]

export function Inspector() {
  const { tab, selection } = useEditor()
  const Panel = { look: Look, shape: Shape, cursor: Cursor, camera: Camera, zoom: Zoom, sound: Sound, captions: Captions, transcript: TranscriptTab }[tab]
  // The words stay in place while one works on the timeline.
  const showSelection = selection && tab !== 'transcript'
  return (
    <aside className="inspector" aria-label="Settings of the video">
      <div className={`panel ${tab === 'transcript' ? 'words' : ''}`} key={showSelection ? `${selection.type} ${selection.id}` : tab}>
        {showSelection ? <Selected /> : <Panel />}
      </div>
      <div className="rail" role="tablist" aria-orientation="vertical" aria-label="Settings" onKeyDown={(e) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
        if (!step) return
        e.preventDefault()
        const all = [...e.currentTarget.querySelectorAll('button')]
        all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length].focus()
      }}>
        {tabs.map(([id, name, icon]) => (
          <button type="button" role="tab" key={id} aria-label={name} title={name} aria-selected={!showSelection && tab === id} onClick={() => set({ tab: id, selection: null })}>{id === 'cursor' ? <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" aria-hidden="true"><path d="M6 4l12.500 7.500-5.700 1.200-3 5.300z" /></svg> : <Icon name={icon} size={20} />}</button>
        ))}
      </div>
    </aside>
  )
}

const Section = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => (
  <section className="sect"><header><h3>{title}</h3>{action}</header>{children}</section>
)
const percent = (v: number): string => `${Math.round(v * 100)}%`
const Amount = ({ label, value, min, max, step, text = percent, onChange }: { label: string; value: number; min?: number; max?: number; step?: number; text?: (v: number) => string; onChange: (v: number, key: string) => void }) => (
  <div className="amount"><span>{label}</span><output>{text(value)}</output><Slider label={label} {...{ value, min, max, step }} onChange={(v) => onChange(v, `amount ${label}`)} /></div>
)
const Toggle = ({ label, value, onChange, hint }: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) => (
  <label className="toggle"><span>{label}{hint && <small>{hint}</small>}</span><Switch label={label} checked={value} onChange={onChange} /></label>
)
const Choice = <T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) => (
  <div className="choice"><span>{label}</span><Segmented label={label} {...{ value, options, onChange }} /></div>
)

// ---------- what is selected on the timeline ----------
function Selected() {
  const p = useProject()
  const s = useEditor((x) => x.selection)!
  const done = <Button kind="quiet" icon aria-label="Close" title="Close" onClick={() => A.select(null)}><Icon name="close" size={16} /></Button>
  const remove = (what: string) => <Button kind="danger" onClick={A.deleteSelected}><Icon name="trash" size={16} />Delete {what}</Button>

  if (s.type === 'clip') {
    const clip = p.clips.find((c) => c.id === s.id)
    if (!clip) return null
    const speed = (v: number, key?: string): void => edit((q) => ({ ...q, clips: setSpeed(q.clips, clip.id, v) }), key)
    return (
      <Section title="Clip" action={done}>
        <p className="hint">Plays for {lengthOf(clip).toFixed(1)} s.</p>
        <Amount label="Speed" value={clip.speed} min={0.5} max={8} step={0.25} text={(v) => `${Number(v.toFixed(2))}×`} onChange={speed} />
        <div className="chips">{[0.5, 1, 1.5, 2, 3, 4, 8].map((v) => <button type="button" key={v} aria-pressed={clip.speed === v} onClick={() => speed(v)}>{v}×</button>)}</div>
        <div className="actions"><Button onClick={A.splitHere}><Icon name="scissors" size={16} />Split</Button>{remove('clip')}</div>
      </Section>
    )
  }
  if (s.type === 'zoom') {
    const zoom = p.zooms.find((z) => z.id === s.id)
    if (!zoom) return null
    return (
      <Section title="Zoom" action={done}>
        <Amount label="How close" value={zoom.scale} min={1.1} max={5} step={0.1} text={(v) => `${v.toFixed(1)}×`} onChange={(scale, key) => editItem('zoom', zoom.id, { scale, auto: false }, key)} />
        <Choice label="Looks at" value={zoom.mode} options={[['follow', 'The cursor'], ['fixed', 'One place']]} onChange={(mode) => {
          editItem('zoom', zoom.id, { mode, auto: false })
          set({ tool: mode === 'fixed' ? { kind: 'point', id: zoom.id } : null })
        }} />
        {zoom.mode === 'fixed' && <Button onClick={() => set({ tool: { kind: 'point', id: zoom.id } })}>Pick the place</Button>}
        <div className="actions"><Button onClick={() => A.copyZoom()}><Icon name="copy" size={16} />Copy</Button>{remove('zoom')}</div>
      </Section>
    )
  }
  if (s.type === 'layout') {
    const item = p.layouts.find((l) => l.id === s.id)
    if (!item) return null
    return (
      <Section title="Camera during this part" action={done}>
        <div className="options">
          {(Object.keys(layoutNames) as CameraLayout[]).map((l) => <button type="button" key={l} aria-pressed={item.layout === l} onClick={() => editItem('layout', item.id, { layout: l })}>{layoutNames[l]}</button>)}
        </div>
        <div className="actions">{remove('change')}</div>
      </Section>
    )
  }
  const mask = p.masks.find((m) => m.id === s.id)
  if (!mask) return null
  return (
    <Section title="Mask" action={done}>
      <Choice label="Kind" value={mask.kind} options={[['blur', 'Blur'], ['highlight', 'Highlight']]} onChange={(kind) => editItem('mask', mask.id, { kind })} />
      <p className="hint">{mask.kind === 'blur' ? 'Makes the part unreadable.' : 'Darkens everything around the part.'}</p>
      <div className="actions"><Button onClick={() => set({ tool: { kind: 'mask', id: mask.id } })}><Icon name="crop" size={16} />Draw again</Button>{remove('mask')}</div>
    </Section>
  )
}

// ---------- tabs ----------
const colors = ['#f6f5f2', '#1d1c1a', '#c8371f', '#e0a43c', '#23703f', '#28587b', '#5b4a86', '#b9a48c']
function Look() {
  const p = useProject()
  const s = p.style
  const bg = s.background
  const pickImage = (): void => void invoke('projects:addFile', p.id, 'image').then((file) => { if (file) editStyle({ background: { type: 'image', file, blur: 0 } }) }).catch(toastError)
  return (
    <>
      <Section title="Background">
        <Segmented label="Background" value={bg.type} options={[['gradient', 'Gradient'], ['color', 'Colour'], ['image', 'Picture'], ['none', 'None']]} onChange={(type) => {
          if (type === bg.type) return
          if (type === 'image') pickImage()
          else editStyle({ background: type === 'gradient' ? { type, id: gradients[0].id } : type === 'color' ? { type, color: colors[0] } : { type } })
        }} />
        {bg.type === 'gradient' && <div className="swatches">{gradients.map((g) => <button type="button" key={g.id} title={g.name} aria-label={g.name} aria-pressed={bg.id === g.id} style={{ background: g.css }} onClick={() => editStyle({ background: { type: 'gradient', id: g.id } })} />)}</div>}
        {bg.type === 'color' && (
          <div className="swatches">
            {colors.map((color) => <button type="button" key={color} aria-label={color} aria-pressed={bg.color === color} style={{ background: color }} onClick={() => editStyle({ background: { type: 'color', color } })} />)}
            <label className="own-color" title="Another colour"><input type="color" aria-label="Another colour" value={bg.color} onChange={(e) => editStyle({ background: { type: 'color', color: e.target.value } }, 'color')} /></label>
          </div>
        )}
        {bg.type === 'image' && (
          <>
            <button type="button" className="picture" aria-label="Choose another picture" title="Choose another picture" onClick={pickImage}><img alt="" src={mediaUrl('projects', p.id, bg.file)} /></button>
            <Amount label="Blur" value={bg.blur} onChange={(blur, key) => editStyle({ background: { ...bg, blur } }, key)} />
          </>
        )}
      </Section>
      <div className="sect">
        <Amount label="Padding" value={s.padding} max={0.3} step={0.005} onChange={(padding, key) => editStyle({ padding }, key)} />
        <Amount label="Corners" value={s.radius} max={0.1} step={0.002} text={(v) => percent(v * 10)} onChange={(radius, key) => editStyle({ radius }, key)} />
      </div>
      <details className="more">
        <summary>More</summary>
        <Section title="Shadow"><Amount label="Strength" value={s.shadow} onChange={(shadow, key) => editStyle({ shadow }, key)} /></Section>
        <Presets />
      </details>
    </>
  )
}

function Shape() {
  const { aspect } = useProject().style
  return (
    <Section title="Shape">
      <div className="chips">
        {(['source', '16:9', '9:16', '1:1', '4:3', '4:5'] as AspectRatio[]).map((a) => <button type="button" key={a} aria-pressed={aspect === a} onClick={() => editStyle({ aspect: a })}>{a === 'source' ? 'As recorded' : a}</button>)}
      </div>
      <Button onClick={() => set({ tool: { kind: 'crop' }, selection: null })}><Icon name="crop" size={16} />Crop</Button>
    </Section>
  )
}

function Presets() {
  const style = useProject().style
  const [recorder, setRecorder] = useState<Settings['recorder'] | null>(null)
  const [name, setName] = useState<string | null>(null)
  useEffect(() => {
    void invoke('settings:get').then((s) => setRecorder(s.recorder)).catch(toastError)
    return on('settings:changed', (s) => setRecorder(s.recorder))
  }, [])
  const store = (patch: Partial<Settings['recorder']>): void => void invoke('settings:set', { recorder: patch }).then((s) => setRecorder(s.recorder)).catch(toastError)
  if (!recorder) return null
  const { presets, defaultPresetId } = recorder
  const apply = (next: VideoStyle): void => editStyle(next)
  const save = (): void => {
    const title = name?.trim()
    if (!title) return
    // A picture belongs to one video only, so a preset can't take it along.
    const background = style.background.type === 'image' ? defaultStyle.background : style.background
    store({ presets: [...presets.filter((p) => p.name !== title), { id: newId(), name: title, style: { ...style, background } }] })
    setName(null)
    toast(style.background.type === 'image' ? 'Preset saved, without the background picture.' : 'Preset saved.', { kind: 'ok' })
  }
  return (
    <Section title="Presets" action={name === null && <Button kind="quiet" onClick={() => setName('')}><Icon name="plus" size={16} />Save this look</Button>}>
      {name !== null && (
        <form className="preset-form" onSubmit={(e) => { e.preventDefault(); save() }}>
          <input className="input" autoFocus aria-label="Name of the preset" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setName(null) }} />
          <Button kind="primary" type="submit" disabled={!name.trim()}>Save</Button>
        </form>
      )}
      <ul className="presets">
        <li><button type="button" onClick={() => apply(defaultStyle)}>Standard</button>{!defaultPresetId && <small>For new videos</small>}</li>
        {presets.map((preset) => (
          <li key={preset.id}>
            <button type="button" onClick={() => apply(preset.style)}>{preset.name}</button>
            {defaultPresetId === preset.id && <small>For new videos</small>}
            <Menu label={`More for ${preset.name}`} items={[
              defaultPresetId === preset.id
                ? { label: 'Stop using for new videos', onSelect: () => store({ defaultPresetId: null }) }
                : { label: 'Use for new videos', icon: 'star', onSelect: () => store({ defaultPresetId: preset.id }) },
              { label: 'Delete', icon: 'trash', danger: true, onSelect: () => store({ presets: presets.filter((x) => x.id !== preset.id), ...(defaultPresetId === preset.id ? { defaultPresetId: null } : {}) }) }
            ]} />
          </li>
        ))}
      </ul>
    </Section>
  )
}

function Cursor() {
  const { style: s } = useProject()
  const track = useEditor((x) => x.cursor)
  const c = s.cursor
  const change = (patch: Partial<VideoStyle['cursor']>, key?: string): void => editStyle({ cursor: { ...get().history!.now.style.cursor, ...patch } }, key)
  return (
    <>
      <Section title="Cursor">
        {!track.samples.length && <p className="hint">This video has no recorded cursor, so these have no effect.</p>}
        <Toggle label="Show the cursor" value={c.visible} onChange={(visible) => change({ visible })} />
        <Choice label="Shape" value={c.style} options={[['arrow', 'Light'], ['dark', 'Dark'], ['touch', 'Dot']]} onChange={(style) => change({ style })} />
        <Amount label="Size" value={c.size} min={0.5} max={4} step={0.1} text={(v) => `${v.toFixed(1)}×`} onChange={(size, key) => change({ size }, key)} />
        <Amount label="Smooth movement" value={c.smoothing} onChange={(smoothing, key) => change({ smoothing }, key)} />
        <Toggle label="Hide when it rests" value={c.hideWhenIdle} onChange={(hideWhenIdle) => change({ hideWhenIdle })} />
      </Section>
      <Section title="Clicks">
        <Choice label="Effect" value={c.clickEffect} options={[['none', 'None'], ['ripple', 'Ripple'], ['circle', 'Circle']]} onChange={(clickEffect) => change({ clickEffect })} />
        <Toggle label="Click sound" value={c.clickSound} onChange={(clickSound) => change({ clickSound })} />
      </Section>
      <Section title="Keyboard">
        <Toggle label="Show shortcuts" hint="Only key combinations. Typed text is never recorded." value={s.keys.visible} onChange={(visible) => editStyle({ keys: { visible } })} />
      </Section>
    </>
  )
}

function Camera() {
  const p = useProject()
  const c = p.style.camera
  const change = (patch: Partial<VideoStyle['camera']>, key?: string): void => editStyle({ camera: { ...get().history!.now.style.camera, ...patch } }, key)
  if (!p.camera) return <Section title="Camera"><p className="hint">This video was recorded without a camera. Choose one in the recorder before the next recording.</p></Section>
  return (
    <>
      <Section title="Camera">
        <Toggle label="Show the camera" value={c.visible} onChange={(visible) => change({ visible })} />
        <Choice label="Shape" value={c.shape} options={[['rounded', 'Rounded'], ['circle', 'Circle'], ['square', 'Square']]} onChange={(shape) => change({ shape })} />
        <Amount label="Size" value={c.size} min={0.1} max={0.6} onChange={(size, key) => change({ size }, key)} />
        <div className="choice"><span>Corner</span>
          <div className="corners" role="group" aria-label="Corner">
            {([['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right']] as const).map(([id, name]) => <button type="button" key={id} className={id} aria-label={name} title={name} aria-pressed={c.corner === id} onClick={() => change({ corner: id })} />)}
          </div>
        </div>
        <Toggle label="Mirror" value={c.mirror} onChange={(mirror) => change({ mirror })} />
        <Toggle label="Smaller while zoomed in" value={c.shrinkOnZoom} onChange={(shrinkOnZoom) => change({ shrinkOnZoom })} />
      </Section>
      <Section title="Change it for a part">
        <p className="hint">Show only the camera, both side by side, or no camera for some of the video.</p>
        <Button onClick={() => A.addRange('layout')}><Icon name="plus" size={16} />Add at the playhead</Button>
      </Section>
    </>
  )
}

function Zoom() {
  const p = useProject()
  const cursor = useEditor((s) => s.cursor)
  const auto = (): void => {
    const own = p.zooms.filter((z) => !z.auto)
    const found = autoZooms(cursor, p.duration).filter((z) => !own.some((o) => o.start < z.end && o.end > z.start))
    if (!found.length) return void toast('No places to zoom in on were found.')
    edit({ zooms: [...own, ...found].sort((a, b) => a.start - b.start) })
  }
  return (
    <>
      <Section title="Zooms">
        <Button onClick={() => A.addRange('zoom')}><Icon name="plus" size={16} />Add at the playhead</Button>
        <Button disabled={!cursor.clicks.length} onClick={auto}><Icon name="sparkle" size={16} />Add where I clicked</Button>
        {!cursor.clicks.length && <p className="hint">This recording has no clicks.</p>}
        {p.zooms.length > 0 && <Button kind="danger" onClick={() => edit({ zooms: [] })}><Icon name="trash" size={16} />Remove all {p.zooms.length}</Button>}
      </Section>
      <Section title="Movement">
        <Choice label="Speed" value={p.style.zoomSpeed} options={[['slow', 'Slow'], ['medium', 'Medium'], ['fast', 'Fast']]} onChange={(zoomSpeed) => editStyle({ zoomSpeed })} />
        <Amount label="Motion blur" value={p.style.motionBlur} onChange={(motionBlur, key) => editStyle({ motionBlur }, key)} />
      </Section>
    </>
  )
}

function Sound() {
  const p = useProject()
  const a = p.audio
  const change = (patch: Partial<typeof a>, key?: string): void => edit((q) => ({ ...q, audio: { ...q.audio, ...patch } }), key)
  const pickMusic = (): void => void invoke('projects:addFile', p.id, 'audio').then((file) => { if (file) change({ music: { file, volume: a.music?.volume ?? 0.25 } }) }).catch(toastError)
  return (
    <>
      <Section title="Recorded sound">
        {p.mic && <Amount label="Microphone" value={a.micVolume} max={2} onChange={(micVolume, key) => change({ micVolume }, key)} />}
        {p.mic && <Toggle label="Clean up the voice" hint="Less noise, even loudness" value={a.cleanMic} onChange={(cleanMic) => change({ cleanMic })} />}
        {p.system && <Amount label="Computer sound" value={a.systemVolume} max={2} onChange={(systemVolume, key) => change({ systemVolume }, key)} />}
        {!p.mic && !p.system && <p className="hint">This video was recorded without sound.</p>}
      </Section>
      <Section title="Music">
        {a.music ? (
          <>
            <Amount label="Volume" value={a.music.volume} onChange={(volume, key) => change({ music: { ...a.music!, volume } }, key)} />
            <div className="actions"><Button onClick={pickMusic}>Choose another</Button><Button kind="danger" onClick={() => change({ music: undefined })}><Icon name="trash" size={16} />Remove</Button></div>
          </>
        ) : <Button onClick={pickMusic}><Icon name="plus" size={16} />Add music from a file</Button>}
      </Section>
      <Section title="Effects">
        <Toggle label="Click sound" value={p.style.cursor.clickSound} onChange={(clickSound) => editStyle({ cursor: { ...p.style.cursor, clickSound } })} />
      </Section>
    </>
  )
}

function Captions() {
  const p = useProject()
  const c = p.style.captions
  const change = (patch: Partial<typeof c>, key?: string): void => editStyle({ captions: { ...get().history!.now.style.captions, ...patch } }, key)
  if (!p.transcript) {
    return (
      <Section title="Captions">
        <p className="hint">Captions come from the spoken words. Turn the speech into text first.</p>
        <Button onClick={() => set({ tab: 'transcript' })}>Go to Words</Button>
      </Section>
    )
  }
  return (
    <Section title="Captions">
      <Toggle label="Show captions" value={c.visible} onChange={(visible) => change({ visible })} />
      <Choice label="Place" value={c.position} options={[['bottom', 'Bottom'], ['top', 'Top']]} onChange={(position) => change({ position })} />
      <Amount label="Size" value={c.size} min={0.6} max={2} step={0.05} onChange={(size, key) => change({ size }, key)} />
      <Button onClick={() => void saveCaptions()}><Icon name="download" size={16} />Save as a caption file</Button>
    </Section>
  )
}

