import { useEffect, useState } from 'react'
import type { DeepPartial, DictationStyle, ModelInfo, Settings } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { languages } from '@/pages/settings/mic'
import { Button, Progress } from '@/ui'

export type Save = (patch: DeepPartial<Settings>) => Promise<void>
export const styles = [['clean', 'Clean'], ['verbatim', 'Word for word'], ['formal', 'Formal'], ['casual', 'Casual']] as const satisfies readonly (readonly [DictationStyle, string])[]

export function useSettings(): [Settings | undefined, Save] {
  const [settings, set] = useState<Settings>()
  useEffect(() => {
    void invoke('settings:get').then(set)
    return on('settings:changed', set)
  }, [])
  return [settings, async (patch) => set(await invoke('settings:set', patch))]
}

/** Offers the speech model right here. Shows nothing once one is installed. */
export function ModelOffer({ wanted }: { wanted: string }) {
  const [models, set] = useState<ModelInfo[]>()
  useEffect(() => {
    void invoke('models:list').then(set)
    return on('models:changed', set)
  }, [])
  const speech = models?.filter((m) => m.kind === 'speech')
  if (!speech || speech.some((m) => m.state === 'ready')) return null
  const model = speech.find((m) => m.state === 'downloading') ?? speech.find((m) => m.id === wanted) ?? speech.find((m) => m.recommended) ?? speech[0]
  return (
    <section className="dict-model">
      <div>
        <h2>First, download a speech model</h2>
        <p className="sub">It turns your voice into text on this computer. Nothing you say is sent anywhere.</p>
      </div>
      {!model ? <p className="sub">No speech model can be offered right now. Look in Settings.</p> : (
        <div className="dict-row spread">
          <div className="grow">
            <h3>{model.name}</h3>
            <p className="sub">{model.description} {model.sizeMB >= 1000 ? `${(model.sizeMB / 1000).toFixed(1)} GB` : `${model.sizeMB} MB`}</p>
          </div>
          {model.state === 'downloading'
            ? <Button onClick={() => void invoke('models:cancel', model.id)}>Stop download</Button>
            : <Button kind="primary" onClick={() => void invoke('models:download', model.id)}>{model.state === 'error' ? 'Try again' : 'Download'}</Button>}
        </div>
      )}
      {model?.state === 'downloading' && <Progress value={model.progress ?? 0} label={`Downloading ${model.name}`} />}
      {model?.state === 'error' && <p role="alert">{model.error ?? 'The download did not finish. Check your internet connection and try again.'}</p>}
    </section>
  )
}

/** The language the text comes out in, whatever language is spoken. */
export function WriteIn({ settings, save }: { settings: Settings; save: Save }) {
  const to = (settings.dictation as { translateTo?: string | null }).translateTo
  if (to === undefined) return <span />
  return (
    <label className="dict-in"><span className="sub">Write in</span>
      <select className="input" value={to ?? ''} onChange={(e) => void save({ dictation: { translateTo: e.target.value || null } as DeepPartial<Settings['dictation']> })}>
        <option value="">the language I speak</option>
        {languages.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </select>
    </label>
  )
}
