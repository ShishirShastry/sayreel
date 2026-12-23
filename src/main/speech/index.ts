import { join, resolve } from 'node:path'
import type { Register } from '../context'
import { addModels } from '../models'
import { SpeechClient } from './client'
import { SpeechModels } from './models'
import { startWorker } from './process'

export const register: Register = (ctx) => {
  // A ready-made folder of models, for tests
  const root = process.env.KIROKU_MODELS ? resolve(process.env.KIROKU_MODELS) : join(ctx.paths.models, 'speech')
  const client = new SpeechClient(
    () => startWorker('recognize'),
    (language) => models.pick(ctx.settings.get().speechModel, language ?? ctx.settings.get().language)
  )
  const models: SpeechModels = new SpeechModels(root, () => client.stop('The speech model was removed.'))
  addModels(models)
  ctx.services.speech = {
    ready: () => client.ready(),
    warmUp: () => client.warmUp(),
    transcribe: (pcm, options = {}) => client.transcribe(pcm, withDefaults(options)),
    live: (options) => client.live(withDefaults(options))
  }
  /** What the caller leaves out comes from the settings. */
  const withDefaults = <T extends { language?: string; dictionary?: string[] }>(o: T): T => ({
    ...o, language: o.language ?? ctx.settings.get().language, dictionary: o.dictionary ?? ctx.settings.get().dictionary
  })
  ctx.onQuit(() => client.stop('The app is closing.'))
}
