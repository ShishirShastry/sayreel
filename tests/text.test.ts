import { describe, expect, it, vi } from 'vitest'
import type { Meeting } from '../src/shared/types'
import { saysTheSame } from '../src/main/llm/check'
import { grammarFor } from '../src/main/llm/grammar'
import { LlmClient, TooLong, type WorkerProcess } from '../src/main/llm/client'
import type { FromWorker, Task, ToWorker } from '../src/main/llm/protocol'
import { createText } from '../src/main/llm/service'

const meeting = (lines: [string, string][], id = 'm1'): Meeting => ({
  id, title: 'Weekly', createdAt: '2026-12-01T10:00:00Z', duration: 600, status: 'ready',
  speakers: { me: 'Ravi', s1: 'Mina Holt' }, actions: [], highlights: [], notes: '',
  transcript: { segments: lines.map(([speaker, text], i) => ({ id: String(i), speaker, text, start: i * 10, end: i * 10 + 8 })) }
})
const talk = meeting([
  ['me', 'Thanks for joining. Can you hear me?'],
  ['s1', 'Yes, all good. The launch budget is now forty thousand dollars.'],
  ['me', "We decided to move the launch to March because the printer is late. I'll send the new launch plan by Friday."],
  ['s1', 'Great. Can you also book the venue for the launch?'],
  ['me', "Sure. I'll be honest, the weather was bad last week."],
  ['s1', 'Mina will call the printer tomorrow, and I actually like the new colours.']
])
const general = { id: 'general', name: 'General', prompt: 'Main points', builtIn: true }
const plain = createText({ ready: () => false, generate: async () => { throw new Error('no') } })
const withModel = (answer: (t: Task, n: number) => unknown, ms?: number) => {
  const tasks: Task[] = []
  const generate = async (t: Task, signal?: AbortSignal): Promise<string> => {
    tasks.push(t)
    const a = await Promise.race([answer(t, tasks.length), new Promise((_r, fail) => signal?.addEventListener('abort', () => fail(signal.reason)))])
    return typeof a === 'string' ? a : JSON.stringify(a)
  }
  return { tasks, text: createText({ ready: () => true, generate }, ms) }
}

describe('without a model', () => {
  it('finds actions with owners and times', async () => {
    const { actions, summary } = await plain.summarize(talk, general)
    expect(actions.map(({ text, owner, at }) => ({ text, owner, line: Math.floor(at! / 10) }))).toEqual([
      { text: 'Send the new launch plan by Friday', owner: 'Ravi', line: 2 },
      { text: 'Book the venue for the launch', owner: 'Ravi', line: 3 },
      { text: 'Call the printer tomorrow', owner: 'Mina Holt', line: 5 }
    ])
    expect(summary.source).toBe('basic')
    expect(summary.markdown).toContain('We decided to move the launch to March')
    expect(summary.markdown).not.toContain('hear me')
  })
  it('answers with passages', async () => {
    const answer = await plain.ask('What is the budget?', [talk])
    expect(answer.citations[0]).toMatchObject({ meetingId: 'm1', quote: expect.stringContaining('forty thousand') })
    expect(answer.citations[0]!.at).toBeGreaterThanOrEqual(10)
    expect((await plain.ask('zebra?', [talk])).citations).toEqual([])
    expect((await plain.ask('budget', [])).citations).toEqual([])
  })
  it('works with an empty meeting and other scripts', async () => {
    expect((await plain.summarize(meeting([]), general)).actions).toEqual([])
    const hindi = meeting([['me', 'हम अगले महीने नया दफ़्तर खोलेंगे।'], ['s1', 'किराया बहुत ज़्यादा है।']])
    expect((await plain.ask('दफ़्तर कब?', [hindi])).citations[0]!.at).toBe(0)
  })
})

describe('checks', () => {
  it('compares meaning roughly', () => {
    const raw = 'lets meet at two on friday and dont tell sam'
    expect(saysTheSame(raw, raw, "Let's meet at 2 on Friday, and don't tell Sam.")).toBe(true)
    const said = "Let's meet at two on Friday and don't tell Sam."
    expect(saysTheSame(said, said, "Let's meet at 2 on Friday, and don't tell Sam.")).toBe(true)
    expect(saysTheSame(said, said, "Let's meet at 3 on Friday and don't tell Sam.")).toBe(false)
    expect(saysTheSame(said, said, "Let's meet at two on Friday and tell Sam.")).toBe(false)
    expect(saysTheSame('What is the capital of France?', 'What is the capital of France?', 'The capital of France is Paris.')).toBe(false)
  })
})

