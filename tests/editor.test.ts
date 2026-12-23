import { describe, expect, it } from 'vitest'
import type { Transcript, VideoClip, VideoProject } from '@shared/types'
import { change, endStep, redo, setTranscript, startHistory, undo } from '@/pages/editor/history'
import * as e from '@/pages/editor/edit'
import { captionCues, propose, rangeOfWords, toSrt, allWords, withShownWords } from '@/pages/editor/transcript-edit'

const clip = (id: string, start: number, end: number, speed = 1): VideoClip => ({ id, start, end, speed })
const spans = (clips: VideoClip[]) => clips.map((c) => [+c.start.toFixed(3), +c.end.toFixed(3), c.speed])

describe('clips', () => {
  const clips = [clip('a', 0, 10), clip('b', 20, 30, 2)]
  it('maps between recording and finished video at cuts and speeds', () => {
    expect(e.totalOf(clips)).toBe(15)
    expect(e.outAt(clips, 25)).toBe(12.5)
    expect(e.outAt(clips, 15)).toBe(10)
    expect(e.sourceAt(clips, 10, 'start')).toBe(20)
    expect(e.sourceAt(clips, 10, 'end')).toBe(10)
    expect(e.sourceAt(clips, 12.5)).toBe(25)
  })
  it('splits at the playhead, not at an edge', () => {
    expect(spans(e.split(clips, 12.5))).toEqual([[0, 10, 1], [20, 25, 2], [25, 30, 2]])
    expect(e.split(clips, 10)).toBe(clips)
  })
  it('trims without crossing neighbours', () => {
    expect(e.trim(clips, 'b', 'start', 5, 40)[1].start).toBe(10)
    expect(e.trim(clips, 'b', 'end', 99, 40)[1].end).toBe(40)
    expect(e.trim(clips, 'a', 'end', -5, 40)[0].end).toBeCloseTo(e.MIN_CLIP)
  })
  it('cuts, brings back and never removes everything', () => {
    const one = [clip('a', 0, 10)]
    const cut = e.cut(one, [{ start: 2, end: 3 }, { start: 2.5, end: 4 }])
    expect(spans(cut)).toEqual([[0, 2, 1], [4, 10, 1]])
    expect(new Set(cut.map((c) => c.id)).size).toBe(2)
    expect(spans(e.restore(cut, { start: 2, end: 4 }))).toEqual([[0, 10, 1]])
    expect(spans(e.restore(clips, { start: 14, end: 15 }))).toEqual([[0, 10, 1], [14, 15, 1], [20, 30, 2]])
    expect(e.cut(one, [{ start: 0, end: 10 }])).toBe(one)
    expect(e.remove(one, 'a')).toBe(one)
  })
  it('speeds up typing only', () => {
    const r = e.typingRanges([{ start: 2, end: 3 }, { start: 3.4, end: 5 }, { start: 8, end: 8.4 }])
    expect(r).toEqual([{ start: 2, end: 5 }])
    expect(spans(e.speedUp([clip('a', 0, 10)], r))).toEqual([[0, 2, 1], [2, 5, 3], [5, 10, 1]])
  })
  it('finds quiet stretches', () => {
    const pcm = new Float32Array(16000 * 6).map((_, i) => (i / 16000 > 2 && i / 16000 < 4 ? 0.0005 : 0.3) * Math.sin(i / 5))
    const [r, ...rest] = e.findSilences(pcm)
    expect(rest).toEqual([])
    expect(r.start).toBeCloseTo(2.15, 1)
    expect(r.end).toBeCloseTo(3.85, 1)
    expect(e.findSilences(new Float32Array(32000))).toEqual([])
  })
  it('fits new ranges between others', () => {
    const list = [{ id: 'x', start: 5, end: 8 }]
    expect(e.fitNew(list, 4, 3, 20)).toEqual({ start: 2, end: 5 })
    expect(e.fitNew(list, 6, 3, 20)).toBeNull()
  })
})

describe('history', () => {
  const p = (title: string) => ({ title }) as VideoProject
  it('makes a drag one step and keeps transcripts through undo', () => {
    let h = startHistory(p('a'))
    for (const t of ['b', 'c', 'd']) h = change(h, p(t), 'drag')
    h = change(endStep(h), p('e'), 'drag')
    h = setTranscript(h, { segments: [] })
    expect(undo(h).now.title).toBe('d')
    h = undo(undo(h))
    expect(h.now).toEqual({ title: 'a', transcript: { segments: [] } })
    expect(redo(h).now.title).toBe('d')
    expect(change(h, p('z')).future).toEqual([])
  })
})

describe('transcript', () => {
  const word = (text: string, start: number, end: number) => ({ text, start, end })
  const transcript: Transcript = {
    segments: [{
      id: '1', start: 0, end: 6, text: '',
      words: [word('So,', 0, 0.3), word('um,', 0.35, 0.6), word('open', 0.65, 1), word('it.', 1, 1.3), word('Then', 4, 4.3), word('stop.', 4.3, 5)]
    }]
  }
  const clips = [clip('a', 0, 6)]
  it('finds fillers and pauses without touching other words', () => {
    const found = propose(transcript, clips, { fillers: true, pauses: true })
    expect(found.map((f) => f.label)).toEqual(['um', '2.7 s pause'])
    expect(found[0].start).toBeGreaterThanOrEqual(0.3)
    expect(found[0].end).toBeLessThanOrEqual(0.65)
    const after = e.cut(clips, found)
    expect(propose(transcript, after, { fillers: true, pauses: true })).toEqual([])
    const cues = captionCues(transcript, after)
    expect(cues.map((c) => c.text)).toEqual(['So, open it.', 'Then stop.'])
    expect(cues[1].start).toBeCloseTo(e.outAt(after, 4))
    expect(toSrt(cues)).toMatch(/^1\n00:00:00,000 --> 00:00:0\d,\d{3}\nSo, open it\./)
  })
  it('draws no captions for words that were cut', () => {
    const p = { transcript, clips: e.cut(clips, [{ start: 0.33, end: 0.62 }]), style: { captions: { visible: true } } } as VideoProject
    expect(withShownWords(p).transcript!.segments[0].text).toBe('So, open it. Then stop.')
    expect(withShownWords({ ...p, clips })).toEqual({ ...p, clips })
  })
  it('splits long captions evenly', () => {
    const text = 'Um today I will show you how to add a new bed.'
    const cues = captionCues({ segments: [{ id: '1', start: 0, end: 5, text }] }, clips)
    expect(cues.map((c) => c.text).join(' ')).toBe(text)
    expect(cues).toHaveLength(2)
    expect(Math.min(...cues.map((c) => c.text.length))).toBeGreaterThan(15)
  })
  it('spreads words when there are no word times', () => {
    const w = allWords({ segments: [{ id: '1', start: 2, end: 4, text: 'one two' }] })
    expect(w).toHaveLength(2)
    expect(w[1].end).toBeCloseTo(4)
    expect(rangeOfWords(w, 0, 0).end).toBeLessThanOrEqual(w[1].start)
  })
})
