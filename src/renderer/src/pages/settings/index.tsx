import { useEffect, useState } from 'react'
import type { SummaryTemplate } from '@shared/types'
import { Keys } from '@/pages/dictation/shortcuts'
import { showKeys, toAccelerator } from '@/pages/dictation/keys'
import { invoke } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, confirm, Dialog, Field, Icon, Row, Segmented, Switch, toastError } from '@/ui'
import '../setup/shell-pages.css'
import { About } from './about'
import { Mic } from './mic'
import { Models } from './models'
import { PermissionList } from './permissions'
import { save, useApp } from './state'

const sections = [['general', 'General'], ['speech', 'Voice'], ['models', 'Models'], ['meetings', 'Meetings'], ['recorder', 'Videos'], ['about', 'About']] as const
type Section = (typeof sections)[number][0]
const older: Record<string, Section> = { microphone: 'speech', language: 'speech', dictation: 'general', permissions: 'general' }

export default function Page({ id }: { id?: string }) {
  const settings = useApp((s) => s.settings)
  const section = sections.find(([s]) => s === id)?.[0] ?? older[id ?? ''] ?? 'general'
  if (!settings) return null
  const Body = { general: General, speech: Mic, models: Models, meetings: Meetings, recorder: Recorder, about: About }[section]
  return (
    <div className="settings">
      <header><h1>Settings</h1></header>
      <Segmented label="Part of the settings" value={section} options={sections} onChange={(s) => go(`settings/${s}`)} />
      <Body />
    </div>
  )
}

function General() {
  const { settings, info } = useApp()
  if (!settings) return null
  const mac = info?.platform === 'darwin'
  return (
    <>
      <div className="card">
        <Row title="Theme">
          <Segmented label="Theme" value={settings.theme} options={[['system', 'Same as system'], ['light', 'Light'], ['dark', 'Dark']]} onChange={(theme) => void save({ theme })} />
        </Row>
        <Row title="Open when you log in" hint="Starts in the background, so that shortcuts work right away.">
          <Switch label="Open when you log in" checked={settings.launchAtLogin} onChange={(launchAtLogin) => void save({ launchAtLogin })} />
        </Row>
      </div>
      <section>
        <h2>Shortcuts</h2>
        <div className="card">
          <Row title="Dictation" hint="Start and stop, or hold a key while you speak.">
            <Keys names={showKeys(settings.dictation.toggleShortcut, mac)} />
            <Button onClick={() => go('dictation')}>Change in Dictation</Button>
          </Row>
          <RecorderShortcut />
        </div>
      </section>
      <section>
        <h2>Permissions</h2>
        <div className="card"><PermissionList names={['microphone', 'screen', 'accessibility', 'camera']} /></div>
      </section>
      {info && (
        <div className="card">
          <Row title="Your data" hint={<span className="selectable path">{info.dataFolder}</span>}>
            <Button onClick={() => void invoke('app:showInFolder', info.dataFolder).catch(toastError)}><Icon name="folder" size={16} />Show folder</Button>
          </Row>
        </div>
      )}
    </>
  )
}

function RecorderShortcut() {
  const { settings, info } = useApp()
  const [asking, setAsking] = useState(false)
  const [problem, setProblem] = useState('')
  const mac = info?.platform === 'darwin'
  useEffect(() => {
    if (!asking) return
    setProblem('')
    void invoke('dictation:pauseShortcuts', true).catch(() => {})
    // Let go of the old keys, or pressing them would leave this page.
    const before = useApp.getState().settings?.recorder.shortcut ?? ''
    let done = false
    void save({ recorder: { shortcut: '' } })
    const stop = (): void => setAsking(false)
    const key = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') return stop()
      const got = e.repeat ? null : toAccelerator(e, mac)
      if (!got) return
      if ('problem' in got) return setProblem(got.problem)
      if (got.accelerator === useApp.getState().settings?.dictation.toggleShortcut) return setProblem('Dictation uses these keys already.')
      done = true
      void save({ recorder: { shortcut: got.accelerator } }).then(stop)
    }
    addEventListener('keydown', key, true)
    addEventListener('blur', stop)
    return () => {
      removeEventListener('keydown', key, true)
      removeEventListener('blur', stop)
      void invoke('dictation:pauseShortcuts', false).catch(() => {})
      if (!done) void save({ recorder: { shortcut: before } })
    }
  }, [asking, mac])
  if (!settings) return null
  const { shortcut } = settings.recorder
  return (
    <Row title="Screen recording" hint={problem ? <span className="bad" role="alert">{problem}</span> : 'Start and stop.'}>
      {asking ? <span role="status">Press the new keys</span> : shortcut ? <Keys names={showKeys(shortcut, mac)} /> : <span className="hint">Off</span>}
      {shortcut && !asking && <Button kind="quiet" onClick={() => void save({ recorder: { shortcut: '' } })}>Turn off</Button>}
      <Button onClick={() => setAsking(!asking)}>{asking ? 'Cancel' : shortcut ? 'Change' : 'Choose keys'}</Button>
    </Row>
  )
}