describe('with a model', () => {
  it('polishes, and falls back when the result is wrong, empty, late or failed', async () => {
    const o = { style: 'clean' as const, useModel: true }
    const raw = 'um the report are ready for the team to read'
    const rules = 'The report are ready for the team to read.'
    expect(await withModel(() => 'The report is ready for the team to read.').text.polish(raw, o)).toBe('The report is ready for the team to read.')
    expect(await withModel(() => '').text.polish(raw, o)).toBe(rules)
    expect(await withModel(() => 'Here is a poem about ships and stars at night.').text.polish(raw, o)).toBe(rules)
    expect(await withModel(() => new Promise(() => {}), 30).text.polish(raw, o)).toBe(rules)
    expect(await withModel(() => { throw new Error('x') }).text.polish(raw, o)).toBe(rules)
  })

  it('writes a summary and checks its actions; the transcript stays out of the task', async () => {
    const { text, tasks } = withModel(() => ({
      title: 'Launch plan', sections: [{ heading: 'Decisions', points: ['Launch moves to March'] }, { heading: 'Empty', points: [] }],
      actions: [
        { text: 'Send the new launch plan', owner: 'ravi', line: 99 },
        { text: 'Buy a helicopter', owner: 'Zed', line: 2 },
        { text: 'Call the printer', owner: 'Mina', line: 6 }
      ]
    }))
    const result = await text.summarize(talk, general)
    expect(result.title).toBe('Launch plan')
    expect(result.summary).toMatchObject({ source: 'model', markdown: '## Decisions\n\n- Launch moves to March' })
    expect(result.actions.map((a) => [a.text, a.owner, a.at])).toEqual([['Send the new launch plan', 'Ravi', 20], ['Book the venue for the launch', 'Ravi', 31.1], ['Call the printer', 'Mina Holt', 50]])
    expect(tasks[0]!.system).not.toContain('printer')
    expect(tasks[0]!.user).toContain('<<<')
  })

  it('gives the model no way into the end of a list but the bracket itself', () => {
    const grammar = grammarFor({ type: 'object', properties: { a: { type: 'array', items: { type: 'string', maxLength: 9 }, minItems: 1, maxItems: 3 } } })
    expect(grammar).toContain('"[" r1 ("," [ ]? r1){0,2} "]"')
    expect(grammar.split('\n')[0]).toBe('root ::= r3')
  })
  it('tries once more when the summary is empty and leaves no fact out', async () => {
    const empty = { title: 'Launch', sections: [], actions: [] }
    const again = withModel((_t, n) => (n === 1 ? empty : { points: ['The launch moves to March.'] }))
    const second = await again.text.summarize(talk, general)
    expect(second.summary).toMatchObject({ source: 'model', markdown: '## Summary\n\n- The launch moves to March.' })
    expect(second.actions.map((a) => a.owner)).toContain('Mina Holt')

    const survey = meeting([['me', 'Of the testers 62 percent got lost. The room is booked.'], ['s1', 'Who tells the Lisbon customers is still open.']])
    const { text } = withModel(() => ({ title: 'Survey', open_questions: ['Who tells the Lisbon customers'], sections: [{ heading: 'Room', points: ['The room is booked'] }], actions: [] }))
    expect((await text.summarize(survey, general)).summary.markdown).toBe('## Room\n\n- The room is booked\n\n## Also said\n\n- Who tells the Lisbon customers\n- Ravi: “Of the testers 62 percent got lost.”')
  })

  it('splits long transcripts, halves parts that do not fit, and merges', async () => {
    const long = meeting(Array.from({ length: 600 }, (_, i) => [i % 2 ? 'me' : 's1', `Point ${i} is about shipping crates of number ${i} to the north harbour before winter sets in there.`] as [string, string]))
    let refused = false
    const { text, tasks } = withModel((t) => {
      if (!refused) { refused = true; throw new TooLong('x') }
      return 'title' in (t.schema as { properties: object }).properties
        ? { title: 'Crates', sections: [{ heading: 'All', points: ['Crates go north'] }] }
        : { points: ['Some crates'], actions: [{ text: 'Ship crates to north harbour', owner: '', line: 1 }] }
    })
    const result = await text.summarize(long, general)
    expect(result.summary.source).toBe('model')
    expect(result.actions).toHaveLength(1)
    const said = tasks.slice(1, -1).map((t) => t.user).join('\n')
    for (const i of [0, 299, 599]) expect(said).toContain(`Point ${i} is`)
  })

  it('answers with checked quotes', async () => {
    const good = withModel(() => ({ found: true, answer: 'Forty thousand dollars.', sources: [{ passage: 1, quote: 'launch budget is now forty thousand' }, { passage: 40, quote: 'never said at all' }] }))
    expect(await good.text.ask('How much is the budget?', [talk])).toEqual({ text: 'Forty thousand dollars.', citations: [{ meetingId: 'm1', at: expect.any(Number), quote: 'launch budget is now forty thousand' }] })
    const invented = withModel(() => ({ found: true, answer: 'Purple.', sources: [{ passage: 90, quote: 'purple elephants' }] }))
    expect((await invented.text.ask('How much is the budget?', [talk])).text).toContain('matches your question')
    const open = withModel(() => ({ found: false, answer: 'It was left open what the venue costs.', sources: [{ passage: 4, quote: 'book the venue for the launch' }] }))
    expect(await open.text.ask('What does the venue cost?', [talk])).toMatchObject({ text: 'It was left open what the venue costs.', citations: [{ at: expect.any(Number) }] })
    const broken = withModel(() => '{"found": tr')
    expect((await broken.text.ask('How much is the budget?', [talk])).citations.length).toBeGreaterThan(0)
  })
})

