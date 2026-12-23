import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, truncateSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Meeting, Segment } from '@shared/types'
import type { Context } from '../src/main/context'
import { defaultSettings } from '@shared/defaults'

vi.mock('electron', () => ({ app: { commandLine: { getSwitchValue: () => '', appendSwitch: () => {} } }, powerSaveBlocker: { start: () => 1, stop: () => {}, isStarted: () => false }, systemPreferences: {} }))
import { CallWatch, fromMac, fromMicrophoneUsers, nameFromTitles, fromPactl, fromPipewire, fromWindows, type Call } from '../src/main/meetings/detect'
import { exportMeeting, fileName, forClipboard, toDocx } from '../src/main/meetings/export'
import { isEcho, mergeStreams, nameVoices } from '../src/main/meetings/segments'
import { MeetingStore } from '../src/main/meetings/store'
import { mixToStereo, readChannel, WavWriter, wavInfo } from '../src/main/meetings/wav'
import { Processor } from '../src/main/meetings/process'
import { CaptureWindow, Lane, Recording } from '../src/main/meetings/recording'
import { Resampler } from '../src/renderer/src/lib/pcm'

const folder = (): string => mkdtempSync(join(tmpdir(), 'meetings-'))
const seg = (id: string, start: number, end: number, text: string, speaker?: string): Segment => ({ id, start, end, text, speaker })
const tone = (seconds: number, hz = 440, level = 0.3): Float32Array => Float32Array.from({ length: seconds * 16000 }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / 16000))

describe('sound files', () => {
  it('survives a crash and mixes left and right', async () => {
    const dir = folder()
    const mic = new WavWriter(join(dir, 'mic.wav')) // never closed: the header still says 0
    mic.write(tone(2))
    const system = new WavWriter(join(dir, 'system.wav'))
    system.write(tone(3, 200, 0.5))
    system.close()
    truncateSync(join(dir, 'mic.wav'), 44 + 2 * 32000 - 1) // cut in the middle of a sample
    expect(await mixToStereo(join(dir, 'mic.wav'), join(dir, 'system.wav'), join(dir, 'audio.wav'))).toBe(3)
    expect(wavInfo(join(dir, 'audio.wav'))).toEqual({ channels: 2, frames: 48000 })
    const left = await readChannel(join(dir, 'audio.wav'), 0)
    const right = await readChannel(join(dir, 'audio.wav'), 1)
    expect(left.peak).toBeCloseTo(0.3, 2)
    expect(right.peak).toBeCloseTo(0.5, 2)
    expect(left.pcm.subarray(33000).every((v) => v === 0)).toBe(true)
  })

  it('fills holes with silence and drops overlaps', () => {
    const lane = new Lane(new WavWriter(join(folder(), 'a.wav')))
    lane.add(tone(1), 0)
    lane.add(tone(1), 5)
    expect(lane.writer.samples).toBe(6 * 16000)
    lane.add(tone(1), 5.05) // nearly a second behind
    expect(lane.writer.samples).toBeCloseTo(6.05 * 16000, -1)
  })

  it('resamples in pieces without clicks', () => {
    const r = new Resampler(48000)
    const input = Float32Array.from({ length: 48000 }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / 48000))
    const out: number[] = []
    for (let i = 0; i < input.length; i += 1111) out.push(...r.push(input.subarray(i, i + 1111)))
    out.push(...r.finish())
    expect(Math.abs(out.length - 16000)).toBeLessThan(3)
    for (let i = 100; i < 15900; i++) expect(Math.abs(out[i] - Math.sin((2 * Math.PI * 440 * i) / 16000))).toBeLessThan(0.02)
    const high = new Resampler(48000).push(Float32Array.from({ length: 48000 }, (_, i) => Math.sin((2 * Math.PI * 12000 * i) / 48000)))
    expect(Math.max(...high.subarray(100))).toBeLessThan(0.01)
  })
})

