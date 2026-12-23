import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { app, screen } from 'electron'
import { findHelper } from '../recorder/helper'
import type { Placed } from './geometry'

const run = (file: string, args: string[], env?: Record<string, string>): Promise<string> => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 3000, windowsHide: true, maxBuffer: 8e6, env: { ...process.env, ...env } }, (error, out) => (error ? reject(error) : resolve(out)))
})
const large = (w: Placed): boolean => w.bounds.width >= 40 && w.bounds.height >= 40

/**
 * Where the windows of other apps are, front to back, in screen points. Ids are as desktopCapturer gives them, up to the last colon.
 * Electron can't tell, so each system is asked with what comes with it. Empty when it can't be found out.
 */
export async function openWindows(): Promise<Placed[]> {
  try {
    const found = await (process.platform === 'darwin' ? onMac() : process.platform === 'win32' ? onWindows() : onX11())
    return found.filter(large)
  } catch (error) {
    console.warn('The places of the windows are unknown:', error)
    return []
  }
}

const macScript = `
ObjC.import('CoreGraphics');
function run() {
  const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0))) || [];
  return JSON.stringify(list.filter((w) => w.kCGWindowLayer === 0 && w.kCGWindowAlpha > 0).map((w) => ({
    id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, name: w.kCGWindowName || w.kCGWindowOwnerName || '',
    bounds: { x: w.kCGWindowBounds.X, y: w.kCGWindowBounds.Y, width: w.kCGWindowBounds.Width, height: w.kCGWindowBounds.Height } })));
}`
async function onMac(): Promise<Placed[]> {
  const all = JSON.parse(await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macScript])) as (Placed & { pid: number })[]
  return all.filter((w) => w.pid !== process.pid).map(({ id, name, bounds }) => ({ id: `window:${id}`, name, bounds }))
}

async function onWindows(): Promise<Placed[]> {
  const helper = findHelper({ platform: 'win32', packaged: app.isPackaged, resources: process.resourcesPath, node: process.execPath, roots: [app.getAppPath(), join(app.getAppPath(), '..', '..')], override: process.env.SAYREEL_CAPTURE_HELPER })
  if (!helper) return []
  const out = await run(helper.file, [...helper.args, '--list', '--exclude-pid', String(process.pid)], helper.env)
  const { windows } = JSON.parse(out.trim().split('\n')[0]) as { windows: (Placed & { title: string })[] }
  return windows.map((w) => ({ id: `window:${w.id}`, name: w.title, bounds: screen.screenToDipRect(null, w.bounds) }))
}

async function onX11(): Promise<Placed[]> {
  const ids = (await run('xprop', ['-root', '_NET_CLIENT_LIST_STACKING'])).match(/0x[0-9a-f]+/g) ?? []
  const scale = screen.getPrimaryDisplay().scaleFactor
  const all = await Promise.all(ids.reverse().map(async (id): Promise<Placed | null> => {
    const [info, props] = await Promise.all([run('xwininfo', ['-id', id]), run('xprop', ['-id', id, '_NET_WM_PID', '_NET_WM_NAME', 'WM_NAME', '_NET_WM_WINDOW_TYPE'])]).catch(() => ['', ''])
    const n = (name: string): number => Number(new RegExp(`${name}:\\s*(-?\\d+)`).exec(info)?.[1] ?? NaN) / scale
    const bounds = { x: n('Absolute upper-left X'), y: n('Absolute upper-left Y'), width: n('Width'), height: n('Height') }
    if (!/IsViewable/.test(info) || Object.values(bounds).some(Number.isNaN) || /_TYPE_(DESKTOP|DOCK)/.test(props)) return null
    if (Number(/_NET_WM_PID\(CARDINAL\) = (\d+)/.exec(props)?.[1]) === process.pid) return null
    return { id: `window:${Number(id)}`, name: /NAME\([^)]*\) = "(.*)"/.exec(props)?.[1] ?? '', bounds }
  }))
  return all.filter((w) => w !== null)
}
