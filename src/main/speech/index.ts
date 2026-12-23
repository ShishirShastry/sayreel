import { totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import type { Register } from '../context'
import { addModels } from '../models'
import { SpeechClient } from './client'
import { SpeechModels } from './models'
import { startWorker } from './process'

export const register: Register = (ctx) => {
  // A ready-made folder of models, for tests
  const root = process.env.SAYREEL_MODELS ? resolve(process.env.SAYREEL_MODELS) : join(ctx.paths.models, 'speech')
  const client = new SpeechClient(
    () => startWorker('recognize'),
    (language, live) => models.pick(ctx.settings.get().speechModel, language ?? ctx.settings.get().language, live)
  )
  const models: SpeechModels = new SpeechModels(root, () => client.stop('The speech model was removed.'))
  addModels(models)
  ctx.services.speech = {
    ready: () => client.ready(),
    warmUp: () => client.warmUp(),
    transcribe: (pcm, options = {}) => client.transcribe(pcm, withDefaults(options)),
    live: (options) => client.live(withDefaults(options))
  }
  /** The person's own name is said in most meetings. */
  const withName = (words: string[]): string[] => {
    const name = ctx.settings.get().meetings.myName.trim()
    return name.length > 2 && !words.includes(name) ? [...words, name] : words
  }
  /** What the caller leaves out comes from the settings. */
  const withDefaults = <T extends { language?: string; dictionary?: string[] }>(o: T): T => ({
    ...o, language: o.language ?? ctx.settings.get().language, dictionary: withName(o.dictionary ?? ctx.settings.get().dictionary)
  })
  // Loading takes a few seconds, so it is done before the first dictation, once the app itself has started.
  // On a computer with little memory the model loads when it is needed.
  const early = setTimeout(() => {
    if (totalmem() > 7e9) client.warmUp().catch((e) => console.error('Speech could not be loaded ahead:', e))
  }, 4000)
  ctx.onQuit(() => {
    clearTimeout(early)
    return client.stop('The app is closing.')
  })
}
