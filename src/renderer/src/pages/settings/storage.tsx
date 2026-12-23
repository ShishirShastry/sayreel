import { useEffect, useState } from 'react'
import type { StorageName } from '@shared/types'
import { invoke } from '@/lib/api'
import { Button, Icon, Menu, Row, toastError } from '@/ui'
import { bytes, readStorage, useApp } from './state'

const texts: Record<StorageName, string> = { models: 'Models', recordings: 'Meetings and videos' }

/** Where big files are kept, and a way to put them on another drive. simple: one button, for the first steps. */
export function StorageRow({ area, simple }: { area: StorageName; simple?: boolean }) {
  const { storage, models } = useApp()
  const [busy, setBusy] = useState(false)
  const states = models?.map((m) => m.state).join()
  useEffect(() => void readStorage(), [states])
  const s = storage?.[area]
  if (!s) return null
  const set = async (to: 'pick' | 'standard' | 'keep'): Promise<void> => {
    setBusy(true)
    await invoke('app:setStorage', area, to).catch(toastError)
    await readStorage()
    setBusy(false)
  }
  const room = [s.used > 1e6 && `${bytes(s.used)} used`, s.free !== null && `${bytes(s.free)} free on this drive`].filter(Boolean).join(', ')
  return (
    <>
      <Row title={simple ? `Folder for ${texts[area].toLowerCase()}` : texts[area]} hint={<><span className="selectable path">{s.folder}</span><br />{room}</>}>
        <Button disabled={busy} onClick={() => void set('pick')}>Change folder</Button>
        {!simple && <Menu label={`More for ${texts[area].toLowerCase()}`} items={[
          { label: 'Show folder', icon: 'folder', onSelect: () => void invoke('app:showInFolder', s.folder).catch(toastError) },
          { label: 'Use the standard folder', icon: 'undo', disabled: s.standard, onSelect: () => void set('standard') }
        ]} />}
      </Row>
      {s.next && (
        <div className="move" role="status">
          <Icon name="info" />
          <div><strong>{s.used > 1e6 ? 'Moves when Sayreel restarts' : 'Used once Sayreel restarts'}</strong><p className="hint path">{s.next}{s.nextFree !== null && `, ${bytes(s.nextFree)} free`}</p></div>
          <Button kind="quiet" onClick={() => void set('keep')}>Undo</Button>
          <Button kind="primary" onClick={() => void invoke('app:restart').catch(toastError)}>Restart now</Button>
        </div>
      )}
    </>
  )
}
