import { memo, useEffect, useMemo, useRef, useState, type PointerEvent as Press } from 'react'
import type { Word } from '@shared/types'
import { invoke } from '@/lib/api'
import { go } from '@/lib/route'
import { Button, errorText, Icon, Menu, toast } from '@/ui'
import * as A from './actions'
import { cut, isCut, outAt, restore } from './edit'
import { setTranscript } from './history'
import { edit, get, project, set, useEditor, useProject } from './store'
import { propose, rangeOfWords, wordsOf } from './transcript-edit'

export function TranscriptTab() {
  const p = useProject()
  const [state, setState] = useState<{ busy?: string; error?: string }>({})
  const [model, setModel] = useState(true)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    void invoke('models:list').then((all) => setModel(all.some((m) => m.kind === 'speech' && m.state === 'ready'))).catch(() => {})
    return () => { alive.current = false }
  }, [])

  const transcribe = async (): Promise<void> => {
    const { id } = project()
    const say = (next: typeof state): void => { if (alive.current) setState(next) }
    try {
      say({ busy: 'Reading the sound' })
      const pcm = await A.sound()
      say({ busy: 'Turning speech into text. You can go on editing.' })
      const transcript = await invoke('projects:transcribe', id, pcm)
      const h = get().history
      if (h?.now.id === id) set({ history: setTranscript(h, transcript) })
      say({})
    } catch (error) {
      say({ error: errorText(error) })
    }
  }

  if (!p.transcript) {
    return (
      <section className="sect">
        <header><h3>Words</h3></header>
        <p className="hint">Turn the speech into text, then cut the video by deleting words. This happens on this computer.</p>
        {!p.mic && !p.system ? <p className="hint">This video was recorded without sound.</p>
          : !model ? <><p className="hint">A speech model is needed first.</p><Button onClick={() => go('settings/models')}>Get a speech model</Button></>
            : <Button kind="primary" disabled={!!state.busy} onClick={() => void transcribe()}>Turn speech into text</Button>}
        {state.busy && <p className="working" role="status">{state.busy}</p>}
        {state.error && <p className="problem" role="alert">{state.error}</p>}
      </section>
    )
  }
  return (
    <>
      <header className="words-head">
        <h3>Words</h3>
        <Menu label="Clean up" button={<><Icon name="scissors" size={16} />Clean up</>} items={[
          { label: 'Remove filler words and long pauses', onSelect: () => find(true, true) },
          { label: 'Only filler words', onSelect: () => find(true, false) },
          { label: 'Only long pauses', onSelect: () => find(false, true) },
          '-',
          { label: 'Turn speech into text again', icon: 'refresh', disabled: !!state.busy, onSelect: () => void transcribe() }
        ]} />
      </header>
      {state.busy && <p className="working" role="status">{state.busy}</p>}
      {state.error && <p className="problem" role="alert">{state.error}</p>}
      <Proposed />
      <Words />
    </>
  )
}

function find(fillers: boolean, pauses: boolean): void {
  const p = project()
  const items = propose(p.transcript!, p.clips, { fillers, pauses })
  if (items.length) set({ proposal: { title: fillers && pauses ? 'Fillers and pauses' : fillers ? 'Filler words' : 'Long pauses', items, kept: new Set() } })
  else toast('Nothing to clean up was found.')
}

/** What would go, one by one */
function Proposed() {
  const proposal = useEditor((s) => s.proposal)
  if (!proposal) return null
  return (
    <ul className="proposed" aria-label="What will be removed">
      {proposal.items.map((item) => (
        <li key={item.id}>
          <label><input type="checkbox" checked={!proposal.kept.has(item.id)} onChange={(e) => {
            const kept = new Set(proposal.kept)
            if (e.target.checked) kept.delete(item.id)
            else kept.add(item.id)
            set({ proposal: { ...proposal, kept } })
          }} />{item.label}</label>
          <button type="button" onClick={() => { get().player?.seek(Math.max(0, outAt(project().clips, item.start) - 1)); get().player?.play(1) }}>Listen</button>
        </li>
      ))}
    </ul>
  )
}

