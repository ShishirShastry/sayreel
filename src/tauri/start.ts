import { Console } from 'node:console'
import { prepare } from './electron'

// The output carries the messages to the shell, so nothing else may write there.
globalThis.console = new Console(process.stderr, process.stderr)
const { pid, program, packaged, resources } = JSON.parse(process.env.SAYREEL_SHELL!) as { pid: number; program: string; packaged: boolean; resources: string }
process.env.SAYREEL_PROGRAM = program
// The windows belong to the shell's program, and that is what the app means by itself.
Object.defineProperty(process, 'pid', { value: pid })
if (packaged) Object.defineProperty(process, 'resourcesPath', { value: resources })

process.argv.splice(1, 1) // as in Electron: the program, then what it was given

await prepare()
await import('../main/index')