describe('two streams', () => {
  const them = [seg('a', 10, 14, 'We should move the launch to Thursday next week', 's1')]
  it('drops what the microphone heard from the loudspeakers', () => {
    expect(isEcho(seg('m', 10.3, 14.2, 'we should move the lunch to Thursday next week'), them)).toBe(true)
    expect(isEcho(seg('m', 40, 44, 'We should move the launch to Thursday next week'), them)).toBe(false)
    expect(isEcho(seg('m', 11, 13, 'I think Friday would be better for us'), them)).toBe(false)
    expect(isEcho(seg('m', 14.5, 15, 'Thursday'), them)).toBe(false)
  })
  it('orders both and names voices', () => {
    expect(mergeStreams([seg('m', 15, 16, 'Fine with me', 'me')], them).map((s) => s.id)).toEqual(['a', 'm'])
    expect(nameVoices([seg('1', 0, 1, 'x', '7'), seg('2', 1, 2, 'y', '3'), seg('3', 2, 3, 'z', '7')], 2).segments.map((s) => s.speaker)).toEqual(['s2', 's3', 's2'])
  })
})

describe('library', () => {
  it('lists and searches 1,000 meetings quickly', async () => {
    const dir = folder()
    const store = new MeetingStore(dir)
    for (let i = 0; i < 1000; i++) {
      store.create({
        title: `Weekly ${i}`, status: 'ready', createdAt: new Date(1.7e12 + i * 1e6).toISOString(),
        transcript: { segments: Array.from({ length: 150 }, (_, n) => seg(`${n}`, n, n + 1, `Sentence ${n} about ordinary matters of the week and more`)) },
        ...(i === 500 && { notes: 'Ask Zoë about the Café budget' })
      })
    }
    store.saveIndex()
    const again = new MeetingStore(dir)
    let t = performance.now()
    await again.load()
    const loaded = performance.now() - t
    t = performance.now()
    expect((await again.list())[0].title).toBe('Weekly 999')
    const listed = performance.now() - t
    const found = await again.list('cafe zoe')
    expect(found.map((f) => f.title)).toEqual(['Weekly 500'])
    expect(found[0].preview).toContain('Café budget')
    t = performance.now()
    await again.list('ordinary budget')
    const searched = performance.now() - t
    console.log({ loaded, listed, searched })
    expect(loaded).toBeLessThan(2000)
    expect(searched).toBeLessThan(300)
    expect((await again.relevant('What about the budget?', 5))[0].title).toBe('Weekly 500')
    expect(() => again.get('../../etc')).toThrow()
  })
})

const meeting: Meeting = {
  id: 'x', title: 'Plan: spring / "A & B"', createdAt: '2026-03-01T10:00:00.000Z', duration: 1800, status: 'ready',
  speakers: { me: 'Ada', s1: 'Ben <b>' }, notes: 'My *own* note',
  transcript: { segments: [seg('1', 1, 4, 'Hello there', 'me'), seg('2', 4, 7, 'How are you', 'me'), seg('3', 3700, 3720, 'word '.repeat(60).trim(), 's1')] },
  summary: { templateId: 'general', createdAt: '', source: 'basic', markdown: '# Overview\nWe **agreed** on it.\n\n- One\n  - Two\n1. First' },
  actions: [{ id: 'a', text: 'Send the plan', owner: 'Ben', done: true }], highlights: []
}

describe('export', () => {
  it('writes text formats', () => {
    const md = exportMeeting(meeting, 'md') as string
    expect(md).toContain('## Summary')
    expect(md).toContain('- One\n  - Two\n1. First')
    expect(md).toContain('- [x] Send the plan (Ben)')
    expect(md).toContain('**Ada [00:01]** Hello there How are you')
    const srt = exportMeeting(meeting, 'srt') as string
    expect(srt.startsWith('1\r\n00:00:01,000 --> 00:00:04,000\r\nAda: Hello there\r\n')).toBe(true)
    expect(srt).toContain('01:01:40,000 --> ')
    expect(srt.split('\r\n').every((l) => l.length < 60)).toBe(true)
    expect(fileName(meeting.title)).toBe('Plan spring A & B')
    expect(forClipboard(meeting, 'transcript').html).toContain('Ben &lt;b&gt;')
    expect(forClipboard(meeting, 'summary').html).toContain('<b>agreed</b>')
  })
  it('writes a Word file that other programs can open', () => {
    const file = join(folder(), 'x.docx')
    writeFileSync(file, exportMeeting(meeting, 'docx'))
    const out = execFileSync('python3', ['-I', '-X', 'utf8', '-c', `
import sys, zipfile
import xml.dom.minidom as d
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
for n in z.namelist(): d.parseString(z.read(n))
print(z.read('word/document.xml').decode())`, file]).toString()
    expect(out).toContain('Ben &lt;b&gt;')
    expect(out).toContain('Heading1')
  })
  it('puts every conversation into one Word file, in full', () => {
    const file = join(folder(), 'all.docx')
    writeFileSync(file, toDocx([meeting, { ...meeting, title: 'Second meeting' }]))
    const out = execFileSync('python3', ['-I', '-X', 'utf8', '-c', 'import sys, zipfile; print(zipfile.ZipFile(sys.argv[1]).read("word/document.xml").decode())', file]).toString()
    expect(out.match(/pageBreakBefore/g)).toHaveLength(2)
    expect(out).toContain('Second meeting')
    const escaped = (t: string): string => t.trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    for (const s of meeting.transcript.segments) expect(out.split(escaped(s.text)).length).toBeGreaterThan(2)
  })
})

