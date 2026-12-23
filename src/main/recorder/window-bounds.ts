import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { screen } from 'electron'
import type { Box } from './cursor'

/**
 * Follows where a window is, for the pointer. Electron can't tell, so each system is asked with a tool that comes with it.
 * onChange gets screen points, or null when the place is unknown.
 */
export function followWindow(sourceId: string, onChange: (box: Box | null) => void): () => void {
  const id = Number(/^window:(\d+):/.exec(sourceId)?.[1])
  if (!Number.isSafeInteger(id)) return () => {}
  let child: ChildProcess | undefined
  let timer: NodeJS.Timeout | undefined
  let over = false

  const run = (command: string, args: string[], onLine: (line: string) => void, onExit?: () => void): void => {
    child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    let rest = ''
    child.stdout!.setEncoding('utf8').on('data', (text: string) => {
      const lines = (rest + text).split('\n')
      rest = lines.pop()!
      if (!over) lines.forEach(onLine)
    })
    child.on('error', () => { if (!over) onChange(null) })
    child.on('close', () => { if (!over) onExit?.() })
  }
  const four = (line: string): Box | null => {
    const n = line.trim().split(' ').map(Number)
    return n.length === 4 && n.every(Number.isFinite) && n[2] > 0 && n[3] > 0 ? { x: n[0], y: n[1], width: n[2], height: n[3] } : null
  }

  if (process.platform === 'darwin') {
    run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macScript, String(id)], (line) => onChange(four(line)), () => onChange(null))
  } else if (process.platform === 'win32') {
    const encoded = Buffer.from(windowsScript.replace('WINDOW_ID', String(id)), 'utf16le').toString('base64')
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], (line) => {
      const box = four(line)
      onChange(box && screen.screenToDipRect(null, box))
    }, () => onChange(null))
  } else {
    // Our own program for Linux leaves out the shadow that some programs draw around their windows. The Tauri shell always uses it.
    let shadow = [0, 0, 0, 0]
    if (process.env.SAYREEL_SHELL) {
      execFile('xprop', ['-id', String(id), '_GTK_FRAME_EXTENTS'], (_, text) => {
        const n = /= ([\d, ]+)/.exec(text ?? '')?.[1].split(',').map(Number)
        if (n?.length === 4) shadow = n
      })
    }
    const ask = (): void => {
      let text = ''
      run('xwininfo', ['-id', String(id)], (line) => { text += `${line}\n` }, () => {
        const get = (name: string): number => Number(new RegExp(`${name}:\\s*(-?\\d+)`).exec(text)?.[1] ?? NaN)
        const [left, right, above, below] = shadow
        const box = four([get('Absolute upper-left X') + left, get('Absolute upper-left Y') + above, get('Width') - left - right, get('Height') - above - below].join(' '))
        const scale = screen.getPrimaryDisplay().scaleFactor
        onChange(box && { x: box.x / scale, y: box.y / scale, width: box.width / scale, height: box.height / scale })
        if (box) timer = setTimeout(ask, 400)
      })
    }
    ask()
  }
  return () => {
    over = true
    clearTimeout(timer)
    child?.kill()
  }
}

const macScript = `
ObjC.import('CoreGraphics'); ObjC.import('Foundation');
function run(argv) {
  const out = $.NSFileHandle.fileHandleWithStandardOutput;
  for (;;) {
    const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(8, Number(argv[0]))));
    const b = list && list[0] && list[0].kCGWindowBounds;
    const line = b ? [b.X, b.Y, b.Width, b.Height].join(' ') : 'gone';
    out.writeData($(line + '\\n').dataUsingEncoding($.NSUTF8StringEncoding));
    if (!b) return;
    delay(0.15);
  }
}`

const windowsScript = `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class W {
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Rt, B; }
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out R r, int s);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr v);
}
'@
[void][W]::SetProcessDpiAwarenessContext([IntPtr]-4)
$h = [IntPtr]WINDOW_ID
$r = New-Object W+R
while ($true) {
  [void][W]::SetThreadDpiAwarenessContext([IntPtr]-4)
  if ([W]::DwmGetWindowAttribute($h, 9, [ref]$r, 16) -ne 0) { [Console]::Out.WriteLine('gone'); break }
  [Console]::Out.WriteLine("$($r.L) $($r.T) $($r.Rt - $r.L) $($r.B - $r.T)")
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 150
}`
