import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import host from './host.cjs?raw'

/** Follows from "key" in extension/manifest.json */
export const EXTENSION_ID = 'mbmjppbdjffhgmcpooibaijlpejdhhek'
export const HOST = 'app.sayreel.desktop'

interface Browser { name: string; /** Its folder of settings, or its place in the registry */ at: string }

/** Browsers that can use the extension, by where each looks for programs like ours */
export function browsers(platform: NodeJS.Platform = process.platform, home = homedir(), env: NodeJS.ProcessEnv = process.env): Browser[] {
  const names = ['Chrome', 'Edge', 'Brave', 'Chromium']
  const places = platform === 'win32' ? ['Google\\Chrome', 'Microsoft\\Edge', 'BraveSoftware\\Brave-Browser', 'Chromium']
    : platform === 'darwin' ? ['Google/Chrome', 'Microsoft Edge', 'BraveSoftware/Brave-Browser', 'Chromium']
      : ['google-chrome', 'microsoft-edge', 'BraveSoftware/Brave-Browser', 'chromium']
  const root = platform === 'win32' ? 'HKCU\\Software' : platform === 'darwin' ? join(home, 'Library/Application Support') : env.XDG_CONFIG_HOME || join(home, '.config')
  return places.map((place, i) => ({ name: names[i], at: platform === 'win32' ? `${root}\\${place}` : join(root, place) }))
}

const registry = (...args: string[]): Promise<boolean> =>
  new Promise((resolve) => execFile('reg.exe', args, { windowsHide: true, timeout: 5000 }, (error) => resolve(!error)))

const shell = (s: string): string => `'${s.replaceAll('\'', `'\\''`)}'`

/** What the browser starts: our own program as plain Node, with the host file beside it. */
export const wrapper = (program: string, folder: string, platform: NodeJS.Platform = process.platform): string =>
  platform === 'win32'
    ? `@echo off\r\nchcp 65001 >nul\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${program.replaceAll('%', '%%')}" "%~dp0host.cjs"\r\n`
    : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shell(program)} ${shell(join(folder, 'host.cjs'))}\n`

/** Makes the app known to every browser that is there. Returns their names. */
export async function install(folder: string, program: string): Promise<string[]> {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const windows = process.platform === 'win32'
  const start = join(folder, windows ? 'host.bat' : 'host.sh')
  writeFileSync(join(folder, 'host.cjs'), host)
  writeFileSync(start, wrapper(program, folder))
  if (!windows) {
    chmodSync(folder, 0o700)
    chmodSync(start, 0o700)
  }
  const manifest = JSON.stringify({
    name: HOST, description: 'Connects the Sayreel extension with the app', path: start, type: 'stdio', allowed_origins: [`chrome-extension://${EXTENSION_ID}/`]
  }, null, 2)
  const file = join(folder, `${HOST}.json`)
  if (windows) writeFileSync(file, manifest)
  const done: string[] = []
  for (const { name, at } of browsers()) {
    if (windows) {
      if (await registry('query', at) && await registry('add', `${at}\\NativeMessagingHosts\\${HOST}`, '/ve', '/t', 'REG_SZ', '/d', file, '/f')) done.push(name)
      continue
    }
    if (!existsSync(at)) continue
    try {
      mkdirSync(join(at, 'NativeMessagingHosts'), { recursive: true })
      writeFileSync(join(at, 'NativeMessagingHosts', `${HOST}.json`), manifest)
      done.push(name)
    } catch (error) {
      console.error(`${name} could not be set up:`, error)
    }
  }
  return done
}

export async function uninstall(folder: string): Promise<void> {
  for (const { at } of browsers()) {
    if (process.platform === 'win32') await registry('delete', `${at}\\NativeMessagingHosts\\${HOST}`, '/f')
    else rmSync(join(at, 'NativeMessagingHosts', `${HOST}.json`), { force: true })
  }
  rmSync(folder, { recursive: true, force: true })
}
