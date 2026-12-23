import { useEffect, useState } from 'react'
import type { DictationStyle, Settings } from '@shared/types'
import { invoke } from '@/lib/api'
import { Button, Segmented, Switch } from '@/ui'
import { styles, type Save } from './parts'

const about: Record<DictationStyle, string> = {
  clean: 'Your words, without the ums and repeats.',
  verbatim: 'Everything exactly as you said it.',
  formal: 'Full sentences and no short forms, for mail and documents.',
  casual: 'Relaxed punctuation, for chats.'
}

export function StyleTab({ settings, save }: { settings: Settings; save: Save }) {
  const { style, appStyles, useModel } = settings.dictation
  const [before, setBefore] = useState("um so I think we should, uh, meet on Tuesday, actually Wednesday, and and I'll bring the numbers")
  const [after, setAfter] = useState('')
  const [app, setApp] = useState('')
  useEffect(() => {
    let current = true
    const timer = setTimeout(() => {
      invoke('dictation:preview', before, style).then((t) => current && setAfter(t), () => current && setAfter('The example could not be made. Dictation still works.'))
    }, 250)
    return () => { current = false; clearTimeout(timer) }
  }, [before, style, useModel, settings.dictionary])

  const add = (): void => {
    const name = app.trim().toLowerCase()
    if (!name) return
    void save({ dictation: { appStyles: { [name]: 'casual' } } })
    setApp('')
  }
  // Settings are merged, so an entry is removed by setting it to null.
  const remove = (name: string): void => void save({ dictation: { appStyles: { [name]: null as unknown as DictationStyle } } })
  const apps = Object.entries(appStyles).filter(([, s]) => s).sort(([a], [b]) => a.localeCompare(b))
  return (
    <>
      <section className="card">
        <div className="dict-row spread">
          <h2>How your text is written</h2>
          <Segmented label="Style" value={style} options={styles} onChange={(v) => void save({ dictation: { style: v } })} />
        </div>
        <p className="sub">{about[style]}</p>
        <div className="dict-compare">
          <label className="field"><span>What you say</span><textarea className="input" rows={4} value={before} onChange={(e) => setBefore(e.target.value)} /></label>
          <div className="field"><span>What you get</span><div className="dict-after selectable" aria-live="polite">{after}</div></div>
        </div>
        <div className="dict-setting">
          <div><h3>Polish with the text model</h3></div>
          <Switch label="Polish with the text model" checked={useModel} onChange={(v) => void save({ dictation: { useModel: v } })} />
          <small>Better sentences, but slower. Needs a text model from Settings; without one, simple rules are used.</small>
        </div>
      </section>
      <section className="card">
        <div><h2>Different apps, different styles</h2><p className="sub">Part of the app's name is enough.</p></div>
        <ul className="dict-list">
          {apps.map(([name, s]) => (
            <li key={name}>
              <strong className="grow" style={{ flex: 1 }}>{name}</strong>
              <Segmented label={`Style for ${name}`} value={s} options={styles} onChange={(v) => void save({ dictation: { appStyles: { [name]: v } } })} />
              <Button kind="quiet" aria-label={`Remove ${name}`} onClick={() => remove(name)}>Remove</Button>
            </li>
          ))}
        </ul>
        <form className="dict-row" onSubmit={(e) => { e.preventDefault(); add() }}>
          <input className="input" style={{ width: 240 }} aria-label="App name" placeholder="App name" value={app} onChange={(e) => setApp(e.target.value)} />
          <Button type="submit" disabled={!app.trim()}>Add app</Button>
        </form>
      </section>
    </>
  )
}
