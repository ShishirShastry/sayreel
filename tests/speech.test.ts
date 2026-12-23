import { expect, test } from 'vitest'
import type { Segment, Word } from '../src/shared/types'
import { SpeechClient, type WorkerProcess } from '../src/main/speech/client'
import { Cutter, FRAME, RATE, type Stretch } from '../src/main/speech/cutter'
import { fixText, toHotwords } from '../src/main/speech/dictionary'
import { assignSpeakers, HOP, unit, WINDOW, type Voice } from '../src/main/speech/diarize'
import type { FromWorker, ModelFiles, ToWorker } from '../src/main/speech/protocol'
import { Queue } from '../src/main/speech/queue'
import { Session } from '../src/main/speech/session'
import { isMadeUp, withoutLoops } from '../src/main/speech/check'
import { joinShort, textToSentences, tokensToWords, wordsToSentences } from '../src/main/speech/text'

const words = (text: string, from = 0): Word[] => text.split(' ').map((t, i) => ({ text: t, start: from + i * 0.4, end: from + i * 0.4 + 0.3 }))

test('word parts become words with times', () => {
  const got = tokensToWords([' Hi', ' L', 'aura', ',', ' pay', '$', '1', '2', ' ', '3', '.'], [0, 0.5, 0.6, 0.9, 1, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8], Array(11).fill(0.2), 10)
  expect(got.map((w) => w.text)).toEqual(['Hi', 'Laura,', 'pay', '$12', '3.'])
  expect(got[1].start).toBeCloseTo(10.5)
  expect(got[1].end).toBeCloseTo(10.8)
})

test('sentences: abbreviations and numbers do not end one, long pauses do', () => {
  const split = (t: string): string[] => wordsToSentences(words(t)).map((s) => s.text)
  expect(split('Ask Dr. Weber about version 3.5 today. Is it done? No. Room No. 5 then.')).toEqual(['Ask Dr. Weber about version 3.5 today.', 'Is it done?', 'No.', 'Room No. 5 then.'])
  expect(wordsToSentences([...words('so I think'), ...words('we should go', 5)]).length).toBe(2)
  expect(wordsToSentences(words(Array(120).fill('and').join(' '))).every((s) => s.end - s.start <= 20)).toBe(true)
  const hindi = textToSentences({ text: 'नमस्ते। आप कैसे हैं?', start: 0, end: 4 })
  expect(hindi.map((s) => s.text)).toEqual(['नमस्ते।', 'आप कैसे हैं?'])
  expect(hindi[1].end).toBeCloseTo(4)
  const joined = joinShort([{ text: 'Yes.', start: 0, end: 0.4, speaker: 's1' }, { text: 'I will do it today.', start: 0.5, end: 2, speaker: 's1' }, { text: 'Good.', start: 2.1, end: 2.5, speaker: 's2' }])
  expect(joined.map((s) => s.text)).toEqual(['Yes. I will do it today.', 'Good.'])
})

test('dictionary: puts names right', () => {
  const fix = (t: string, d: string[]): string => fixText(t, d, { fuzzy: true })
  expect(fix('we push to git hub, then deploy', ['GitHub'])).toBe('we push to GitHub, then deploy')
  expect(fix('open sayreel.', ['Sayreel'])).toBe('open Sayreel.')
  expect(fix('ask Maryia about it', ['Mariya'])).toBe('ask Mariya about it')
  expect(fix("that is Kubernetis's job", ['Kubernetes'])).toBe("that is Kubernetes's job")
  expect(fix('we use Cooper Netties, mostly', ['Kubernetes'])).toBe('we use Kubernetes, mostly')
})

test('dictionary: leaves ordinary words alone', () => {
  const dictionary = ['Notion', 'Figma', 'Laura', 'Jira', 'Kubernetes', 'Marta', 'Linear', 'Sofia', 'Claude', 'Postgres', 'Anna', 'Lena']
  for (const text of [
    'The nation is in motion. Nation states matter.',
    'A stigma and an enigma walked into the lobby.',
    'We need a linear plan, the line is long, and the clouds are lower.',
    'Post grass seeds in March. The mortar is dry.',
    'Tell Lauren and Lara to meet Martin at the sofa.',
    'He leaned on the letter. An animal ran and a llama sat.'
  ])
    expect(fixText(text, dictionary, { fuzzy: true }).toLowerCase()).toBe(text.toLowerCase())
  expect(fixText('die Nation und das Klima', ['Notion'], { fuzzy: false })).toBe('die Nation und das Klima')
  const letters = new Set([...'abcdefghijklmnopqrstuvwxyzL'])
  expect(toHotwords(['Laura', 'a/b: c', '日本', 'ok'], letters)).toBe('Laura/a b c')
})

