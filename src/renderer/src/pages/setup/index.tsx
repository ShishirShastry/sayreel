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
        <ol className="setup-steps" aria-label="Steps">
          {steps.map((s, i) => <li key={s} aria-current={i === step ? 'step' : undefined} className={i < step ? 'done' : ''}><span>{i < step ? <Icon name="check" size={14} /> : i + 1}</span>{s}</li>)}
        </ol>

        {step === 0 && (
          <section key="0">
            <Mark size={56} />
            <h1>Speak, record and show, without sending anything away</h1>
            <ul className="setup-list">
              <li><Icon name="meetings" size={22} /><div><h3>Meeting notes</h3><p>Records both sides of a call, writes down who said what, and sums it up.</p></div></li>
              <li><Icon name="dictation" size={22} /><div><h3>Dictation</h3><p>Press a shortcut in any app, speak, and tidy text appears at your cursor.</p></div></li>
              <li><Icon name="recorder" size={22} /><div><h3>Screen videos</h3><p>Records your screen and zooms in where you click.</p></div></li>
            </ul>
            <p className="note"><Icon name="lock" size={18} /><span>Everything is worked out and stored on this computer. There is no account and nothing to pay. <button type="button" className="link" onClick={() => info && void invoke('app:showInFolder', info.dataFolder).catch(toastError)}>See where files are kept</button></span></p>
          </section>
        )}
        {step === 1 && (
          <section key="1">
            <h1>Let Sayreel hear and see</h1>
            <p className="lead">Your system asks before an app may do this. Sayreel only listens or records after you start it.</p>
            <div className="card"><PermissionList names={['microphone', 'screen', 'accessibility']} /></div>
            {info?.platform === 'darwin' && <p className="hint">The camera is asked for later, if you ever turn it on in a video.</p>}
          </section>
        )}
        {step === 2 && (
          <section key="2">
            <h1>Download what does the work</h1>
            <p className="lead">These files run on your computer. You need them only once, and you can keep using the app while they arrive.</p>
            {speech && <div className="card"><div className="eyebrow">Needed for meetings and dictation</div><ModelCard model={speech} active simple /></div>}
            {text && <div className="card"><div className="eyebrow">Optional, for better summaries and questions</div><ModelCard model={{ ...text, recommended: false }} active simple /></div>}
            {(speech || text) && <div className="card"><StorageRow area="models" simple /></div>}
            {!speech && !text && <div className="card"><p className="hint">No models are offered in this version.</p></div>}
            {models.length > 2 && <p className="hint">Other sizes and languages are in Settings, under Models.</p>}
          </section>
        )}

        <footer>
          {step > 0 ? <Button kind="quiet" onClick={() => setStep(step - 1)}>Back</Button> : <Button kind="quiet" onClick={finish}>Skip for now</Button>}
          {step < 2
            ? <Button kind="primary" onClick={() => setStep(step + 1)}>Continue</Button>
            : <Button kind={speech?.state === 'ready' || busy ? 'primary' : undefined} onClick={finish}>{busy ? 'Continue while it downloads' : speech?.state === 'ready' ? 'Start using Sayreel' : 'Do this later'}</Button>}
        </footer>
      </div>
    </main>
  )
}
