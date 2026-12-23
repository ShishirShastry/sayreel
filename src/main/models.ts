import type { ModelInfo } from '@shared/types'
import type { Context } from './context'

/** Speech and text each bring their own models; this puts them behind one list. */
export interface ModelProvider {
  list(): ModelInfo[]
  download(id: string): Promise<void>
  cancel(id: string): void
  remove(id: string): Promise<void>
}

const providers: ModelProvider[] = []
let context: Context

const all = (): ModelInfo[] => providers.flatMap((p) => p.list())
const owner = (id: string): ModelProvider => {
  const found = providers.find((p) => p.list().some((m) => m.id === id))
  if (!found) throw new Error(`Unknown model: ${id}`)
  return found
}

export const addModels = (provider: ModelProvider): void => void providers.push(provider)
/** Call after any change of state or progress (at most a few times a second). */
export const modelsChanged = (): void => context.emit('models:changed', all())

export function register(ctx: Context): void {
  context = ctx
  ctx.handle('models:list', all)
  // Returns at once; progress and errors arrive through models:changed.
  ctx.handle('models:download', (id) => void owner(id).download(id).catch((e) => console.error('Download failed:', e)))
  ctx.handle('models:cancel', (id) => owner(id).cancel(id))
  ctx.handle('models:remove', (id) => owner(id).remove(id))
}