test('cutter: keeps the start, joins short pauses, cuts endless speech, loses nothing at the end', () => {
  const run = (loud: [number, number][], seconds: number, hang: number, longest: number): Stretch[] => {
    const pcm = new Float32Array(seconds * RATE)
    for (const [a, b] of loud) pcm.fill(0.5, a * RATE, b * RATE)
    const out: Stretch[] = []
    const cutter = new Cutter((f) => f.some((x) => x > 0.1), { pause: 0, hang, enough: 100, longest }, (s) => out.push(s))
    for (let i = 0; i < pcm.length; i += 777) cutter.push(pcm.subarray(i, i + 777))
    cutter.flush()
    return out
  }
  const live = run([[1, 2], [2.5, 4]], 4, 0, 60)
  expect(live.length).toBe(2)
  expect(live[0].start / RATE).toBeCloseTo(0.6, 0)
  expect(live[1].start + live[1].samples.length).toBeGreaterThanOrEqual(4 * RATE)
  expect(run([[1, 2], [2.5, 4]], 6, 1, 60).length).toBe(1)
  const long = run([[0, 50]], 50, 0, 18)
  expect(long.length).toBeGreaterThan(2)
  expect(long.every((s, i) => s.samples.length <= 18 * RATE + FRAME && (i === 0 || s.from === long[i - 1].to))).toBe(true)
})

test('speakers: finds how many, cuts where the voice changes, short words go with a neighbour', () => {
  let seed = 5
  const random = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5
  const people = [0, 1, 2].map(() => Array.from({ length: 64 }, random))
  const print = (who: number) => unit(people[who].map((x) => x + random() * 0.5))
  const voices: Voice[] = [0, 1, 0, 2, 1, 0, 2, 2, 1].map((who, i) => ({ text: `${who}`, start: i * 5, end: i * 5 + 4, print: print(who) }))
  voices.splice(2, 0, { text: 'Yes.', start: 9.1, end: 9.4 })
  expect(assignSpeakers(voices).map((v) => v.speaker)).toEqual(['s1', 's2', 's2', 's1', 's3', 's2', 's1', 's3', 's3', 's2'])
  expect(new Set(assignSpeakers(voices, 2).map((v) => v.speaker)).size).toBe(2)

  const both = words('one two three four five six seven eight nine ten one two three four five six seven eight nine ten', 50)
  const mixed: Voice = { text: both.map((w) => w.text).join(' '), start: 50, end: both.at(-1)!.end, words: both, print: print(0), windows: [] }
  for (let at = 50; at + WINDOW <= mixed.end; at += HOP) mixed.windows!.push({ at, print: print(at + WINDOW / 2 < 54 ? 0 : 1) })
  const cut = assignSpeakers([...voices, mixed]).slice(-2)
  expect(cut.map((c) => c.speaker)).toEqual(['s1', 's2'])
  expect(Math.abs(cut[1].start - 54)).toBeLessThan(0.9)
})

test('queue: speech that is waiting goes before long files', async () => {
  const queue = new Queue()
  const order: string[] = []
  const add = (rank: number, name: string) => queue.add(rank, async () => void order.push(name))
  await Promise.all([add(1, 'first'), add(1, 'file'), add(2, 'partial'), add(0, 'final')])
  expect(order).toEqual(['first', 'final', 'file', 'partial'])
})

/** A worker that answers each second of audio with one segment, and can crash */
class Fake implements WorkerProcess {
  static all: Fake[] = []
  got: ToWorker[] = []
  private listeners = { message: [] as ((m: FromWorker) => void)[], exit: [] as ((code: number) => void)[] }
  constructor() { Fake.all.push(this) }
  on(event: 'message' | 'exit', fn: never): void { this.listeners[event].push(fn) }
  say(m: FromWorker): void { for (const fn of this.listeners.message) fn(m) }
  kill(): boolean { for (const fn of this.listeners.exit) fn(1); return true }
  postMessage(m: ToWorker): void {
    this.got.push(m)
    if (m.type === 'end') queueMicrotask(() => this.say({ type: 'done', job: m.job, segments: [] }))
  }
}
const model = { id: 'x' } as ModelFiles
const segment = (text: string, start: number): Segment => ({ id: text, text, start, end: start + 1 })

