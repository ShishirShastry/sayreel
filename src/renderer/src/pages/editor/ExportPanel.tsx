import { useState } from 'react'
import { invoke } from '@/lib/api'
import { Button, Dialog, Icon, Progress, Segmented, time } from '@/ui'
import { outputSize } from '@/video/engine'
import type { ExportOptions } from '@/video/export'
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

function Panel() {
  const p = useProject()
  const state = useExport()
  const [options, setOptions] = useState<ExportOptions>({ format: 'mp4', height: 1080, fps: 60, quality: 'good' })
  const change = (patch: Partial<ExportOptions>): void => setOptions((o) => ({ ...o, ...patch }))
  const gif = options.format === 'gif'
  const size = outputSize(p, options.height)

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
        <p className="export-done"><Icon name="check" />The video is saved.</p>
        <p className="hint selectable export-path">{state.path}</p>
        {state.note && <p className="hint">{state.note}</p>}
        <div className="actions"><Button kind="primary" onClick={() => void invoke('app:showInFolder', state.path!)}><Icon name="folder" size={16} />Show in folder</Button><Button onClick={() => useExport.setState({ phase: 'idle' })}>Export again</Button></div>
      </div>
    )
  }
  return (
    <div className="export">
      {state.phase === 'error' && <p className="problem" role="alert">The export stopped. {state.error}</p>}
      <div className="choice"><span>Format</span><Segmented label="Format" value={options.format} options={[['mp4', 'MP4 video'], ['gif', 'GIF']]} onChange={(format) => change(format === 'gif' ? { format, height: 720, fps: 15 } : { format, height: 1080, fps: 60 })} /></div>
      <div className="choice"><span>Size</span><Segmented label="Size" value={String(options.height)} options={gif ? [['720', '720p'], ['1080', '1080p']] : [['720', '720p'], ['1080', '1080p'], ['1440', '1440p'], ['2160', '4K']]} onChange={(h) => change({ height: Number(h) as ExportOptions['height'] })} /></div>
      <div className="choice"><span>Frames per second</span><Segmented label="Frames per second" value={String(options.fps)} options={gif ? [['15', '15'], ['24', '24'], ['30', '30']] : [['30', '30'], ['60', '60']]} onChange={(f) => change({ fps: Number(f) as ExportOptions['fps'] })} /></div>
      <div className="choice"><span>Quality</span><Segmented label="Quality" value={options.quality} options={[['small', 'Small file'], ['good', 'Good'], ['best', 'Best']]} onChange={(quality) => change({ quality })} /></div>
      <p className="hint">{size.width} × {size.height}, {time(totalOf(p.clips))} long, roughly {bytes(estimate(p, options))}.{gif && ' GIFs have no sound and get large; best for a few seconds.'}</p>
      <Button kind="primary" onClick={() => void startExport(options)}>Choose where to save</Button>
      <div className="export-more">
        <Button kind="quiet" onClick={() => void copyFrame()}><Icon name="copy" size={16} />Copy this frame</Button>
        <Button kind="quiet" disabled={!p.transcript} title={p.transcript ? undefined : 'Turn the speech into text first'} onClick={saveCaptions}><Icon name="download" size={16} />Save captions</Button>
      </div>
    </div>
  )
}
