import { readSync } from 'node:fs'
import { workerData, type MessagePort } from 'node:worker_threads'

/**
 * Reads what the shell sends, in a thread of its own. Electron answers questions such as "where is the pointer?" at once,
 * so the main thread may sleep until its answer is here: such answers go through shared memory, all others are messages.
 */
const { waiting, port } = workerData as { waiting: Int32Array; port: MessagePort }

function take(size: number): Buffer | null {
  const all = Buffer.allocUnsafeSlow(size)
  let at = 0
  while (at < size) {
    try {
      const n = readSync(0, all, at, size - at, null)
      if (n === 0) return null
      at += n
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (code === 'EAGAIN') { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2); continue }
      if (code === 'EOF') return null
      throw error
    }
  }
  return all
}

for (;;) {
  const size = take(4)
  const all = size && take(size.readUInt32LE())
  if (!all) break
  const length = all.readUInt32LE()
  const head = JSON.parse(all.toString('utf8', 4, 4 + length)) as { t: string; id?: number }
  port.postMessage({ head, all, at: 4 + length }, [all.buffer as ArrayBuffer])
  if (head.t === 'result' && head.id === Atomics.load(waiting, 0)) {
    Atomics.store(waiting, 0, 0)
    Atomics.notify(waiting, 0)
  }
}
port.postMessage(null)
