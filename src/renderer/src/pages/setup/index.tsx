import { useState } from 'react'
import { invoke } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, Icon, toastError } from '@/ui'
import { Mark } from '@/ui/mark'
import { ModelCard } from '../settings/models'
import { PermissionList } from '../settings/permissions'
import { save, useApp } from '../settings/state'
import { StorageRow } from '../settings/storage'
import './shell-pages.css'

const steps = ['Welcome', 'Permissions', 'Models'] as const

export default function Setup() {
  // Changing the folder for models restarts the app; carry on at the same step then.
  const [step, set] = useState(() => Math.min(2, Number(localStorage.getItem('setup-step')) || 0))
  const setStep = (n: number): void => { localStorage.setItem('setup-step', String(n)); set(n) }
  const { settings, models = [], info } = useApp()
  if (!settings) return null
  const finish = (): void => { localStorage.removeItem('setup-step'); void save({ onboarded: true }); go('home') }
  const pick = (kind: 'speech' | 'text') => {
    const of = models.filter((m) => m.kind === kind)
    const wanted = kind === 'speech' ? settings.speechModel : settings.textModel
    return of.find((m) => m.state === 'ready') ?? of.find((m) => m.state === 'downloading') ?? of.find((m) => m.id === wanted) ?? of.find((m) => m.recommended) ?? of[0]
  }
  const [speech, text] = [pick('speech'), pick('text')]
  const busy = [speech, text].some((m) => m?.state === 'downloading')
  return (
    <main className="setup">
      <div className="setup-box">
        {step === 0 && (
          <section key="0">
            <Mark size={64} />
            <h1>Speak, record and show, without sending anything away</h1>
            <ul className="setup-list">
              <li><Icon name="meetings" size={20} /><span><b>Meetings</b> become notes and a summary.</span></li>
              <li><Icon name="dictation" size={20} /><span><b>Your voice</b> becomes text in any app.</span></li>
              <li><Icon name="recorder" size={20} /><span><b>Your screen</b> becomes a polished video.</span></li>
            </ul>
            <p className="hint">Free, no account. Everything <button type="button" className="link" onClick={() => info && void invoke('app:showInFolder', info.dataFolder).catch(toastError)}>stays on this computer</button>.</p>
          </section>
        )}
        {step === 1 && (
          <section key="1">
            <h1>Let Sayreel hear and see</h1>
            <p className="lead">It only listens or records after you start it.</p>
            <div className="rows"><PermissionList names={['microphone', 'screen', 'accessibility']} /></div>
          </section>
        )}
        {step === 2 && (
          <section key="2">
            <h1>Download what does the work</h1>
            <p className="lead">Once, and then it works without the internet.</p>
            <div className="rows">
              {speech && <ModelCard model={speech} active simple />}
              {text && <ModelCard model={{ ...text, recommended: false }} active simple optional />}
              {!speech && !text && <p className="hint">No models are offered in this version.</p>}
            </div>
            {(speech || text) && <details className="more"><summary>Keep these files somewhere else</summary><StorageRow area="models" simple /></details>}
          </section>
        )}

        <footer>
          <span>{step > 0 ? <Button kind="quiet" onClick={() => setStep(step - 1)}>Back</Button> : <Button kind="quiet" onClick={finish}>Skip</Button>}</span>
          {step < 2
            ? <Button kind="primary" onClick={() => setStep(step + 1)}>Continue</Button>
            : <Button kind={speech?.state === 'ready' || busy ? 'primary' : undefined} onClick={finish}>{busy ? 'Continue while it downloads' : speech?.state === 'ready' ? 'Start using Sayreel' : 'Do this later'}</Button>}
          <ol className="setup-steps" aria-label="Steps">{steps.map((name, i) => <li key={name} aria-current={i === step ? 'step' : undefined} aria-label={name} />)}</ol>
        </footer>
      </div>
    </main>
  )
}
