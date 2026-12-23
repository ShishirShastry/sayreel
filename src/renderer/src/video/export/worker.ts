import type { MicProfile } from './audio/clean'
import type { KnownMics } from './audio/mixer'
import type { FromWorker, ToWorker } from './index'
import { runExport, runMix, runSpeech } from './run'

const scope = self as unknown as { postMessage(message: FromWorker, transfer?: Transferable[]): void; onmessage: ((event: MessageEvent<ToWorker>) => void) | null }
const written = new Map<number, { yes(): void; no(error: Error): void }>()
let writes = 0
const mics = new Map<string, MicProfile | null>()
const known: KnownMics = {
  get: (key) => mics.get(key),
  set: (key, profile) => scope.postMessage({ type: 'mic', key, profile })
}

function write(data: Uint8Array, position: number): Promise<void> {
  const id = writes++
  const copy = data.slice()
  return new Promise((yes, no) => {
    written.set(id, { yes, no })
    scope.postMessage({ type: 'write', id, data: copy, position }, [copy.buffer])
  })
}

async function start(message: Exclude<ToWorker, { type: 'written' }>): Promise<void> {
  try {
    if (message.type !== 'speech') for (const [key, profile] of message.mics) mics.set(key, profile)
    if (message.type === 'export') {
      let sent = 0
      await runExport(message, {
        write,
        progress: (fraction) => {
          const now = performance.now()
          if (fraction < 1 && now - sent < 100) return
          sent = now
          scope.postMessage({ type: 'progress', fraction })
        },
        note: (text) => scope.postMessage({ type: 'note', text }),
        known,
        signal: new AbortController().signal // stopping ends the whole worker
      })
    } else if (message.type === 'mix')
      await runMix(message.project, message.cursor, message.rate, (data, at) =>
        scope.postMessage({ type: 'sound', data, at }, data.map((d) => d.buffer)),
        known
      )
    else {
      const data = await runSpeech(message.project)
      scope.postMessage({ type: 'sound', data: [data], at: 0 }, [data.buffer])
    }
    scope.postMessage({ type: 'done' })
  } catch (error) {
    scope.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}

scope.onmessage = ({ data: message }) => {
  if (message.type !== 'written') return void start(message)
  const waiting = written.get(message.id)
  written.delete(message.id)
  if (message.error === undefined) waiting?.yes()
  else waiting?.no(new Error(message.error))
}
scope.postMessage({ type: 'ready' })
