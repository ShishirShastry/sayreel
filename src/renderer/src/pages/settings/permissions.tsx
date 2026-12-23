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
  return (
    <>
      {needed.map((name) => (
        <Row key={name} title={permissionTexts[name].title} hint={permissionTexts[name].why}>
          {state[name] === 'granted'
            ? <span className="state ok"><Icon name="check" size={16} />Allowed</span>
            : <Button onClick={() => ask(name)}>{state[name] === 'denied' || asked.includes(name) ? 'Open system settings' : 'Allow'}</Button>}
        </Row>
      ))}
      {restart && <p className="note"><Icon name="info" size={16} />Turned it on? Quit Kiroku and open it again: macOS applies this one only at the start.</p>}
    </>
  )
}
