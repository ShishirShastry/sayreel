import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { isWayland } from '../lib/input'

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => execFile(file, args, { timeout: 1500 }, (error, out) => (error ? reject(error) : resolve(out))))

/** Output of `lsappinfo info -only name`: "LSDisplayName"="Notes" */
export const parseMac = (out: string): string | undefined => /"(?:LSDisplayName|name)"\s*=\s*"([^"]+)"/i.exec(out)?.[1]
/** Output of `xprop WM_CLASS`: WM_CLASS(STRING) = "gnome-terminal-server", "Gnome-terminal" */
export const parseX11 = (out: string): string | undefined => /WM_CLASS[^=]*=\s*"([^"]*)"(?:,\s*"([^"]*)")?/.exec(out)?.slice(1).filter(Boolean).pop()

// Stays open between questions, because PowerShell takes about a second to start.
const script = `
$ErrorActionPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -Namespace K -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);'
while(($line=[Console]::In.ReadLine()) -ne $null){
  $n=''; $id=0
  [void][K.W]::GetWindowThreadProcessId([K.W]::GetForegroundWindow(),[ref]$id)
  if($id){ $n=(Get-Process -Id $id).ProcessName }
  [Console]::Out.WriteLine("app:$n")
}`
let shell: ChildProcess | undefined
let waiting: ((name?: string) => void)[] = []

function askWindows(): Promise<string | undefined> {
  if (!shell) {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    shell = child
    const gone = (): void => {
      if (shell !== child) return
      shell = undefined
      for (const done of waiting.splice(0)) done()
    }
    child.on('error', gone).on('exit', gone)
    child.stdin.on('error', gone)
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (line.startsWith('app:')) waiting.shift()?.(line.slice(4).trim() || undefined)
    })
  }
  return new Promise((resolve) => {
    waiting.push(resolve)
    shell!.stdin!.write('?\n')
  })
}

/** Name of the app in front, or nothing when the system does not tell. Never throws, never takes longer than a second. */
export async function frontApp(): Promise<string | undefined> {
  const ask = async (): Promise<string | undefined> => {
    if (process.platform === 'darwin') return parseMac(await run('/bin/sh', ['-c', 'lsappinfo info -only name "$(lsappinfo front)"']))
    if (process.platform === 'win32') return askWindows()
    if (isWayland()) return undefined
    const id = /0x[0-9a-f]+/i.exec(await run('xprop', ['-root', '_NET_ACTIVE_WINDOW']))?.[0]
    return id && Number(id) ? parseX11(await run('xprop', ['-id', id, 'WM_CLASS'])) : undefined
  }
  return Promise.race([ask().catch(() => undefined), new Promise<undefined>((r) => setTimeout(r, 1000))])
}

/** Starts what is slow to start. */
export const warmFrontApp = (): void => { if (process.platform === 'win32') void frontApp() }
export function closeFrontApp(): void {
  shell?.kill()
  shell = undefined
}
