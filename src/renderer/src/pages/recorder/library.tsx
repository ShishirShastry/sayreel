import { useEffect, useRef, useState } from 'react'
import { mediaUrl } from '@shared/api'
import type { VideoProjectListItem } from '@shared/types'
import { invoke, on } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, confirm, Dialog, Field, Icon, Menu, time, toastError } from '@/ui'

/** Imported and recovered videos have no picture yet, so take one from the video. */
async function makeThumbnail(id: string): Promise<void> {
  const { project } = await invoke('projects:get', id)
  const video = document.createElement('video')
  video.crossOrigin = 'anonymous'
  video.muted = true
  try {
    await new Promise<void>((resolve, reject) => {
      video.onseeked = () => resolve()
      video.onerror = () => reject(new Error('The video could not be read.'))
      video.onloadedmetadata = () => { video.currentTime = Math.min(1, (video.duration || 0) / 2) }
      setTimeout(reject, 15_000, new Error('The video took too long to open.'))
      video.src = mediaUrl('projects', id, project.screen.file)
    })
    const { x, y, width, height } = project.crop
    const [w, h] = [video.videoWidth * width, video.videoHeight * height]
    const canvas = new OffscreenCanvas(Math.round(Math.min(960, w)), Math.max(1, Math.round((Math.min(960, w) * h) / w)))
    canvas.getContext('2d')!.drawImage(video, video.videoWidth * x, video.videoHeight * y, w, h, 0, 0, canvas.width, canvas.height)
    await invoke('projects:thumbnail', id, new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()))
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}

const when = (iso: string): string => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

export function Library() {
  const [items, setItems] = useState<VideoProjectListItem[] | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null)
  const tried = useRef(new Set<string>())
  useEffect(() => {
    let live = true
    const load = (): void => void invoke('projects:list').then((list) => { if (live) setItems(list) }).catch(toastError)
    load()
    const off = on('projects:changed', load)
    return () => { live = false; off() }
  }, [])
  useEffect(() => {
    void (async () => {
      for (const item of items ?? []) {
        if (item.thumbnail || tried.current.has(item.id)) continue
        tried.current.add(item.id)
        await makeThumbnail(item.id).catch((e) => console.warn('No picture for', item.id, e))
      }
    })()
  }, [items])

  const remove = async (item: VideoProjectListItem): Promise<void> => {
    if (await confirm({ title: 'Delete this video?', text: `“${item.title}” and its recording move to the bin.`, action: 'Delete', danger: true })) {
      await invoke('projects:delete', item.id).catch(toastError)
    }
  }
  const rename = async (): Promise<void> => {
    const title = renaming?.title.trim()
    if (!renaming || !title) return
    try {
      const { project } = await invoke('projects:get', renaming.id)
      await invoke('projects:save', { ...project, title })
      setRenaming(null)
    } catch (e) { toastError(e) }
  }

  if (!items) return null
  return (
    <section aria-label="Your videos">
      <header className="rec-head"><h2>Your videos</h2>
        <Button kind="quiet" onClick={() => void invoke('projects:importVideo').then((id) => { if (id) go(`editor/${id}`) }).catch(toastError)}>Open a video file</Button></header>
      {!items.length && <p className="hint">They show up here and stay on this computer.</p>}
      <ul className="rec-list">
        {items.map((item) => (
          <li key={item.id} className="rec-item">
            <button type="button" className="rec-open" aria-label={`Open ${item.title}`} onClick={() => go(`editor/${item.id}`)}>
              {item.thumbnail ? <img src={item.thumbnail} alt="" loading="lazy" /> : <Icon name="recorder" size={28} />}
              <span className="rec-length">{time(item.duration)}</span>
            </button>
            <div className="rec-meta">
              <div><div className="rec-title" title={item.title}>{item.title}</div><div className="hint">{when(item.createdAt)}</div></div>
              <Menu label={`More for ${item.title}`} items={[
                { label: 'Rename', icon: 'edit', onSelect: () => setRenaming({ id: item.id, title: item.title }) },
                { label: 'Delete', icon: 'trash', danger: true, onSelect: () => void remove(item) }
              ]} />
            </div>
          </li>
        ))}
      </ul>
      <Dialog open={!!renaming} title="Rename video" onClose={() => setRenaming(null)} actions={<>
        <Button onClick={() => setRenaming(null)}>Cancel</Button>
        <Button kind="primary" disabled={!renaming?.title.trim()} onClick={() => void rename()}>Rename</Button>
      </>}>
        <Field label="Name"><input className="input" autoFocus maxLength={120} value={renaming?.title ?? ''}
          onChange={(e) => setRenaming((r) => r && { ...r, title: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') void rename() }} /></Field>
      </Dialog>
    </section>
  )
}
