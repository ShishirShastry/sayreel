import type { LlamaChatSession, LlamaContext, LlamaModel } from 'node-llama-cpp'
import { grammarFor } from './grammar'
import type { FromWorker, Task, ToWorker } from './protocol'

/**
 * Runs in a process of its own, so that a crash or a full memory never takes the app down.
 * The main process ends it after a few idle minutes, which frees all memory at once.
 */
const CONTEXT = 8192
const port = process.parentPort
const send = (m: FromWorker): void => port.postMessage(m)

let loaded: { path: string; model: LlamaModel; context: LlamaContext; session: LlamaChatSession } | null = null

async function load(path: string): Promise<NonNullable<typeof loaded>> {
  if (loaded?.path === path) return loaded
  const old = loaded
  loaded = null
  await old?.context.dispose()
  await old?.model.dispose()
  const kit = await import('node-llama-cpp')
  const open = async (gpu: 'auto' | false): Promise<NonNullable<typeof loaded>> => {
    // Only the ready-made libraries that come with the app: never download or compile anything.
    const llama = await kit.getLlama({ gpu, build: 'never', skipDownload: true, progressLogs: false, logLevel: kit.LlamaLogLevel.error })
    const model = await llama.loadModel({ modelPath: path })
    try {
      const context = await model.createContext({ contextSize: { min: 2048, max: Math.min(CONTEXT, model.trainContextSize) } })
      // Qwen and Gemma think aloud before they answer unless told otherwise, which takes far too long here. Others bring their own format.
      const kind = model.fileInfo.metadata.general.architecture
      const chatWrapper = kind.startsWith('qwen') ? new kit.QwenChatWrapper({ variation: '3.5', thoughts: 'discourage' })
        : kind.startsWith('gemma4') ? new kit.Gemma4ChatWrapper({ reasoning: false }) : 'auto'
      return { path, model, context, session: new kit.LlamaChatSession({ contextSequence: context.getSequence(), chatWrapper }) }
    } catch (error) {
      await model.dispose()
      throw error
    }
  }
  loaded = await open('auto').catch((error) => {
    console.error('Text model without graphics card:', error)
    return open(false)
  })
  return loaded
}

async function generate(path: string, task: Task, signal: AbortSignal): Promise<Pick<Extract<FromWorker, { type: 'done' }>, 'text' | 'cut'> | 'too-long'> {
  const { model, context, session } = await load(path)
  signal.throwIfAborted()
  // Checked here, because otherwise the beginning of the text would silently be dropped.
  const input = model.tokenize(task.system).length + model.tokenize(task.user).length
  if (input + task.maxTokens + 100 > context.contextSize) return 'too-long'
  session.setChatHistory(task.system ? [{ type: 'system', text: task.system }] : [])
  const rules = task.schema ? grammarFor(task.schema) : task.grammar
  const grammar = rules ? await model.llama.createGrammar({ grammar: rules }) : undefined
  const { responseText, stopReason } = await session.promptWithMeta(task.user, {
    maxTokens: task.maxTokens, signal, temperature: 0.2, topP: 0.9, trimWhitespaceSuffix: true,
    // The likeliest word each time. Names and numbers come back in a translation; nothing may push them out.
    ...(task.use === 'translate' ? { temperature: 0, repeatPenalty: false as const } : {}),
    ...(grammar ? { grammar } : {})
  })
  return { text: responseText, cut: stopReason === 'maxTokens' }
}

const stops = new Map<number, AbortController>()
let queue = Promise.resolve()

port.on('message', ({ data }: { data: ToWorker }) => {
  if (data.type === 'cancel') return stops.get(data.job)?.abort(new Error('Cancelled'))
  const stop = new AbortController()
  stops.set(data.job, stop)
  // One at a time: the model has room for one text.
  queue = queue.then(async () => {
    const { job } = data
    try {
      if (data.type === 'load') {
        await load(data.model)
        return send({ type: 'done', job, text: '', cut: false })
      }
      if (stop.signal.aborted) throw stop.signal.reason
      const result = await generate(data.model, data.task, stop.signal)
      if (result === 'too-long') send({ type: 'error', job, message: 'The text is too long for the model.', code: 'too-long' })
      else send({ type: 'done', job, ...result })
    } catch (error) {
      send({ type: 'error', job, message: error instanceof Error ? error.message : String(error) })
    } finally {
      stops.delete(job)
    }
  })
})
