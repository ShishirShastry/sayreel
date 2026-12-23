import { useState } from 'react'
import type { PermissionName } from '@shared/types'
import { invoke } from '@/lib/api'
import { Button, Icon, Row, toastError } from '@/ui'
import { permissionTexts, useApp, usePermissions } from './state'

export function PermissionList({ names }: { names: PermissionName[] }) {
  const [state, read] = usePermissions()
  const info = useApp((s) => s.info)
  const [asked, setAsked] = useState<PermissionName[]>([])
  if (!state || !info) return null
  const needed = names.filter((n) => state[n] !== 'not-needed')
  if (!needed.length) {
    return (
      <div className="ok-note"><Icon name="check" /><span>{info.platform === 'linux'
        ? info.wayland ? 'No permissions to set. Your desktop asks which screen to share each time you record.' : 'No permissions to set on this computer.'
        : 'Nothing to allow here.'}</span></div>
    )
  }
  const ask = (name: PermissionName): void => {
    setAsked((a) => [...a, name])
    invoke('permissions:request', name).then(read, toastError)
  }
  // macOS gives screen access to an app only when it starts.
  const restart = info.platform === 'darwin' && asked.includes('screen') && state.screen !== 'granted'
  // Nothing tells us whether Accessibility was refused, so it is always explained.
  const help = info.platform === 'darwin' ? needed.filter((n) => state[n] === 'denied' || (state[n] === 'ask' && (n === 'accessibility' || asked.includes(n)))) : []
  return (
    <>
      {needed.map((name) => (
        <Row key={name} title={permissionTexts[name].title} hint={permissionTexts[name].why}>
          {state[name] === 'granted'
            ? <span className="state ok"><Icon name="check" size={16} />Allowed</span>
            : <Button onClick={() => ask(name)}>{state[name] === 'denied' || asked.includes(name) ? 'Open system settings' : 'Allow'}</Button>}
        </Row>
      ))}
      {restart && <p className="note"><Icon name="info" size={16} />Turned it on? Quit Sayreel and open it again: macOS applies this one only at the start.</p>}
      {help.length > 0 && (
        <details className="permission-help">
          <summary>Turned on already, but still not allowed?</summary>
          <p>macOS sees each new version of Sayreel as a new app, so an old permission stops working even though its switch is on. Give it again once:</p>
          <ul>
            {help.filter((n) => n === 'screen' || n === 'accessibility').map((n) => (
              <li key={n}><strong>{permissionTexts[n].title}:</strong> in System Settings, under Privacy &amp; Security, open {n === 'screen' ? 'Screen & System Audio Recording' : 'Accessibility'}. Select Sayreel, press − to remove it, then press + and choose Sayreel in Applications.</li>
            ))}
            {help.filter((n) => n === 'microphone' || n === 'camera').map((n) => (
              <li key={n}><strong>{permissionTexts[n].title}:</strong> switch Sayreel off and on again under Privacy &amp; Security. If that doesn’t help, paste this into Terminal and macOS asks again: <code className="selectable">tccutil reset {n === 'camera' ? 'Camera' : 'Microphone'} app.sayreel.desktop</code></li>
            ))}
          </ul>
          <p>Then quit Sayreel and open it again.</p>
        </details>
      )}
    </>
  )
}
