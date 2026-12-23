import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** Electron can't leave the pointer out of a recording. These small programs (native/) can; see native/PROTOCOL.md. */
export interface HelperCommand { file: string; args: string[]; env?: Record<string, string> }

export interface HelperOptions {
  /** A number, or on Windows also a point "x,y" inside the screen, in physical pixels */
  target: { display: string } | { window: string }
  fps: number
  output: string
  /** The windows of this process are left out, where the system can do that */
  excludePid?: number
}

export interface HelperStart { startedAt: number; width: number; height: number }

type Message =
  | { type: 'ready'; width: number; height: number; codec?: string }
  | ({ type: 'started' } & HelperStart)
  | { type: 'stopped'; duration: number; reason?: string }
  | { type: 'error'; code: string; message: string }

export class HelperError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

/** The program for this system, or null. `override` is a program or a Node script, for tests. */
export function findHelper(o: { platform: string; packaged: boolean; resources: string; roots: string[]; node: string; override?: string }): HelperCommand | null {
  if (o.override && !o.packaged) {
    return /\.[cm]?js$/.test(o.override) ? { file: o.node, args: [o.override], env: { ELECTRON_RUN_AS_NODE: '1' } } : { file: o.override, args: [] }
  }
  const [folder, name] = o.platform === 'darwin' ? ['mac', 'screen-capture'] : o.platform === 'win32' ? ['win', 'screen-capture.exe']
    // Only the Tauri shell needs one on Linux.
    : o.platform === 'linux' && process.env.SAYREEL_SHELL ? ['linux', 'screen-capture'] : []
  if (!folder || !name) return null
  const places = o.packaged ? [join(o.resources, 'bin', name)] : o.roots.map((r) => join(r, 'native', 'bin', folder, name))
  const file = places.find((p) => existsSync(p))
  return file ? { file, args: [] } : null
}

/** One recording by a helper program. Nothing is written before the first resume(). */
export class HelperRun {
  /** The picture is there and the file can be written. Rejects when the program can't do it. */
  readonly ready: Promise<{ width: number; height: number }>
  /** The program is gone. Holds what went wrong, or undefined after a normal end. Never rejects. */
  readonly ended: Promise<HelperError | undefined>
  /** Length of the finished file in seconds */
  duration?: number
  private child: ChildProcess
  private problem?: HelperError
  private finished = false
  private stopping = false
  private exited = false

  constructor(command: HelperCommand, o: HelperOptions, private onStarted: (info: HelperStart) => void, readyWithin = 8000) {
    const [kind, id] = 'display' in o.target ? ['--display', o.target.display] : ['--window', o.target.window]
    const args = [...command.args, kind, id, '--fps', String(o.fps), '--output', o.output, '--wait']
    if (o.excludePid) args.push('--exclude-pid', String(o.excludePid))
    this.child = spawn(command.file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...command.env } })
    // Writing to a program that has just ended is not a problem of its own.
    this.child.stdin!.on('error', () => {})

    let isReady!: (info: { width: number; height: number }) => void
    let notReady!: (error: HelperError) => void
    this.ready = new Promise((resolve, reject) => { isReady = resolve; notReady = reject })
    this.ready.catch(() => {})
    const late = setTimeout(() => {
      this.problem ??= new HelperError('timeout', 'No picture arrived in time.')
      notReady(this.problem)
      this.kill()
    }, readyWithin)

    let rest = ''
    this.child.stdout!.setEncoding('utf8').on('data', (text: string) => {
      const lines = (rest + text).split('\n')
      rest = lines.pop()!
      for (const line of lines) {
        const m = read(line)
        if (m?.type === 'ready') {
          clearTimeout(late)
          isReady(m)
        } else if (m?.type === 'started') this.onStarted(m)
        else if (m?.type === 'stopped') {
          this.finished = true
          this.duration = m.duration
          if (!this.stopping) this.problem ??= new HelperError(m.reason ?? 'ended', 'The screen or window was closed.')
        } else if (m?.type === 'error') {
          this.problem = new HelperError(m.code, m.message)
          notReady(this.problem)
        }
      }
    })
    let log = ''
    this.child.stderr!.setEncoding('utf8').on('data', (text: string) => { log = (log + text).slice(-2000) })

    this.ended = new Promise((resolve) => {
      const end = (error?: HelperError): void => {
        if (this.exited) return
        this.exited = true
        clearTimeout(late)
        const problem = this.problem ?? error
        if (problem) console.warn(`Screen recording program: ${problem.code}: ${problem.message}`, log.trim())
        notReady(problem ?? new HelperError('ended', 'It ended before it began.'))
        resolve(problem)
      }
      this.child.once('error', (e) => end(new HelperError('spawn', e.message)))
      // 'close' comes after the last output, 'exit' may not.
      this.child.once('close', (code, signal) => end(this.finished ? undefined : new HelperError('crash', `It ended early (${signal ?? code}).`)))
    })
  }

  // Each command carries its moment (Date.now()), so the time it takes to arrive makes no difference.
  pause(at: number): void { this.send('pause', at) }
  resume(at: number): void { this.send('resume', at) }
  stop(at: number): void {
    if (this.stopping) return
    this.stopping = true
    this.send('stop', at)
  }

  /** Waits for the finished file. A program that hangs is ended; its file can be read up to there. */
  async finish(at: number, within = 30_000): Promise<HelperError | undefined> {
    this.stop(at)
    const timer = setTimeout(() => {
      this.problem ??= new HelperError('timeout', 'The file was not finished in time.')
      this.kill()
    }, within)
    const problem = await this.ended
    clearTimeout(timer)
    return problem
  }

  /** Ends it at once and waits until the file is free */
  async kill(): Promise<void> {
    this.stopping = true
    if (!this.exited) this.child.kill('SIGKILL')
    await this.ended
  }

  private send(command: string, at: number): void {
    if (!this.exited && this.child.stdin!.writable) this.child.stdin!.write(`${command} ${Math.round(at)}\n`)
  }
}

function read(line: string): Message | null {
  try {
    const m = JSON.parse(line) as Message
    if (m.type === 'started' && !(Number.isFinite(m.startedAt) && m.width > 0 && m.height > 0)) return null
    return m && typeof m === 'object' ? m : null
  } catch {
    return null
  }
}
