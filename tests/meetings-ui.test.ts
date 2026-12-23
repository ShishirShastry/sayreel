import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Meeting, Segment } from '@shared/types'
import { byDay, Draft, edits, findAll, mergeSegments, offsets, retime, segmentAt, SilenceWatch, silences, visibleRange, wordSpans, type Patch } from '@/pages/meetings/logic'
import { Markdown, parse } from '@/pages/meetings/markdown'

const segment = (id: string, start: number, text: string, speaker = 's1'): Segment => {
  const words = text.split(' ').map((w, i) => ({ text: w, start: start + i, end: start + i + 0.8 }))
  return { id, start, end: words.at(-1)!.end, text, speaker, words }
}
const meeting = (over: Partial<Meeting> = {}): Meeting => ({
  id: 'm', title: 'Plan', createdAt: '2026-01-05T10:00:00.000Z', duration: 60, status: 'ready', speakers: { me: 'Me' },
  transcript: { segments: [segment('a', 0, 'we print ninety pages'), segment('b', 10, 'fine with me', 'me')] },
  actions: [], highlights: [], notes: '', ...over
})

describe('edits', () => {
  const setup = (first = meeting()) => {
    const main = { stored: first }
    const update = vi.fn(async (_: string, patch: Patch) => (main.stored = { ...main.stored, ...patch }))
    return { main, update, draft: new Draft('m', { get: async () => structuredClone(main.stored), update }, 20) }
  }

  it('keeps what was typed when the meeting changes underneath, and keeps the change too', async () => {
    const { main, update, draft } = setup()
    await draft.load()
    edits.notes(draft, 'my note')
    edits.action(draft, { id: 'mine', text: 'Call them', done: false })
    main.stored = { ...main.stored, title: 'Better title', actions: [{ id: 'theirs', text: 'Send quote', done: false }] }
    await draft.load()
    expect(draft.meeting).toMatchObject({ title: 'Better title', notes: 'my note' })
    await draft.flush()
    expect(main.stored.actions.map((a) => a.id)).toEqual(['theirs', 'mine'])
    expect(update).toHaveBeenCalledTimes(1)
    expect(Object.keys(update.mock.calls[0][1]).sort()).toEqual(['actions', 'notes'])
  })

  it('stores after a pause in typing, once', async () => {
    const { update, draft } = setup()
    await draft.load()
    for (const t of ['a', 'ab', 'abc']) edits.title(draft, t)
    await vi.waitFor(() => expect(draft.dirty).toBe(false))
    expect(update.mock.calls).toEqual([['m', { title: 'abc' }]])
  })

  it('ignores an old answer that arrives after a save, and edits made while saving go out next', async () => {
    const { main, draft } = setup()
    await draft.load()
    let answer = (_: Meeting): void => {}
    ;(draft as unknown as { io: { get: unknown } }).io.get = () => new Promise<Meeting>((r) => (answer = r))
    const old = structuredClone(main.stored)
    const loading = draft.load()
    edits.title(draft, 'New')
    const saving = draft.flush()
    edits.notes(draft, 'later')
    await saving
    answer(old)
    await loading
    expect(draft.meeting).toMatchObject({ title: 'New', notes: 'later' })
    await draft.flush()
    expect(main.stored).toMatchObject({ title: 'New', notes: 'later' })
  })

  it('keeps edits when storing fails', async () => {
    const { main, update, draft } = setup()
    await draft.load()
    update.mockRejectedValueOnce(new Error("Error invoking remote method 'meetings:update': Error: The disk is full."))
    edits.title(draft, 'New')
    await draft.flush()
    expect(draft.error).toBe('The disk is full.')
    expect(draft.meeting?.title).toBe('New')
    await draft.flush()
    expect(main.stored.title).toBe('New')
    expect(draft.error).toBeNull()
  })

  it('renames and reassigns', async () => {
    const { main, draft } = setup()
    await draft.load()
    edits.rename(draft, 's1', 'Ingrid')
    edits.reassign(draft, ['b'], 's1')
    await draft.flush()
    expect(main.stored.speakers).toEqual({ me: 'Me', s1: 'Ingrid' })
    expect(main.stored.transcript.segments.map((s) => s.speaker)).toEqual(['s1', 's1'])
  })

  describe('a new name', () => {
    const named = async (key: string, name: string) => {
      const { main, draft } = setup()
      main.stored = {
        ...main.stored, speakers: { me: 'Me', s1: 'Speaker 1', s10: 'Speaker 10' },
        summary: { templateId: 'general', markdown: '**Speaker 1:** Yes.\n**Speaker 10:** Tell me.\n**Me:** Me too.', createdAt: '', source: 'basic' },
        actions: [{ id: 'x', text: 'Call', owner: 'Speaker 1', done: false }, { id: 'y', text: 'Write', owner: 'Me', done: false }]
      }
      await draft.load()
      edits.rename(draft, key, name)
      await draft.flush()
      return main.stored
    }
    it('also reaches the summary and the action items', async () => {
      const m = await named('s1', 'Ingrid')
      expect(m.summary!.markdown).toBe('**Ingrid:** Yes.\n**Speaker 10:** Tell me.\n**Me:** Me too.')
      expect(m.actions.map((a) => a.owner)).toEqual(['Ingrid', 'Me'])
    })
    it('leaves ordinary words alone', async () => {
      expect((await named('me', 'Ada')).summary!.markdown).toContain('**Ada:** Me too.')
    })
  })
})

