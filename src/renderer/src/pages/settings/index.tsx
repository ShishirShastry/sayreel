import { useEffect, useState, type ReactNode } from 'react'
import type { ExtensionStatus, SummaryTemplate } from '@shared/types'
import { showKeys, toAccelerator } from '@/pages/dictation/keys'
import { invoke, on } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, confirm, Dialog, Field, Icon, Kbd, Row, Segmented, Switch } from '@/ui'
import '../setup/shell-pages.css'
import { About } from './about'
import { Mic } from './mic'
import { Models } from './models'
import { PermissionList } from './permissions'
import { save, useApp } from './state'
import { StorageRow } from './storage'

/** Rarely used things, each on a page of its own */
const parts = [
  ['models', 'Models', 'What turns speech into text and writes summaries'],
  ['templates', 'Kinds of summary', 'What a summary contains'],
  ['recorder', 'Video recording', 'Smoothness, countdown and look'],
  ['permissions', 'Permissions', 'What your system lets Sayreel do'],
  ['storage', 'Files', 'Where recordings and models are kept'],
  ['about', 'About Sayreel', 'Version, first steps and licences']
] as const
type Part = (typeof parts)[number][0]

export default function Page({ id }: { id?: string }) {
  const settings = useApp((s) => s.settings)
  const part = parts.find(([p]) => p === id)
  const ready = !!settings
  // Older links name a section of the page
  useEffect(() => { if (ready && id && !part) document.getElementById(`settings-${id === 'microphone' || id === 'language' ? 'speech' : id}`)?.scrollIntoView() }, [id, part, ready])
  if (!settings) return null
  if (part) {
    const Body = ({ models: Models, templates: Templates, recorder: Recorder, permissions: Permissions, storage: Files, about: About } satisfies Record<Part, () => ReactNode>)[part[0]]
    return (
      <div className="settings">
        <header><button type="button" className="crumb" onClick={() => go('settings')}><Icon name="back" size={16} />Settings</button><h1>{part[1]}</h1></header>
        <Body />
      </div>
    )
  }
  return (
    <div className="settings">
      <header><h1>Settings</h1></header>
      <General />
      <section id="settings-speech"><h2>Voice</h2><Mic /></section>
      <Shortcuts />
      <Meetings />
      <Browser />
      <section aria-label="Advanced">
        <h2>Advanced</h2>
        <div className="rows">
          {parts.map(([p, title, text]) => (
            <button type="button" className="to" key={p} onClick={() => go(`settings/${p}`)}><span>{title}</span><span className="hint">{text}</span><Icon name="chevronRight" size={16} /></button>
          ))}
        </div>
      </section>
    </div>
  )
}

function General() {
  const settings = useApp((s) => s.settings)
  if (!settings) return null
  return (
    <section id="settings-general">
      <h2>General</h2>
      <div className="rows">
        <Row title="Appearance">
          <Segmented label="Appearance" value={settings.theme} options={[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]} onChange={(theme) => void save({ theme })} />
        </Row>
        <Row title="Open when you log in" hint="Starts quietly, so that shortcuts work right away.">
          <Switch label="Open when you log in" checked={settings.launchAtLogin} onChange={(launchAtLogin) => void save({ launchAtLogin })} />
        </Row>
      </div>
    </section>
  )
}

function Shortcuts() {
  const { settings, info } = useApp()
  if (!settings) return null
  return (
    <section id="settings-shortcuts">
      <h2>Shortcuts</h2>
      <div className="rows">
        <Row title="Dictate"><Kbd keys={showKeys(settings.dictation.toggleShortcut, info?.platform === 'darwin')} /><Button kind="quiet" aria-label="Change the keys for dictation" onClick={() => go('dictation/keys')}>Change</Button></Row>
        <RecorderShortcut />
        <Row title="Take a screenshot">{settings.screenshots.shortcuts.area ? <Kbd keys={showKeys(settings.screenshots.shortcuts.area, info?.platform === 'darwin')} /> : <span className="hint">Off</span>}<Button kind="quiet" aria-label="Change the keys for screenshots" onClick={() => go('screenshots')}>Change</Button></Row>
      </div>
    </section>
  )
}