function Meetings() {
  const { settings, info } = useApp()
  const [templates, setTemplates] = useState<SummaryTemplate[]>([])
  const [edited, setEdited] = useState<SummaryTemplate | null>(null)
  const [name, setName] = useState(settings?.meetings.myName ?? '')
  const own = settings?.meetings.templates
  useEffect(() => { invoke('meetings:templates').then(setTemplates, () => setTemplates([])) }, [own])
  if (!settings || !own) return null
  const m = settings.meetings
  const set = (patch: Partial<typeof m>): void => void save({ meetings: patch })
  const all = [...templates.filter((t) => t.builtIn), ...own]
  const keep = (): void => {
    if (!edited) return
    const clean = { ...edited, name: edited.name.trim(), prompt: edited.prompt.trim() }
    set({ templates: own.some((t) => t.id === clean.id) ? own.map((t) => (t.id === clean.id ? clean : t)) : [...own, clean] })
    setEdited(null)
  }
  const remove = async (t: SummaryTemplate): Promise<void> => {
    if (await confirm({ title: `Delete “${t.name}”?`, text: 'Summaries you already have stay as they are.', action: 'Delete', danger: true })) {
      set({ templates: own.filter((x) => x.id !== t.id), ...(m.templateId === t.id && { templateId: 'general' }) })
    }
  }
  return (
    <>
      <div className="card">
        <Row title="Your name" hint="Shown beside what you said.">
          <input className="input" aria-label="Your name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && set({ myName: name.trim() })} />
        </Row>
        <Row title="Notice calls" hint={info?.wayland ? 'Offers to record when a call app uses the microphone. Window titles can’t be read on this desktop, so some calls are missed.' : 'Offers to record when a meeting starts in Zoom, Meet, Teams or Slack. Never records by itself.'}>
          <Switch label="Notice calls" checked={m.detectCalls} onChange={(detectCalls) => set({ detectCalls })} />
        </Row>
        <Row title="Write a summary after each meeting"><Switch label="Write a summary after each meeting" checked={m.autoSummary} onChange={(autoSummary) => set({ autoSummary })} /></Row>
        <Row title="Keep the sound" hint="Off: only the text is kept once a meeting is transcribed."><Switch label="Keep the sound" checked={m.keepAudio} onChange={(keepAudio) => set({ keepAudio })} /></Row>
      </div>
      <section>
        <div className="spread"><h2>Kinds of summary</h2><Button onClick={() => setEdited({ id: crypto.randomUUID(), name: '', prompt: '', builtIn: false })}><Icon name="plus" size={16} />New kind</Button></div>
        <div className="card">
          <Row title="Used for new meetings">
            <select className="input" aria-label="Used for new meetings" value={m.templateId} onChange={(e) => set({ templateId: e.target.value })}>
              {all.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              {!all.some((t) => t.id === m.templateId) && <option value={m.templateId}>General</option>}
            </select>
          </Row>
          {own.map((t) => (
            <Row key={t.id} title={t.name} hint={<span className="clip">{t.prompt}</span>}>
              <Button kind="quiet" icon aria-label={`Edit ${t.name}`} title="Edit" onClick={() => setEdited(t)}><Icon name="edit" /></Button>
              <Button kind="quiet" icon aria-label={`Delete ${t.name}`} title="Delete" onClick={() => void remove(t)}><Icon name="trash" /></Button>
            </Row>
          ))}
        </div>
      </section>
      <Dialog open={!!edited} title={own.some((t) => t.id === edited?.id) ? 'Edit kind of summary' : 'New kind of summary'} onClose={() => setEdited(null)} width={520}
        actions={<><Button onClick={() => setEdited(null)}>Cancel</Button><Button kind="primary" disabled={!edited?.name.trim() || !edited.prompt.trim()} onClick={keep}>Save</Button></>}>
        {edited && (
          <div className="form">
            <Field label="Name"><input className="input" autoFocus value={edited.name} maxLength={60} placeholder="Customer call" onChange={(e) => setEdited({ ...edited, name: e.target.value })} /></Field>
            <Field label="What it should contain"><textarea className="input" rows={6} value={edited.prompt} placeholder="List what the customer needs, their questions, and what we promised." onChange={(e) => setEdited({ ...edited, prompt: e.target.value })} /></Field>
          </div>
        )}
      </Dialog>
    </>
  )
}

function Recorder() {
  const settings = useApp((s) => s.settings)
  if (!settings) return null
  const r = settings.recorder
  const set = (patch: Partial<typeof r>): void => void save({ recorder: patch })
  return (
    <div className="card">
      <Row title="Smoothness" hint="60 pictures a second look smoother; 30 is lighter on older computers.">
        <Segmented label="Pictures a second" value={String(r.fps) as '30' | '60'} options={[['30', '30'], ['60', '60']]} onChange={(v) => set({ fps: v === '30' ? 30 : 60 })} />
      </Row>
      <Row title="Countdown" hint="Time to get ready before recording starts.">
        <Segmented label="Countdown" value={String(r.countdown)} options={[['0', 'Off'], ['3', '3 s'], ['5', '5 s'], ['10', '10 s']]} onChange={(v) => set({ countdown: Number(v) })} />
      </Row>
      <Row title="Look of new videos" hint={r.presets.length ? undefined : 'Save a look in the video editor to choose it here.'}>
        <select className="input" aria-label="Look of new videos" value={r.defaultPresetId ?? ''} onChange={(e) => set({ defaultPresetId: e.target.value || null })}>
          <option value="">Standard</option>
          {r.presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Row>
      <RecorderShortcut />
    </div>
  )
}