describe('transcript', () => {
  it('keeps the timing of words that were not corrected', () => {
    const s = segment('a', 0, 'we print ninety pages')
    const fixed = retime(s, 'we print ninety six pages')
    expect(fixed.words!.map((w) => w.text)).toEqual(['we', 'print', 'ninety', 'six', 'pages'])
    expect(fixed.words![4]).toEqual(s.words![3])
    expect(fixed.words![3].start).toBeGreaterThanOrEqual(2.8)
    expect(fixed.words![3].end).toBeLessThanOrEqual(3)
    expect(retime(s, 'all new here').words!.at(-1)!.end).toBeCloseTo(3.8)
  })
  it('finds words in the text, also without spaces, and gives up when they differ', () => {
    const w = (text: string) => ({ text, start: 0, end: 1 })
    expect(wordSpans('Hi, there.', [w(' Hi,'), w(' there.')])).toEqual([[0, 3], [4, 10]])
    expect(wordSpans('会議録', [w('会議'), w('録')])).toEqual([[0, 2], [2, 3]])
    expect(wordSpans('Hello there', [w('there')])).toBeNull()
  })
  it('finds the place in time and long silences', () => {
    const list = [segment('a', 5, 'one two'), segment('b', 7, 'three'), segment('c', 20, 'four')]
    expect([0, 5, 6.9, 7, 100].map((t) => segmentAt(list, t))).toEqual([-1, 0, 0, 1, 2])
    expect(silences(list, 21)).toEqual([[0, 4.75], [8.05, 19.75]])
  })
  it('replaces live pieces by their better version and searches', () => {
    const merged = mergeSegments([segment('a', 0, 'ninty'), segment('b', 5, 'pages')], [segment('a', 0, 'ninety'), segment('c', 3, 'Ninety')])
    expect(merged.map((s) => s.text)).toEqual(['ninety', 'Ninety', 'pages'])
    expect(findAll(merged, ' NINETY ').map((m) => m.row)).toEqual([0, 1])
  })
})

describe('list and levels', () => {
  it('builds only rows near the view', () => {
    const tops = offsets(1000, () => 50)
    expect(visibleRange(tops, 10_000, 500, 100)).toEqual([198, 213])
    expect(visibleRange(tops, 49_900, 500, 0)).toEqual([998, 1000])
    expect(visibleRange(offsets(0, () => 1), 0, 500)).toEqual([0, 0])
  })
  it('warns about a side that is silent for long, until it is heard', () => {
    const w = new SilenceWatch(20)
    expect([w.feed(0, 0), w.feed(0, 19), w.feed(0, 25), w.feed(0.2, 26), w.feed(0, 40)]).toEqual([0, 0, 25, 0, 0])
  })
  it('groups by day, newest first', () => {
    const item = (id: string, d: Date) => ({ ...meeting({ id, createdAt: d.toISOString() }), preview: '' })
    const now = new Date(2026, 0, 5, 9)
    const days = byDay([item('x', new Date(2026, 0, 4, 23, 50)), item('y', new Date(2026, 0, 5, 0, 5)), item('z', new Date(2026, 0, 5, 8))], now, 'en')
    expect(days.map((d) => [d.label, d.items.map((i) => i.id)])).toEqual([['Today', ['z', 'y']], ['Yesterday', ['x']]])
  })
})

describe('markdown', () => {
  it('never lets text become HTML or an unsafe link', () => {
    const html = renderToStaticMarkup(createElement(Markdown, { text: '# Hi <img src=x onerror=alert(1)>\n\n[go](javascript:alert(1)) **bold *in* it** `a*b*`' }))
    expect(html).not.toContain('<img')
    expect(html).toContain('[go](javascript:alert(1))')
    expect(html).toContain('<strong>bold <em>in</em> it</strong> <code>a*b*</code>')
  })
  it('reads nested lists, tasks and tables, and always ends', () => {
    expect(parse('- a\n  - b\n- [x] c\n\ntext\n| h | k |\n|---|---|\n| 1 | 2 |')).toEqual([
      { type: 'list', ordered: false, start: 1, items: [
        { text: 'a', children: [{ type: 'list', ordered: false, start: 1, items: [{ text: 'b', children: [] }] }] },
        { text: 'c', done: true, children: [] }
      ] },
      { type: 'p', text: 'text' },
      { type: 'table', rows: [['h', 'k'], ['1', '2']] }
    ])
    for (const odd of ['#', '```\nx', '- ', '>', '|', '   - x\n - y\n1. z\n\n\n- q', '***', '* * *']) expect(() => parse(odd)).not.toThrow()
  })
  it('turns times into buttons that jump', () => {
    const html = renderToStaticMarkup(createElement(Markdown, { text: 'Agreed [1:02:03]', onJump: () => {} }))
    expect(html).toContain('aria-label="Go to 1:02:03"')
  })
})
