import { useCallback, useEffect, useState } from 'react'
import type { ShotKind, ShotListItem } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { go } from '@/lib/route'
import { save, useApp, usePermissions } from '@/pages/settings/state'
import { Button, confirm, Empty, Icon, Menu, toast, toastError } from '@/ui'
import { readEdit } from './edit'
import Editor from './editor'
import { Options } from './options'
import { decode, encode, render } from './render'
import './screenshots.css'

/** The picture as the person left it, with their edits */
export async function copyShot(id: string): Promise<void> {
  const { shot, png, edit } = await invoke('screenshots:get', id)
  if (!edit) await invoke('screenshots:copy', id)
  else {
    const image = await decode(png)
    await invoke('files:copyImage', await encode(render(image, readEdit(edit), { scale: shot.scale }), 'png'))
    image.close()
  }
  toast('Copied', { kind: 'ok' })
}
export async function deleteShot(item: { id: string; name: string }): Promise<boolean> {
  if (!(await confirm({ title: 'Delete this screenshot?', text: `“${item.name}” moves to the bin.`, action: 'Delete', danger: true }))) return false
  try { await invoke('screenshots:delete', item.id) } catch (e) { toastError(e); return false }
  return true
}

const kinds: [ShotKind, string][] = [['area', 'Area'], ['window', 'Window'], ['screen', 'Screen']]
const page = 24

export default function Page({ id }: { id?: string }) {
  return id ? <Editor key={id} id={id} /> : <Library />
}

function Library() {
  const settings = useApp((s) => s.settings)
  const [kind, setKind] = useState<ShotKind>(() => kinds.find(([k]) => k === localStorage.getItem('shot-kind'))?.[0] ?? 'area')
  const [limit, setLimit] = useState(page)
  const [shots, setShots] = useState<{ items: ShotListItem[]; total: number } | null>(null)
  const [setup, setSetup] = useState(false)
  const [permissions, readPermissions] = usePermissions()
  const load = useCallback(() => void invoke('screenshots:list', limit).then(setShots).catch(toastError), [limit])
  useEffect(() => {
    load()
    // Files may have been moved or deleted in their folder meanwhile.
    addEventListener('focus', load)
    const off = on('screenshots:changed', load)
    return () => { off(); removeEventListener('focus', load) }
  }, [load])
  const take = (): void => void invoke('screenshots:take', kind).catch(toastError)
  const delay = settings?.screenshots.delay ?? 0
  const locked = permissions && permissions.screen !== 'granted' && permissions.screen !== 'not-needed'
  return (
    <div className="shots">
      <header className="shots-head">
        <h1>Screenshots</h1>
        <Button kind="quiet" onClick={() => setSetup(true)}>Options</Button>
      </header>
      {locked ? (
        <Empty title="Sayreel may not see your screen yet"><p>macOS asks once. After you allow it, the app may have to be opened again.</p>
          <Button kind="primary" onClick={() => void invoke('permissions:request', 'screen').then(readPermissions).catch(toastError)}>Allow</Button></Empty>
      ) : (
        <section className="shots-take" aria-label="New screenshot">
          <div className="segmented" role="group" aria-label="What to take">
            {kinds.map(([k, label]) => <button type="button" key={k} aria-pressed={k === kind} onClick={() => { setKind(k); localStorage.setItem('shot-kind', k) }}>{label}</button>)}
          </div>
          <Button kind="primary" className="shots-go" onClick={take}>Take a screenshot</Button>
          <Menu label="Timer" align="start" buttonClass="btn quiet" button={<><Icon name="clock" size={16} />{delay ? `${delay} s` : 'No timer'}</>}
            items={[0, 3, 10].map((s) => ({ label: s ? `${s} seconds` : 'No timer', checked: s === delay, onSelect: () => void save({ screenshots: { delay: s } }) }))} />
        </section>
      )}
      {shots && !shots.items.length && !locked && <p className="shots-none">Your screenshots appear here. Each one is copied and saved right away.</p>}
      {!!shots?.items.length && (
        <ul className="shots-grid" aria-label="Recent screenshots">
          {shots.items.map((s) => (
            <li key={s.id}>
              <button type="button" className="shots-open" aria-label={`Edit ${s.name}`} onClick={() => go(`screenshots/${s.id}`)}>{s.thumbnail && <img src={s.thumbnail} alt="" loading="lazy" />}</button>
              <div className="shots-line">
                <span title={s.name}>{new Date(s.createdAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                <Button kind="quiet" icon aria-label={`Copy ${s.name}`} title="Copy" onClick={() => void copyShot(s.id).catch(toastError)}><Icon name="copy" size={16} /></Button>
                <Menu label={`More for ${s.name}`} items={[
                  { label: 'Edit', icon: 'edit', onSelect: () => go(`screenshots/${s.id}`) },
                  { label: 'Show in folder', icon: 'folder', onSelect: () => void invoke('screenshots:show', s.id).catch(toastError) },
                  '-', { label: 'Delete', icon: 'trash', danger: true, onSelect: () => void deleteShot(s) }
                ]} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {shots && shots.total > shots.items.length && <Button className="shots-more" onClick={() => setLimit((n) => n + page * 2)}>Show more</Button>}
      <Options open={setup} onClose={() => setSetup(false)} />
    </div>
  )
}