describe('calls', () => {
  it('reads each system’s list', () => {
    const ps = '  10 /Applications/zoom.us.app/Contents/Frameworks/cpthost.app/Contents/MacOS/CptHost\n  20 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome\n  30 /Applications/Slack.app/Contents/Frameworks/Slack Helper'
    const pm = '   pid 20(Google Chrome): [0x1] 00:01:00 NoDisplaySleepAssertion named: "WebRTC has active PeerConnections" \n' +
      '   pid 99(coreaudiod): [0x2] 00:00:10 PreventUserIdleSystemSleep named: "com.apple.audio.BuiltInMicrophoneDevice.context.preventuseridlesleep" \n\tCreated for PID: 30. \n' +
      '   pid 99(coreaudiod): [0x3] 00:00:10 PreventUserIdleSystemSleep named: "com.apple.audio.BuiltInSpeakerDevice.context.preventuseridlesleep" \n\tCreated for PID: 20. '
    expect(fromMac(ps, pm).map((c) => c.key)).toEqual(['zoom', 'browser', 'slack'])
    expect(fromMac('', pm, new Set([20]))).toEqual([])
    const key = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone'
    const reg = [
      `${key}\\MSTeams_8wekyb3d8bbwe`, '    Value    REG_SZ    Allow', '    LastUsedTimeStart    REG_QWORD    0x1db', '    LastUsedTimeStop    REG_QWORD    0x0', '',
      `${key}\\NonPackaged\\C:#Users#Ada Teams#AppData#Zoom#bin#Zoom.exe`, '    LastUsedTimeStart    REG_QWORD    0x1db', '    LastUsedTimeStop    REG_QWORD    0x1dc', ''
    ].join('\r\n')
    expect(fromWindows(reg).map((c) => c.app)).toEqual(['teams'])
    const pactl = 'Source Output #5\n\tProperties:\n\t\tapplication.name = "ZOOM VoiceEngine"\n\t\tapplication.process.id = "7"\n\t\tapplication.process.binary = "zoom"\n'
    expect(fromPactl(pactl).map((c) => c.app)).toEqual(['zoom'])
    expect(fromPactl(pactl, new Set([7]))).toEqual([])
    expect(fromPipewire(JSON.stringify([{ info: { props: { 'media.class': 'Stream/Input/Audio', 'application.process.binary': 'firefox' } } }, {}])).map((c) => c.key)).toEqual(['browser'])
  })
  it('knows a Google Meet in the browser on a Mac, and tells at once', () => {
    const lines = '{"bundle":"com.google.Chrome.helper","pid":7,"type":"microphone"}\n{"bundle":"com.apple.VoiceMemos","pid":8,"type":"microphone"}\n{"bundle":"","pid":9,"type":"microphone"}\n'
    const calls = fromMicrophoneUsers(lines, '  9 /Applications/zoom.us.app/Contents/MacOS/zoom.us\n')
    expect(calls.map((c) => c.key)).toEqual(['browser', 'zoom'])
    expect(fromMicrophoneUsers(lines, '', new Set([7]))).toEqual([])
    const named = nameFromTitles(calls[0], ['Inbox', 'Meet - abc-defg-hij - Google Chrome'])
    expect(named).toMatchObject({ key: 'browser', app: 'meet', label: 'Google Meet' })
    expect(nameFromTitles(calls[0], ['Meeting notes']).app).toBe('other')
    const told: Call[] = []
    const watch = new CallWatch((c) => void told.push(c), (c) => c.app !== 'other')
    watch.update([calls[0]])
    expect(told.length).toBe(0)
    watch.update([named])
    watch.update([named])
    expect(told).toEqual([named])
  })
  it('tells once per call', () => {
    const told: Call[] = []
    const watch = new CallWatch((c) => void told.push(c))
    const zoom: Call = { key: 'zoom', app: 'zoom', label: 'Zoom' }
    for (const calls of [[zoom], [], [], [], [zoom], [zoom], [zoom], [], [zoom]]) watch.update(calls)
    expect(told.length).toBe(1)
    for (const calls of [[], [], [], [zoom], [zoom]]) watch.update(calls)
    expect(told.length).toBe(2)
  })
})

