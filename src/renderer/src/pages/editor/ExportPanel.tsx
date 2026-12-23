import { useEffect, useState } from 'react'
import { invoke } from '@/lib/api'
import { Button, Dialog, Icon, Progress, Segmented, time } from '@/ui'
import { canMake, exportShape, soundOnly, type ExportFormat, type ExportOptions } from '@/video/export'
import { totalOf } from './edit'
import { copyFrame, estimate, saveCaptions, startExport, useExport } from './exporting'
import { useProject } from './store'

const bytes = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e7 ? `${Math.round(n / 1e6)} MB` : `${Math.max(0.1, n / 1e6).toFixed(1)} MB`)

export function ExportButton() {
  const [open, setOpen] = useState(false)
  const { phase, progress } = useExport()
  return (
    <>
      <Button kind="primary" onClick={() => {
        if (phase === 'done' || phase === 'error') useExport.setState({ phase: 'idle' })
        setOpen(true)
      }}>{phase === 'running' ? `Exporting ${Math.round(progress * 100)}%` : 'Export'}</Button>
      <Dialog open={open} title="Export" onClose={() => setOpen(false)} width={460}><Panel /></Dialog>
    </>
  )
}

const formats: [ExportFormat, string, string][] = [
  ['mp4', 'MP4', 'Plays everywhere.'],
  ['hevc', 'MP4, smaller file', 'HEVC. Older players may not open it.'],
  ['webm', 'WebM', 'For websites.'],
  ['mov', 'MOV', 'For video editors.'],
  ['gif', 'GIF', 'No sound. Best for a few seconds.'],
  ['m4a', 'Sound only, M4A', 'Small file, no picture.'],
  ['wav', 'Sound only, WAV', 'Full quality, no picture.']
]
const missing: Partial<Record<ExportFormat, string>> = { mp4: 'MP4 (no video encoder)', hevc: 'HEVC (no encoder for it)', webm: 'WebM (no encoder for it)', mov: 'MOV (no H.264 encoder)', m4a: 'M4A (no AAC encoder)' }
const heights = [['2160', '4K'], ['1440', '1440p'], ['1080', '1080p'], ['720', '720p']] as const

/** What this computer can encode, asked once. Null while it is asked. */
let known: Promise<Set<ExportFormat>> | null = null
const possible = (): Promise<Set<ExportFormat>> => (known ??= Promise.all(formats.map(async ([f]) => ((await canMake(f, { width: 1920, height: 1080, fps: 30 })) ? f : null)))
  .then((found) => new Set(found.filter((f) => f !== null))))

