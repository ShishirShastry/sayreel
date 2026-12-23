import { createRequire } from 'node:module'
import { basename, delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { utilityProcess, type UtilityProcess } from 'electron'

/** Folder of the native libraries. In a packaged app they lie outside the archive, where the system can open them. */
function libraryFolder(): string | null {
  const system = process.platform === 'win32' ? 'win' : process.platform
  try {
    const require = createRequire(createRequire(import.meta.url).resolve('sherpa-onnx-node'))
    return dirname(require.resolve(`sherpa-onnx-${system}-${process.arch}/package.json`)).replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked')
  } catch {
    return null
  }
}

/** Starts src/main/speech/worker.ts in a process of its own. */
export function startWorker(role: 'recognize' | 'unpack'): UtilityProcess {
  let here = dirname(fileURLToPath(import.meta.url))
  if (basename(here) === 'chunks') here = dirname(here)
  const env: Record<string, string | undefined> = { ...process.env }
  const libraries = libraryFolder()
  // The libraries find each other by themselves; this helps where a system's own older copy would come first.
  // It has to be set before the process starts, or Linux ignores it.
  const name = process.platform === 'win32' ? (Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'Path') : 'LD_LIBRARY_PATH'
  if (libraries && process.platform !== 'darwin') env[name] = [libraries, env[name]].filter(Boolean).join(delimiter)
  return utilityProcess.fork(join(here, 'speech-worker.js'), [role], { env: env as Record<string, string>, serviceName: role === 'unpack' ? 'Unpacking' : 'Speech recognition', stdio: 'inherit' })
}
