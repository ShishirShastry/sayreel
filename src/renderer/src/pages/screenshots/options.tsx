import { useEffect, useRef, useState } from 'react'
import type { ShotKind } from '@shared/types'
import { invoke } from '@/lib/api'
import { showKeys, toAccelerator } from '@/pages/dictation/keys'
import { save, useApp } from '@/pages/settings/state'
import { Button, Dialog, Icon, Menu, Row, Switch, toastError } from '@/ui'

const names: Record<ShotKind, string> = { area: 'Shortcut for an area', window: 'Shortcut for a window', screen: 'Shortcut for a screen' }

export function Options({ open, onClose }: { open: boolean; onClose: () => void }) {
  const settings = useApp((s) => s.settings)
  const info = useApp((s) => s.info)
  const mac = info?.platform === 'darwin'
  const [folder, setFolder] = useState('')
  const [asking, setAsking] = useState<ShotKind | null>(null)
  const [wrong, setWrong] = useState('')
  const [problems, setProblems] = useState<Partial<Record<ShotKind, string>>>({})
  const shots = settings?.screenshots
  const latest = useRef(asking)
  latest.current = asking

  useEffect(() => { if (open) void invoke('screenshots:folder', 'keep').then(setFolder).catch(toastError) }, [open])
  useEffect(() => { if (open && !asking) void invoke('screenshots:problems').then(setProblems).catch(() => {}) }, [open, asking, shots?.shortcuts])
  useEffect(() => {
    if (!asking) return
    // Pressing a shortcut of the app must choose it here, not start something.
    void invoke('screenshots:pauseShortcuts', true)
    void invoke('dictation:pauseShortcuts', true).catch(() => {})
    const stop = (): void => { setAsking(null); setWrong('') }
    const key = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') return stop()
      const got = e.repeat ? null : toAccelerator(e, mac)
      if (!got) return
      if ('problem' in got) return setWrong(got.problem)
      if (latest.current) void save({ screenshots: { shortcuts: { [latest.current]: got.accelerator } } }).then(stop)
    }
    addEventListener('keydown', key, true)
    addEventListener('blur', stop)
    return () => {
      removeEventListener('keydown', key, true)
      removeEventListener('blur', stop)
      void invoke('screenshots:pauseShortcuts', false)
      void invoke('dictation:pauseShortcuts', false).catch(() => {})
    }
  }, [asking, mac])
  if (!shots) return null
  const choose = (to: 'pick' | 'standard'): void => void invoke('screenshots:folder', to).then(setFolder).catch(toastError)
  return (
    <Dialog open={open} title="Screenshot options" onClose={onClose} width={520}>
      <div className="shots-options">
        <Row title="Saved in" hint={<span className="shots-path" title={folder}>{folder}</span>}>
          {shots.folder && <Button kind="quiet" onClick={() => choose('standard')}>Reset</Button>}
          <Button onClick={() => choose('pick')}>Change</Button>
        </Row>
        <Row title="Show the pointer"><Switch label="Show the pointer in screenshots" checked={shots.pointer} onChange={(pointer) => void save({ screenshots: { pointer } })} /></Row>
        {(Object.keys(names) as ShotKind[]).map((k) => (
          <Row key={k} title={names[k]} hint={asking === k ? wrong || 'Press the new keys, or Escape' : problems[k]}>
            {shots.shortcuts[k] && asking !== k && <span className="keys">{showKeys(shots.shortcuts[k], mac).map((n) => <kbd key={n}>{n}</kbd>)}</span>}
            {asking === k ? <Button onClick={() => { setAsking(null); setWrong('') }}>Cancel</Button> : !shots.shortcuts[k] ? <Button onClick={() => setAsking(k)}>Choose</Button> : (
              <Menu label={names[k]} button={<Icon name="more" />} buttonClass="btn quiet icon" items={[
                { label: 'Change', icon: 'edit', onSelect: () => setAsking(k) }, { label: 'Turn off', icon: 'close', onSelect: () => void save({ screenshots: { shortcuts: { [k]: '' } } }) }
              ]} />
            )}
          </Row>
        ))}
        {info?.wayland && <p className="hint">On Wayland your desktop asks which screen or window to take, and may not allow shortcuts or the pointer. The button always works.</p>}
      </div>
    </Dialog>
  )
}
