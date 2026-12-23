import { create } from 'zustand'
import type { VideoProject } from '@shared/types'
import { invoke } from '@/lib/api'
import { errorText, toast, toastError } from '@/ui'
import { exportShape, exportVideo, fileKind, soundOnly, type ExportOptions } from '@/video/export'
import { bitsFor, videoBitrate } from '@/video/export/encoders'
import { totalOf } from './edit'
import { get, project } from './store'
import { captionCues, toSrt, withShownWords } from './transcript-edit'

/** One export at a time. It goes on when the editor is closed. */
interface Exporting {
  phase: 'idle' | 'running' | 'done' | 'error'
  title: string
  progress: number
  startedAt: number
  path?: string
  note?: string
  error?: string
  stop?: () => void
}
export const useExport = create<Exporting>(() => ({ phase: 'idle', title: '', progress: 0, startedAt: 0 }))

export async function startExport(options: ExportOptions): Promise<void> {
  if (useExport.getState().phase === 'running') return
  const { cursor } = get()
  const p = project()
  let target: { token: string; path: string } | null = null
  const abort = new AbortController()
  try {
    target = await invoke('files:beginSave', p.title || 'Video', fileKind(options.format))
    if (!target) return
    const { token, path } = target
    useExport.setState({ phase: 'running', title: p.title, progress: 0, startedAt: Date.now(), path, note: undefined, error: undefined, stop: () => abort.abort() }, true)
    await exportVideo(withShownWords(p), cursor, options, { write: (data, position) => invoke('files:write', token, data, position) }, {
      signal: abort.signal,
      onProgress: (progress) => useExport.setState({ progress }),
      onNote: (note) => useExport.setState({ note })
    })
    target = null
    await invoke('files:endSave', token, true)
    useExport.setState({ phase: 'done', progress: 1 })
    if (!document.querySelector('.export')) toast(`${p.title || 'The video'} is saved.`, { kind: 'ok', action: { label: 'Show in folder', run: () => void invoke('app:showInFolder', path) } })
  } catch (error) {
    if (target) await invoke('files:endSave', target.token, false).catch(() => {})
    if (abort.signal.aborted) return useExport.setState({ phase: 'idle' })
    useExport.setState({ phase: 'error', error: errorText(error) })
    if (!document.querySelector('.export')) toastError(error)
  }
}

/** A guess in bytes. How well the pictures shrink depends on what they show. */
export function estimate(p: VideoProject, options: ExportOptions): number {
  const { format, quality } = options
  const size = exportShape(p, options)
  const seconds = totalOf(p.clips)
  if (format === 'wav') return seconds * 48_000 * 4
  if (format === 'gif') return size.width * size.height * size.fps * seconds * { small: 0.03, good: 0.05, best: 0.08 }[quality]
  const sound = p.mic || p.system || p.audio.music ? { small: 128e3, good: 160e3, best: 192e3 }[quality] : 0
  const picture = soundOnly(format) ? 0 : videoBitrate(size, quality) * (format === 'hevc' ? bitsFor.hevc! : format === 'webm' ? bitsFor.vp9! : 1)
  return ((picture + sound) * seconds) / 8
}

const blobOf = async (canvas: OffscreenCanvas): Promise<Uint8Array> => new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())

export async function copyFrame(): Promise<void> {
  try {
    const { player } = get()
    if (!player) return
    await invoke('files:copyImage', await blobOf(await player.still(Math.min(2160, Math.max(1080, project().screen.height)))))
    toast('This frame is copied as a picture.', { kind: 'ok' })
  } catch (error) {
    toastError(error)
  }
}

export async function saveCaptions(): Promise<void> {
  const p = project()
  if (!p.transcript) return
  const cues = captionCues(p.transcript, p.clips)
  if (!cues.length) return void toast('There are no words to save.')
  try {
    const target = await invoke('files:beginSave', p.title || 'Video', 'srt')
    if (!target) return
    let ok = false
    try {
      await invoke('files:write', target.token, new TextEncoder().encode(toSrt(cues)), 0)
      ok = true
    } finally {
      await invoke('files:endSave', target.token, ok)
    }
    toast('The captions are saved.', { kind: 'ok', action: { label: 'Show in folder', run: () => void invoke('app:showInFolder', target.path) } })
  } catch (error) {
    toastError(error)
  }
}

/** Small picture for lists, from what the preview shows now */
export async function saveThumbnail(id: string, canvas: HTMLCanvasElement): Promise<void> {
  if (canvas.width < 2 || canvas.height < 2) return
  const scale = Math.min(1, 640 / Math.max(canvas.width, canvas.height))
  const small = new OffscreenCanvas(Math.round(canvas.width * scale), Math.round(canvas.height * scale))
  const ctx = small.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(canvas, 0, 0, small.width, small.height)
  await invoke('projects:thumbnail', id, await blobOf(small))
}