test('client: a crash rejects files with a useful message, and live speech goes on in a new worker', async () => {
  Fake.all = []
  const client = new SpeechClient(() => new Fake(), () => model)
  const file = client.transcribe(new Float32Array(100))
  const heard: Segment[] = []
  const live = client.live({ onSegment: (s) => heard.push(s) })
  for (let i = 0; i < 3; i++) live.push(new Float32Array(RATE))
  const first = Fake.all[0]
  const job = first.got.findLast((m) => m.type === 'audio')!.job
  first.say({ type: 'segments', job, segments: [segment('one', 0)], until: 2 * RATE })
  first.kill()
  await expect(file).rejects.toThrow('Try again')
  const second = Fake.all[1]
  expect(second.got.filter((m) => m.type === 'audio').length).toBe(1)
  second.say({ type: 'segments', job: second.got[0].job, segments: [segment('two', 0.5)], until: RATE })
  expect((await live.finish()).map((s) => [s.text, s.start])).toEqual([['one', 0], ['two', 2.5]])
  await expect(new SpeechClient(() => new Fake(), () => null).transcribe(new Float32Array(1))).rejects.toThrow('No speech model')
  await client.stop('Done')
})

test('client: stopping on purpose ends live speech, and work that comes in meanwhile gets a new worker', async () => {
  Fake.all = []
  let id = 'a'
  const client = new SpeechClient(() => new Fake(), () => ({ id }) as ModelFiles)
  const live = client.live({ onSegment: () => {} })
  const stopped = client.stop('The speech model was removed.')
  const next = client.live({ onSegment: () => {} })
  await stopped
  await expect(live.finish()).rejects.toThrow('removed')
  expect(await next.finish()).toEqual([])
  expect(Fake.all.length).toBe(2)
  // Another model: a new process, unless someone is still using the old one
  id = 'b'
  const other = client.live({ onSegment: () => {} })
  expect(Fake.all.length).toBe(3)
  id = 'c'
  client.live({ onSegment: () => {} }).cancel()
  expect(Fake.all.length).toBe(3)
  await other.finish()
})

test('cutter: both sides of a cut hear the whole word, and a pause belongs to both', () => {
  const out: Stretch[] = []
  const pcm = new Float32Array(30 * RATE).fill(0.5)
  const cutter = new Cutter((f) => f.some((x) => x > 0.1), { pause: 0, hang: 0, enough: 100, longest: 18 }, (s) => out.push(s))
  cutter.push(pcm)
  cutter.flush()
  expect(out[1].from).toBe(out[0].to)
  expect(out[0].start + out[0].samples.length).toBeGreaterThan(out[0].to + RATE)
  expect(out[1].start).toBeLessThan(out[1].from - RATE)
})

test('completeness: speech without words is heard again, and marked when it stays unclear', async () => {
  const run = async (second: string[]) => {
    const got: Segment[] = []
    let calls = 0
    const session = new Session(
      {
        print: () => new Float32Array(1), detect: (f) => f.some((x) => Math.abs(x) > 0.1),
        recognize: async (_s, offset) => {
          const text = calls++ ? second : ['one', 'two']
          const w = text.map((t, i) => ({ text: t, start: (calls > 1 ? 3 : 1) + i * 0.4, end: (calls > 1 ? 3 : 1) + i * 0.4 + 0.3 }))
          return { pieces: w.length ? [{ text: text.join(' '), start: offset, end: offset + 1, words: w }] : [] }
        }
      },
      new Queue(), { live: false, partials: false, dictionary: [], diarize: false, total: 0 }, 1, (m) => { if (m.type === 'done') got.push(...m.segments) }
    )
    const pcm = new Float32Array(6 * RATE)
    for (let i = RATE; i < 4 * RATE; i++) pcm[i] = i % 2 ? 0.5 : -0.5
    await session.audio(pcm)
    await session.end()
    return got.map((s) => s.text).join(' ')
  }
  expect(await run(['three', 'four'])).toContain('one two three four')
  expect(await run([])).toMatch(/one two.*\[unclear\]/)
})

test('made-up text: known phrases on silence and endless loops go, real thanks and phone numbers stay', () => {
  expect(isMadeUp('Thanks for watching!', 3)).toBe(true)
  expect(isMadeUp('Thank you.', 0)).toBe(true)
  expect(isMadeUp('Thank you.', 0.8)).toBe(false)
  const loop = (t: string) => withoutLoops(t.split(' ').map((text) => ({ text }))).map((w) => w.text).join(' ')
  expect(loop('so we go we go we go we go we go home')).toBe('so we go home')
  expect(loop('no, no, no. The number is 0 0 0 0 0 0 0')).toBe('no, no, no. The number is 0 0 0 0 0 0 0')
})
