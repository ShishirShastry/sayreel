import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { utilityProcess } from 'electron'
import type { Register } from '../context'
import { addModels } from '../models'
import { LlmClient } from './client'
import { TextModels } from './models'
import { createText } from './service'

function startWorker(): ReturnType<typeof utilityProcess.fork> {
  let here = dirname(fileURLToPath(import.meta.url))
  if (basename(here) === 'chunks') here = dirname(here)
  return utilityProcess.fork(join(here, 'llm-worker.js'), [], { serviceName: 'Text model', stdio: 'inherit' })
}

export const register: Register = (ctx) => {
  // A text model of one's own, for tests
  const own = process.env.SAYREEL_TEXT_MODEL
  const client = new LlmClient(startWorker, (use) => (use === 'translate' && models.translator()) || (own ?? models.pick(ctx.settings.get().textModel)))
  const models: TextModels = new TextModels(join(ctx.paths.models, 'text'), () => client.stop('The text model was removed.'))
  addModels(models)
  ctx.services.text = createText({ ready: client.ready, generate: (task, signal) => client.generate(task, signal), specialist: () => !!models.translator() })
  ctx.onQuit(() => client.stop('The app is closing.'))
}