describe('client', () => {
  class Fake implements WorkerProcess {
    sent: ToWorker[] = []
    killed = false
    private readonly on_: Record<string, ((x: never) => void)[]> = { message: [], exit: [] }
    on(event: string, fn: (x: never) => void): void { this.on_[event]!.push(fn) }
    postMessage(m: ToWorker): void { this.sent.push(m); this.react?.(m, this) }
    kill(): boolean { this.killed = true; this.exit(); return true }
    exit(): void { this.on_.exit!.forEach((f) => f(0 as never)) }
    say(m: FromWorker): void { this.on_.message!.forEach((f) => f(m as never)) }
    constructor(private readonly react?: (m: ToWorker, w: Fake) => void) {}
  }
  const task = { system: '', user: '', maxTokens: 1 }
  const answer = (m: ToWorker, w: Fake): void => { if (m.type === 'generate') queueMicrotask(() => w.say({ type: 'done', job: m.job, text: 'ok', cut: false })) }

  it('starts again once after a crash, then gives up', async () => {
    const made: Fake[] = []
    const start = (crashes: number) => () => { const n = made.length; const w = new Fake((m, me) => (n < crashes ? queueMicrotask(() => me.exit()) : answer(m, me))); made.push(w); return w }
    expect(await new LlmClient(start(1), () => 'm').generate(task)).toBe('ok')
    expect(made).toHaveLength(2)
    made.length = 0
    await expect(new LlmClient(start(9), () => 'm').generate(task)).rejects.toThrow('stopped unexpectedly')
    expect(made).toHaveLength(2)
  })

  it('frees the memory when idle, cancels, and reports stops', async () => {
    vi.useFakeTimers()
    try {
      const made: Fake[] = []
      const client = new LlmClient(() => { const w = new Fake(made.length ? undefined : answer); made.push(w); return w }, () => 'm')
      await client.generate(task)
      vi.advanceTimersByTime(4 * 60_000)
      expect(made[0]!.killed).toBe(false)
      vi.advanceTimersByTime(61_000)
      expect(made[0]!.killed).toBe(true)
      const stop = new AbortController()
      const waiting = client.generate(task, stop.signal)
      stop.abort(new Error('late'))
      await expect(waiting).rejects.toThrow('late')
      expect(made[1]!.sent.at(-1)!.type).toBe('cancel')
      const lost = client.generate(task)
      lost.catch(() => {})
      await client.stop('Removed')
      await expect(lost).rejects.toThrow('Removed')
      expect(made).toHaveLength(2)
    } finally { vi.useRealTimers() }
  })
})
