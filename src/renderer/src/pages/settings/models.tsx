import type { ModelInfo } from '@shared/types'
import { invoke } from '@/lib/api'
import { Button, confirm, Icon, Progress, toastError } from '@/ui'
import { save, size, useApp } from './state'

export const startDownload = (m: ModelInfo): void => {
  // The one that is being fetched is the one to use, unless a working one is in use already.
  const { settings, models = [] } = useApp.getState()
  const key = m.kind === 'speech' ? 'speechModel' : 'textModel'
  if (settings && !models.some((x) => x.id === settings[key] && x.state === 'ready')) void save({ [key]: m.id })
  invoke('models:download', m.id).catch(toastError)
}

export function ModelCard({ model, active, simple }: { model: ModelInfo; active: boolean; simple?: boolean }) {
  const { id, state, progress = 0 } = model
  const remove = async (): Promise<void> => {
    if (await confirm({ title: `Remove ${model.name}?`, text: `This frees ${size(model.sizeMB)}. You can download it again.`, action: 'Remove', danger: true })) await invoke('models:remove', id).catch(toastError)
  }
  return (
    <div className="model">
      <div className="model-text">
        <h3>{model.name}{model.recommended && <span className="tag">Recommended</span>}</h3>
        <p className="hint">{model.description}</p>
        <p className="hint">{size(model.sizeMB)}{!simple && ` · ${model.license}`}</p>
      </div>
      <div className="model-action">
        {state === 'ready' ? (
          simple ? <span className="state ok"><Icon name="check" size={16} />Ready</span> : <>
            {active ? <span className="state ok"><Icon name="check" size={16} />In use</span> : <Button onClick={() => void save({ [model.kind === 'speech' ? 'speechModel' : 'textModel']: id })}>Use</Button>}
            <Button kind="quiet" icon aria-label={`Remove ${model.name}`} title="Remove" onClick={() => void remove()}><Icon name="trash" /></Button>
          </>
        ) : state === 'downloading'
          ? <><span className="hint num">{Math.floor(progress * 100)}%</span><Button onClick={() => void invoke('models:cancel', id).catch(toastError)}>Cancel</Button></>
          : <Button kind={simple && model.recommended ? 'primary' : undefined} onClick={() => startDownload(model)}><Icon name="download" size={16} />{state === 'error' ? 'Try again' : 'Download'}</Button>}
      </div>
      {state === 'downloading' && <div className="model-wide"><Progress value={progress} label={`Downloading ${model.name}`} /></div>}
      {state === 'error' && <p className="model-wide bad" role="alert">{model.error ?? 'The download did not finish. Check your internet connection and try again.'}</p>}
    </div>
  )
}

export function Models() {
  const { models = [], settings, info } = useApp()
  if (!settings) return null
  const used = models.filter((m) => m.state === 'ready').reduce((sum, m) => sum + m.sizeMB, 0)
  const group = (kind: ModelInfo['kind'], title: string, text: string) => {
    const list = models.filter((m) => m.kind === kind)
    return (
      <section>
        <h2>{title}</h2>
        <p className="hint">{text}</p>
        <div className="card">
          {list.length ? list.map((m) => <ModelCard key={m.id} model={m} active={m.id === (kind === 'speech' ? settings.speechModel : settings.textModel)} />) : <p className="hint">No models are offered in this version.</p>}
        </div>
      </section>
    )
  }
  return (
    <>
      {group('speech', 'Speech', 'Turns speech into text. You need one of these.')}
      {group('text', 'Text', 'Writes summaries and answers questions about your meetings. Without one, summaries are made of picked sentences.')}
      <div className="card spread">
        <div><h3>Space used by models</h3><p className="hint">{size(used)}</p></div>
        {info && <Button onClick={() => void invoke('app:showInFolder', info.dataFolder).catch(toastError)}><Icon name="folder" size={16} />Show folder</Button>}
      </div>
    </>
  )
}
