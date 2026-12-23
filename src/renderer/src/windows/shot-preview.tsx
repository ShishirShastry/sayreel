import { useEffect, useState } from 'react'
import type { ShotPreview } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { Button, errorText, Icon } from '@/ui'
import './shot-preview.css'

const seconds = 6

/** The small card at the corner after a screenshot. It never takes the keyboard, and goes away by itself. */
export default function Window() {
  const [state, setState] = useState<ShotPreview | null>(null)
  const [over, setOver] = useState(false)
  const [copied, setCopied] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    void invoke('screenshots:preview').then(setState)
    return on('screenshots:preview', (s) => { setState(s); setCopied(false); setProblem('') })
  }, [])
  useEffect(() => {
    if (!state || state.phase === 'countdown' || over) return
    const timer = setTimeout(() => void invoke('screenshots:closePreview'), (state.phase === 'error' ? 12 : seconds) * 1000)
    return () => clearTimeout(timer)
  }, [state, over, copied])
  if (!state) return null
  const close = (): void => void invoke('screenshots:closePreview')
  const fail = (e: unknown): void => setProblem(errorText(e))
  return (
    <div className="shot-pop" onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)}>
      <div className="shot-pop-card" key={state.phase === 'done' ? state.id : state.phase} role="status">
        {state.phase === 'countdown' && <div className="shot-pop-text"><b className="shot-pop-left">{state.left}</b><span>Screenshot coming up</span><Button kind="quiet" onClick={close}>Cancel</Button></div>}
        {(state.phase === 'error' || problem) && <div className="shot-pop-text"><Icon name="warning" /><span>{problem || (state.phase === 'error' && state.message)}</span><Button kind="quiet" icon aria-label="Close" onClick={close}><Icon name="close" size={16} /></Button></div>}
        {state.phase === 'done' && !problem && <>
          <button type="button" className="shot-pop-picture" aria-label="Edit" title="Edit" onClick={() => void invoke('screenshots:closePreview', true)}><img src={state.thumbnail} alt="The screenshot" /></button>
          <div className="shot-pop-actions">
            <Button kind="quiet" onClick={() => void invoke('screenshots:copy', state.id).then(() => setCopied(true), fail)}>{copied ? 'Copied' : 'Copy'}</Button>
            <Button kind="quiet" onClick={() => void invoke('screenshots:saveAs', state.id, 'png').then((path) => { if (path) close() }, fail)}>Save as</Button>
            <Button kind="quiet" onClick={() => void invoke('screenshots:closePreview', true)}>Edit</Button>
            <Button kind="quiet" icon aria-label="Delete" title="Delete" onClick={() => void invoke('screenshots:delete', state.id).then(close, fail)}><Icon name="trash" size={16} /></Button>
          </div>
        </>}
      </div>
    </div>
  )
}
