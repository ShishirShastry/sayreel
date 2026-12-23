import { execFile } from 'node:child_process'
import type { Meeting } from '@shared/types'

export type CallApp = NonNullable<Meeting['app']>
export interface Call {
  /** The same call keeps the same key between looks */
  key: string
  app: CallApp
  label: string
}

/** Knows apps by the name of their program or bundle. Anything else that uses the microphone is not a call. */
export function callFrom(program: string): Call | null {
  const p = program.toLowerCase()
  const is = (pattern: RegExp): boolean => pattern.test(p)
  if (is(/cpthost|zoom(\.us|\.exe|$|[^a-z])/)) return { key: 'zoom', app: 'zoom', label: 'Zoom' }
  if (is(/teams/)) return { key: 'teams', app: 'teams', label: 'Teams' }
  if (is(/slack/)) return { key: 'slack', app: 'slack', label: 'Slack' }
  if (is(/chrome|chromium|firefox|msedge|microsoft edge|brave|opera|vivaldi|safari|webkit\.gpu|\barc\b/)) return { key: 'browser', app: 'other', label: 'your browser' }
  const other = /(discord|webex|facetime|skype|whatsapp|signal|telegram|gotomeeting|ringcentral|jitsi)/.exec(p)
  if (other) return { key: other[1], app: 'other', label: other[1][0].toUpperCase() + other[1].slice(1) }
  return null
}

/** macOS: `pmset -g assertions` tells who keeps the computer awake, and coreaudiod for whom it runs a microphone. */
export function fromMac(processes: string, assertions: string, ours: ReadonlySet<number> = new Set()): Call[] {
  const calls: Call[] = []
  const names = new Map<number, string>()
  for (const line of processes.split('\n')) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
    if (!m) continue
    names.set(Number(m[1]), m[2])
    // Zoom starts this helper for each meeting.
    if (/\/CptHost$/.test(m[2])) calls.push(callFrom('cpthost')!)
  }
  let microphone = false
  for (const line of assertions.split('\n')) {
    const m = /^\s*pid (\d+)\(([^)]*)\):.*named: "([^"]*)"/.exec(line)
    if (m) {
      const [, pid, program, reason] = m
      microphone = program === 'coreaudiod' && /microphone|input/i.test(reason)
      const inCall = /peerconnection|call in progress|in a meeting/i.test(reason)
      const call = inCall && !ours.has(Number(pid)) ? callFrom(names.get(Number(pid)) ?? program) ?? callFrom(program) : null
      if (call) calls.push(call)
      continue
    }
    const owner = /Created for PID:\s*(\d+)/i.exec(line)
    if (owner && microphone && !ours.has(Number(owner[1]))) {
      const call = callFrom(names.get(Number(owner[1])) ?? '')
      if (call) calls.push(call)
    }
  }
  return calls
}

/** Windows: the privacy settings' list of who uses the microphone. No end time = in use now. */
export function fromWindows(registry: string): Call[] {
  const calls: Call[] = []
  for (const block of registry.split(/\r?\n(?=HKEY_)/)) {
    const key = /^HKEY_\S.*$/m.exec(block)?.[0].trim()
    const time = (name: string): bigint | null => {
      const m = new RegExp(`${name}\\s+REG_QWORD\\s+0x([0-9a-f]+)`, 'i').exec(block)
      return m ? BigInt(`0x${m[1]}`) : null
    }
    if (!key || time('LastUsedTimeStop') !== 0n || !time('LastUsedTimeStart')) continue
    const call = callFrom(key.split('\\').pop()!.split('#').pop()!)
    if (call) calls.push(call)
  }
  return calls
}

/** Linux: `pactl list source-outputs` */
export function fromPactl(list: string, ours: ReadonlySet<number> = new Set()): Call[] {
  return list.split(/\n(?=Source Output #)/).flatMap((block) => {
    const value = (name: string): string => new RegExp(`^\\s*${name.replace(/\./g, '\\.')} = "(.*)"`, 'm').exec(block)?.[1] ?? ''
    if (ours.has(Number(value('application.process.id')))) return []
    const call = callFrom(value('application.process.binary')) ?? callFrom(value('application.name'))
    return call ? [call] : []
  })
}

/** Linux without pactl: `pw-dump` */
export function fromPipewire(json: string, ours: ReadonlySet<number> = new Set()): Call[] {
  const nodes = JSON.parse(json) as { info?: { props?: Record<string, unknown> } }[]
  return nodes.flatMap(({ info }) => {
    const p = info?.props
    if (p?.['media.class'] !== 'Stream/Input/Audio' || ours.has(Number(p['application.process.id']))) return []
    const call = callFrom(String(p['application.process.binary'] ?? '')) ?? callFrom(String(p['application.name'] ?? p['node.name'] ?? ''))
    return call ? [call] : []
  })
}

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 4000, maxBuffer: 32e6, windowsHide: true, env: { ...process.env, LC_ALL: 'C' } }, (error, out) => (error ? reject(error) : resolve(out)))
  })

export async function look(ours: ReadonlySet<number>, platform: NodeJS.Platform = process.platform): Promise<Call[]> {
  if (platform === 'darwin') {
    const [processes, assertions] = await Promise.all([run('/bin/ps', ['-axo', 'pid=,comm=']), run('/usr/bin/pmset', ['-g', 'assertions']).catch(() => '')])
    return fromMac(processes, assertions, ours)
  }
  if (platform === 'win32') {
    return fromWindows(await run('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone', '/s']))
  }
  try {
    return fromPactl(await run('pactl', ['list', 'source-outputs']), ours)
  } catch {
    return fromPipewire(await run('pw-dump', []), ours)
  }
}

/** Reports each call once: after two looks in a row, and again only after it was gone for a while. */
export class CallWatch {
  private seen = new Map<string, { looks: number; gone: number; told: boolean }>()

  constructor(private readonly onCall: (call: Call) => void) {}

  update(calls: Call[], quiet = false): void {
    const now = new Map(calls.map((c) => [c.key, c]))
    for (const [key, call] of now) {
      const s = this.seen.get(key) ?? { looks: 0, gone: 0, told: false }
      this.seen.set(key, s)
      s.looks++
      s.gone = 0
      if (quiet) s.told = true
      if (s.told || s.looks < 2) continue
      s.told = true
      this.onCall(call)
    }
    for (const [key, s] of this.seen) if (!now.has(key) && ++s.gone >= 3) this.seen.delete(key)
  }
}