const Permissions = () => <div className="rows"><PermissionList names={['microphone', 'screen', 'accessibility', 'camera']} /></div>

const Files = () => (
  <section>
    <p className="hint">Short of space? Put the big files in a folder on another drive. Settings and dictated texts stay where they are.</p>
    <div className="rows"><StorageRow area="recordings" /><StorageRow area="models" /></div>
  </section>
)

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
    <Row title="Record the screen" hint={problem && <span className="bad" role="alert">{problem}</span>}>
      {asking ? <span role="status">Press the new keys</span> : shortcut ? <Kbd keys={showKeys(shortcut, mac)} /> : <span className="hint">Off</span>}
      {shortcut && !asking && <Button kind="quiet" onClick={() => void save({ recorder: { shortcut: '' } })}>Turn off</Button>}
      <Button kind="quiet" aria-label={asking ? undefined : 'Change the keys for screen recording'} onClick={() => setAsking(!asking)}>{asking ? 'Cancel' : shortcut ? 'Change' : 'Choose keys'}</Button>
    </Row>
  )
}

function Meetings() {
  const { settings, info } = useApp()
  const [name, setName] = useState(settings?.meetings.myName ?? '')
  if (!settings) return null
  const m = settings.meetings
  const set = (patch: Partial<typeof m>): void => void save({ meetings: patch })
  return (
    <section id="settings-meetings">
      <h2>Meetings</h2>
      <div className="rows">
        <Row title="Your name" hint="Shown beside what you said.">
          <input className="input" aria-label="Your name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && set({ myName: name.trim() })} />
        </Row>
        <Row title="Notice calls" hint={info?.wayland ? 'Offers to record when a call app uses the microphone. Window titles can’t be read on this desktop, so some calls are missed.' : 'Offers to record when a call starts. Never records by itself.'}>
          <Switch label="Notice calls" checked={m.detectCalls} onChange={(detectCalls) => set({ detectCalls })} />
        </Row>
        <Row title="Write a summary after each meeting"><Switch label="Write a summary after each meeting" checked={m.autoSummary} onChange={(autoSummary) => set({ autoSummary })} /></Row>
        <Row title="Keep the sound" hint="Off: only the text is kept once a meeting is transcribed."><Switch label="Keep the sound" checked={m.keepAudio} onChange={(keepAudio) => set({ keepAudio })} /></Row>
      </div>
    </section>
  )
}

function Browser() {
  const settings = useApp((s) => s.settings)
  const [status, setStatus] = useState<ExtensionStatus>()
  useEffect(() => {
    invoke('extension:status').then(setStatus, () => {})
    return on('extension:changed', setStatus)
  }, [])
  if (!settings) return null
  const names = status?.browsers ?? []
  const ready = names.length ? `Set up for ${names.join(', ')}.${status?.connected ? ' Connected.' : ''}` : 'No browser was found. It works with Chrome, Edge, Brave and Chromium.'
  return (
    <section id="settings-extension">
      <h2>Browser</h2>
      <div className="rows">
        <Row title="Chrome extension" hint={!settings.extension ? 'Notices Google Meet, Zoom and Teams calls as you join, and adds people’s names.' : status?.problem ?? ready}>
          {settings.extension && <Button kind="quiet" onClick={() => void invoke('app:openExternal', 'https://github.com/ShishirShastry/sayreel/tree/main/extension#readme')}>How to add it</Button>}
          <Switch label="Chrome extension" checked={settings.extension} onChange={(extension) => void save({ extension })} />
        </Row>
      </div>
    </section>
  )
}

function Templates() {
  const settings = useApp((s) => s.settings)
  const [templates, setTemplates] = useState<SummaryTemplate[]>([])
  const [edited, setEdited] = useState<SummaryTemplate | null>(null)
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
      <section>
        <div className="spread"><p className="hint">Say what you want in a summary, and it is written that way.</p><Button onClick={() => setEdited({ id: crypto.randomUUID(), name: '', prompt: '', builtIn: false })}><Icon name="plus" size={16} />New kind</Button></div>
        <div className="rows">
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
    <div className="rows">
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
    </div>
  )
}
