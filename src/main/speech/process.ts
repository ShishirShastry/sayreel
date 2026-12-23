import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { utilityProcess, type UtilityProcess } from 'electron'

/**
 * Starts src/main/speech/worker.ts in a process of its own. The native libraries need no search path: each looks in its own
 * folder first (a relative path inside the file on Linux and macOS, the folder of the .node file on Windows).
 */
export function startWorker(role: 'recognize' | 'unpack'): UtilityProcess {
  let here = dirname(fileURLToPath(import.meta.url))
  if (basename(here) === 'chunks') here = dirname(here)
  return utilityProcess.fork(join(here, 'speech-worker.js'), [role], { serviceName: role === 'unpack' ? 'Unpacking' : 'Speech recognition', stdio: 'inherit' })
}