describe('after a recording', () => {
  const setup = (broken: { summary?: boolean; speech?: boolean } = {}): { store: MeetingStore; processor: Processor; id: string; events: string[] } => {
    const store = new MeetingStore(folder())
    const events: string[] = []
    const ctx = {
      emit: () => events.push(store.get(id).statusText ?? ''), settings: { get: () => defaultSettings },
      services: {
        speech: {
          ready: () => !broken.speech,
          transcribe: async (_: Float32Array, o: { diarize?: boolean }) => ({
            language: 'en',
            segments: o.diarize ? [seg('1', 0, 1, 'Shall we begin the review', 'A'), seg('2', 2, 3, 'Yes please go ahead now', 'B')] : [seg('1', 0.1, 1, 'shall we begin the review'), seg('2', 4, 5, 'Here is my part of it')]
          })
        },
        text: {
          templates: () => [{ id: 'general', name: 'General', prompt: '', builtIn: true }],
          summarize: async () => {
            if (broken.summary) throw new Error('Out of memory')
            return { title: 'The review', summary: { templateId: 'general', markdown: 'Fine', createdAt: '', source: 'basic' }, actions: [] }
          }
        }
      }
    } as unknown as Context
    const { id } = store.create({ title: 'Meeting on 3 May', speakers: { me: 'Ada', them: 'Others' } })
    for (const name of ['mic', 'system']) new WavWriter(join(store.folder(id), `${name}.wav`)).write(tone(6))
    return { store, processor: new Processor(ctx, store), id, events }
  }
  it('recovers, transcribes, names and summarizes', async () => {
    const { store, processor, id, events } = setup()
    await processor.add(id)
    const m = JSON.parse(readFileSync(join(store.folder(id), 'meeting.json'), 'utf8')) as Meeting
    expect(m).toMatchObject({ status: 'ready', title: 'The review', duration: 6, audioFile: 'audio.wav', speakers: { me: 'Ada', s1: 'Speaker 1', s2: 'Speaker 2' } })
    expect(m.transcript.segments.map((s) => s.speaker)).toEqual(['s1', 's2', 'me'])
    expect(m.error).toBeUndefined()
    expect(existsSync(join(store.folder(id), 'mic.wav'))).toBe(false)
    expect(events).toContain('Writing the summary')
  })
  it('keeps the rest when one step fails', async () => {
    const a = setup({ summary: true })
    await a.processor.add(a.id)
    expect(a.store.get(a.id)).toMatchObject({ status: 'ready', error: 'The summary could not be written: Out of memory.' })
    expect(a.store.get(a.id).transcript.segments.length).toBe(3)
    const b = setup({ speech: true })
    await b.processor.add(b.id)
    expect(b.store.get(b.id)).toMatchObject({ status: 'error', audioFile: 'audio.wav' })
    expect(b.store.get(b.id).error).toContain('No speech model')
  })
})

it('gives every live segment an id of its own, also after an echo was taken out', async () => {
  const store = new MeetingStore(folder())
  await store.load()
  const { id } = store.create({ title: 'Live' })
  const sent: string[] = []
  const ctx = { emit: (event: string, e: { segments: Segment[] }) => { if (event === 'meetings:live') sent.push(...e.segments.map((s) => s.id)) } } as unknown as Context
  const recording = new Recording(ctx, store, new CaptureWindow(ctx), id, () => {})
  clearInterval(recording['timer'])
  const say = (source: 'mic' | 'system', start: number, text: string): void => recording['said'](source, seg('', start, start + 2, text))
  say('mic', 0, 'Good morning everyone')
  say('mic', 5, 'the budget is nearly spent')
  say('system', 5, 'the budget is nearly spent') // the microphone had heard the loudspeakers
  say('mic', 10, 'Then we wait until May')
  expect(sent).toEqual(['mic-1', 'mic-2', 'system-1', 'mic-3'])
  expect(store.get(id).transcript.segments.map((s) => s.id)).toEqual(['mic-1', 'system-1', 'mic-3'])
})