function Panel() {
  const p = useProject()
  const state = useExport()
  // Always starts at 1080p. Another choice counts for this export only.
  const [options, setOptions] = useState<ExportOptions>({ format: 'mp4', height: 1080, fps: 60, quality: 'good' })
  const change = (patch: Partial<ExportOptions>): void => setOptions((o) => ({ ...o, ...patch }))
  const [able, setAble] = useState<Set<ExportFormat> | null>(null)
  const [tooLarge, setTooLarge] = useState<Set<string>>(new Set())
  const { format, fps } = options
  useEffect(() => { void possible().then(setAble) }, [])
  useEffect(() => {
    let old = false
    void Promise.all(heights.map(async ([h]) => (format === 'gif' || soundOnly(format) || (await canMake(format, exportShape(p, { format, fps, quality: 'good', height: Number(h) as ExportOptions['height'] }))) ? null : h)))
      .then((list) => { if (!old) setTooLarge(new Set(list.filter((h) => h !== null))) })
    return () => { old = true }
  }, [format, fps, p.style.aspect, p.crop])
  const hasSound = !!(p.mic || p.system || p.audio.music || p.style.cursor.clickSound)
  const usable = formats.filter(([f]) => (!able || able.has(f)) && (hasSound || !soundOnly(f)))
  const lacking = able ? formats.filter(([f]) => !able.has(f)).map(([f]) => missing[f]) : []
  const gif = format === 'gif'
  // Without an AAC encoder the sound of an MP4 is Opus
  const quietly = hasSound && able && !able.has('m4a') && (format === 'mp4' || format === 'hevc')
  const plain = soundOnly(format)
  const size = exportShape(p, options)
  const recorded = Math.min(p.screen.width * p.crop.width, p.screen.height * p.crop.height)
  const sizes = heights.filter(([h]) => !tooLarge.has(h))
  const fits = plain || gif || !tooLarge.has(String(options.height))

  if (state.phase === 'running') {
    const spent = (Date.now() - state.startedAt) / 1000
    const left = state.progress > 0.03 && spent > 2 ? (spent / state.progress) * (1 - state.progress) : null
    return (
      <div className="export">
        <p>Making “{state.title}”. You can close this and go on working.</p>
        <Progress value={state.progress} label="Export" />
        <div className="export-line"><span>{Math.round(state.progress * 100)}%{left !== null && `, about ${time(left)} left`}</span><Button onClick={state.stop}>Cancel</Button></div>
        {state.note && <p className="hint">{state.note}</p>}
      </div>
    )
  }
  if (state.phase === 'done') {
    return (
      <div className="export">
        <p className="export-done"><Icon name="check" />{/\.(m4a|wav)$/i.test(state.path ?? '') ? 'The sound is saved.' : 'The video is saved.'}</p>
        <p className="hint selectable export-path">{state.path}</p>
        {state.note && <p className="hint">{state.note}</p>}
        <div className="actions"><Button kind="primary" onClick={() => void invoke('app:showInFolder', state.path!)}><Icon name="folder" size={16} />Show in folder</Button><Button onClick={() => useExport.setState({ phase: 'idle' })}>Export again</Button></div>
      </div>
    )
  }
  return (
    <div className="export">
      {state.phase === 'error' && <p className="problem" role="alert">The export stopped. {state.error}</p>}
      <label className="choice"><span>Format</span>
        <select className="input" value={format} onChange={(e) => {
          const next = e.target.value as ExportFormat
          change({ format: next, ...(next === 'gif' ? { fps: 15, height: 720 } : gif ? { fps: 60, height: 1080 } : {}) })
        }}>{usable.map(([f, name]) => <option key={f} value={f}>{name}</option>)}</select>
      </label>
      {!plain && !gif && <div className="choice"><span>Size</span><Segmented label="Size" value={String(options.height)} options={sizes} onChange={(h) => change({ height: Number(h) as ExportOptions['height'] })} /></div>}
      <details className="more">
        <summary>More</summary>
        {!plain && <div className="choice"><span>Frames per second</span><Segmented label="Frames per second" value={String(fps)} options={gif ? [['15', '15'], ['24', '24']] : [['30', '30'], ['60', '60']]} onChange={(f) => change({ fps: Number(f) as ExportOptions['fps'] })} /></div>}
        {format !== 'wav' && <div className="choice"><span>Quality</span><Segmented label="Quality" value={options.quality} options={[['small', 'Small file'], ['good', 'Good'], ['best', 'Best']]} onChange={(quality) => change({ quality })} /></div>}
        {lacking.length > 0 && <p className="hint">Not on this computer: {lacking.join(', ')}.</p>}
      </details>
      <p className="hint">{quietly ? 'Older players may leave out the sound.' : formats.find(([f]) => f === format)![2]} {!plain && `${size.width} × ${size.height}, `}{time(totalOf(p.clips))} long, about {bytes(estimate(p, options))}.
        {!plain && !gif && recorded < options.height && ` The recording has only ${Math.round(recorded)} lines, so it won’t get sharper.`}
        {!fits && ' This computer can’t make this size. Choose a smaller one.'}
        {able && !able.has(format) && ' This computer can’t make this format. Choose another one.'}</p>
      <Button kind="primary" disabled={!fits || (able !== null && !able.has(format))} onClick={() => void startExport(options)}>Export</Button>
      <div className="export-more">
        <Button kind="quiet" onClick={() => void copyFrame()}><Icon name="copy" size={16} />Copy this frame</Button>
        <Button kind="quiet" disabled={!p.transcript} title={p.transcript ? undefined : 'Turn the speech into text first'} onClick={saveCaptions}><Icon name="download" size={16} />Save captions</Button>
      </div>
    </div>
  )
}
