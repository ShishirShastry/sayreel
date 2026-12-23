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

/** macOS 14.4 and newer: our own program (native/mac) lists who uses the microphone. */
export function fromMicrophoneUsers(lines: string, processes: string, ours: ReadonlySet<number> = new Set()): Call[] {
  const names = new Map(processes.split('\n').map((l) => /^\s*(\d+)\s+(.+?)\s*$/.exec(l)).filter((m) => !!m).map((m) => [Number(m[1]), m[2]]))
  return lines.split('\n').flatMap((line) => {
    if (!line.startsWith('{')) return []
    const { type, pid, bundle } = JSON.parse(line) as { type?: string; pid: number; bundle?: string }
    if (type !== 'microphone' || ours.has(pid)) return []
    const call = callFrom(bundle ?? '') ?? callFrom(names.get(pid) ?? '')
    return call ? [call] : []
  })
}

/** Browser windows are named after the page that is open in them. */
export function nameFromTitles(call: Call, titles: string[]): Call {
  const any = (pattern: RegExp): boolean => titles.some((t) => pattern.test(t))
  if (any(/^Meet\b|Google Meet|meet\.google\.com/)) return { ...call, app: 'meet', label: 'Google Meet' }
  if (any(/Microsoft Teams/)) return { ...call, app: 'teams', label: 'Teams' }
  if (any(/Slack.*huddle|huddle.*Slack/i)) return { ...call, app: 'slack', label: 'Slack' }
  if (any(/\bZoom\b/)) return { ...call, app: 'zoom', label: 'Zoom' }
  return call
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

/** `helper` is our own program for the Mac, where there is one. */
export async function look(ours: ReadonlySet<number>, helper?: string, platform: NodeJS.Platform = process.platform): Promise<Call[]> {
  if (platform === 'darwin') {
    if (helper) {
      const [users, processes] = await Promise.all([run(helper, ['--microphone-users']).catch(() => null), run('/bin/ps', ['-axo', 'pid=,comm='])])
      if (users !== null) return fromMicrophoneUsers(users, processes, ours)
    }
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

/** Reports each call once: at the second look, or at the first if `sure` knows its name; again only after it was gone for a while. */
export class CallWatch {
  private seen = new Map<string, { looks: number; gone: number; told: boolean }>()

  constructor(private readonly onCall: (call: Call) => void, private readonly sure: (call: Call) => boolean = () => false) {}

  /** quiet: known already, for example because it is being recorded */
  update(calls: Call[], quiet: (call: Call) => boolean = () => false): void {
    const now = new Map(calls.map((c) => [c.key, c]))
    for (const [key, call] of now) {
      const s = this.seen.get(key) ?? { looks: 0, gone: 0, told: false }
      this.seen.set(key, s)
      s.looks++
      s.gone = 0
      if (quiet(call)) s.told = true
      if (s.told || (s.looks < 2 && !this.sure(call))) continue
      s.told = true
      this.onCall(call)
    }
    for (const [key, s] of this.seen) if (!now.has(key) && ++s.gone >= 3) this.seen.delete(key)
  }
}