/** The text. A drag or Shift + arrows chooses words, Delete cuts them from the video. */
function Words() {
  const p = useProject()
  const player = useEditor((s) => s.player)
  const box = useRef<HTMLDivElement>(null)
  const [chosen, setChosen] = useState<[number, number] | null>(null)
  const dragging = useRef(false)
  const { words, paragraphs } = useMemo(() => {
    const words: Word[] = []
    const paragraphs = p.transcript!.segments.map((s) => {
      const first = words.length
      const own = wordsOf(s)
      words.push(...own)
      return { id: s.id, first, words: own }
    })
    return { words, paragraphs }
  }, [p.transcript])
  const gone = useMemo(() => words.map((w) => isCut(p.clips, (w.start + w.end) / 2)), [words, p.clips])
  const [from, to] = chosen ? [Math.min(...chosen), Math.max(...chosen)] : [-1, -1]
  const allGone = chosen !== null && gone.slice(from, to + 1).every(Boolean)

  // The spoken word is marked without React.
  useEffect(() => {
    let last: Element | null = null
    const off = player?.onTime(() => {
      const t = A.hereInSource()
      let [low, high] = [0, words.length - 1]
      while (low < high) {
        const mid = (low + high + 1) >> 1
        if (words[mid].start <= t) low = mid
        else high = mid - 1
      }
      const el = words[low] && t <= words[low].end + 0.3 && t >= words[low].start ? box.current?.querySelector(`[data-i="${low}"]`) ?? null : null
      if (el === last) return
      last?.classList.remove('now')
      el?.classList.add('now')
      last = el
      if (el && player.rate) el.scrollIntoView({ block: 'nearest' })
    })
    return () => { off?.(); last?.classList.remove('now') }
  }, [player, words])

  const indexOf = (e: Press): number | null => {
    const at = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.dataset.i
    return at === undefined ? null : Number(at)
  }
  const seek = (i: number): void => player?.seek(outAt(p.clips, words[i].start))
  const apply = (): void => {
    if (!chosen) return
    const range = rangeOfWords(words, from, to)
    edit({ clips: allGone ? restore(p.clips, range) : cut(p.clips, [range]) })
  }

  if (!words.length) return <p className="hint">No speech was found.</p>
  return (
    <>
      <div ref={box} className="words-text" tabIndex={0} role="group" aria-label="Text of the video. Arrow keys choose words, Delete cuts them."
        onPointerDown={(e) => {
          const i = indexOf(e)
          if (i === null || e.button !== 0) return void setChosen(null)
          dragging.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          setChosen(e.shiftKey && chosen ? [chosen[0], i] : [i, i])
          if (!e.shiftKey) seek(i)
        }}
        onPointerMove={(e) => {
          const i = dragging.current ? indexOf(e) : null
          if (i !== null) setChosen((c) => (c && c[1] !== i ? [c[0], i] : c))
        }}
        onPointerUp={() => { dragging.current = false }}
        onDoubleClick={() => {
          // The whole sentence
          if (from < 0) return
          let [a, b] = [from, to]
          const ends = (i: number): boolean => /[.!?…]$/.test(words[i].text.trim())
          while (a > 0 && !ends(a - 1)) a--
          while (b < words.length - 1 && !ends(b)) b++
          setChosen([a, b])
        }}
        onKeyDown={(e) => {
          const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
          if (step) {
            const next = Math.min(words.length - 1, Math.max(0, (chosen?.[1] ?? -1) + step))
            setChosen(e.shiftKey && chosen ? [chosen[0], next] : [next, next])
            if (!e.shiftKey) seek(next)
          } else if (e.key === 'Delete' || e.key === 'Backspace') apply()
          else if (e.key === 'Escape' && chosen) setChosen(null)
          else return
          e.preventDefault()
        }}>
        {paragraphs.map((s) => {
          const last = s.first + s.words.length - 1
          const inside = from <= last && to >= s.first
          return <Paragraph key={s.id} words={s.words} first={s.first} gone={gone.slice(s.first, last + 1).map(Number).join('')} from={inside ? from : -1} to={inside ? to : -1} />
        })}
      </div>
      <div className="words-foot">
        {chosen ? <Button onClick={apply}><Icon name={allGone ? 'undo' : 'scissors'} size={16} />{allGone ? 'Bring back' : `Cut ${to - from + 1 === 1 ? 'this word' : `${to - from + 1} words`}`}</Button>
          : <p className="hint">Drag over words to cut them. Double-click takes a sentence.</p>}
      </div>
    </>
  )
}

const Paragraph = memo(function Paragraph({ words, first, gone, from, to }: { words: Word[]; first: number; gone: string; from: number; to: number }) {
  return <p>{words.map((w, k) => <span key={k} data-i={first + k} className={`${gone[k] === '1' ? 'gone' : ''} ${first + k >= from && first + k <= to ? 'chosen' : ''}`}>{w.text.trim()} </span>)}</p>
})
