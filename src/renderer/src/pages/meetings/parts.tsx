import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type TextareaHTMLAttributes } from 'react'
import type { ModelInfo } from '@shared/types'
import { invoke } from '@/lib/api'
import { Button, Progress, time } from '@/ui'
import { Icon as Shared, type IconName } from '@/ui/icons'
import { ask, fail, goTo, say, useAsked } from './state'
import { Markdown } from './markdown'

const own = {
  mark: 'M7 4.5h10v15l-5-4-5 4z',
  up: 'M6.5 14.5 12 9l5.500 5.500',
  back5: 'M5 5v5h5M5.300 10A7.500 7.500 0 1 1 4.500 13.500',
  on5: 'M19 5v5h-5M18.700 10A7.500 7.500 0 1 0 19.500 13.500'
} as const
export const Icon = ({ name, solid, size = 16 }: { name: IconName | keyof typeof own; solid?: boolean; size?: number }) => {
  const fill = solid ? 'currentColor' : 'none'
  return name in own ? (
    <svg viewBox="0 0 24 24" width={size} height={size} fill={fill} stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: 'none' }}>
      <path d={own[name as keyof typeof own]} />
    </svg>
  ) : <Shared name={name as IconName} size={size} fill={fill} />
}

/**
 * Text that saves itself. While it has the cursor it shows exactly what was typed, whatever the stored
 * meeting does; otherwise it shows the stored text.
 */
export function Writing({ value, onEdit, onEnter, single, ...rest }: {
  value: string
  onEdit: (text: string) => void
  onEnter?: () => void
  /** Enter ends the edit instead of making a new line */
  single?: boolean
} & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'>) {
  const [local, setLocal] = useState<string | null>(null)
  return (
    <textarea
      rows={1}
      {...rest}
      value={local ?? value}
      onFocus={(e) => { setLocal(value); rest.onFocus?.(e) }}
      onBlur={(e) => { setLocal(null); rest.onBlur?.(e) }}
      onChange={(e) => {
        const text = single ? e.target.value.replace(/\s*\n\s*/g, ' ') : e.target.value
        setLocal(text)
        onEdit(text)
      }}
      onKeyDown={(e) => {
        if (single && e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          onEnter ? onEnter() : e.currentTarget.blur()
        }
        rest.onKeyDown?.(e)
      }}
    />
  )
}

/** A panel next to the button that opened it. Escape or a click elsewhere closes it. */
export function Popover({ anchor, onClose, label, children }: { anchor: Element; onClose: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    const el = ref.current!
    el.showPopover()
    const place = (): void => {
      const a = anchor.getBoundingClientRect()
      const [w, h] = [el.offsetWidth, el.offsetHeight]
      const below = a.bottom + 6 + h <= innerHeight - 8
      el.style.top = `${Math.max(8, below ? a.bottom + 6 : a.top - h - 6)}px`
      el.style.left = `${Math.max(8, Math.min(a.left, innerWidth - w - 8))}px`
    }
    place()
    ;(el.querySelector<HTMLElement>('[autofocus], button:not(:disabled), input') ?? el).focus()
    const toggled = (e: Event): void => {
      if ((e as ToggleEvent).newState !== 'closed') return
      if (anchor instanceof HTMLElement && el.contains(document.activeElement)) anchor.focus()
      close.current()
    }
    el.addEventListener('toggle', toggled)
    window.addEventListener('resize', place)
    return () => {
      el.removeEventListener('toggle', toggled)
      window.removeEventListener('resize', place)
    }
  }, [anchor])
  return (
    <div
      ref={ref} popover="auto" className="mt-pop" role="dialog" aria-label={label} tabIndex={-1}
      onKeyDown={(e) => e.stopPropagation()}
    >{children}</div>
  )
}

const size = (mb: number): string => (mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.round(mb)} MB`)

/** Says what a missing model means and downloads it. Shows nothing once one is there. */
export function ModelOffer({ kind, models, children }: { kind: ModelInfo['kind']; models: ModelInfo[] | null; children: ReactNode }) {
  const all = models?.filter((m) => m.kind === kind) ?? []
  if (!all.length || all.some((m) => m.state === 'ready')) return null
  const model = all.find((m) => m.state === 'downloading') ?? all.find((m) => m.recommended) ?? all[0]
  const start = (): void => void invoke('models:download', model.id).catch(fail('The download did not start.'))
  return (
    <div className="mt-offer">
      <div className="mt-grow">{children}{model.state === 'error' && <p className="mt-bad">The download stopped. {model.error} Check your connection and try again.</p>}</div>
      {model.state === 'downloading' ? (
        <div className="mt-download">
          <span className="hint">{model.name}, {Math.round((model.progress ?? 0) * 100)}% of {size(model.sizeMB)}</span>
          <Progress value={model.progress ?? 0} label={`Downloading ${model.name}`} />
          <Button kind="quiet" onClick={() => void invoke('models:cancel', model.id).catch(fail('The download could not be stopped.'))}>Cancel</Button>
        </div>
      ) : (
        <Button onClick={start}>{model.state === 'error' ? 'Try again' : `Get the ${kind} model, ${size(model.sizeMB)}`}</Button>
      )}
    </div>
  )
}

/** Questions and answers about one meeting, or about all of them (id null). */
export function Ask({ id, titles, onJump, models, autoFocus }: {
  id: string | null
  titles?: Map<string, string>
  onJump?: (t: number) => void
  models: ModelInfo[] | null
  autoFocus?: boolean
}) {
  const asked = useAsked((s) => s.threads[id ?? '*'])
  const [text, setText] = useState('')
  const end = useRef<HTMLFormElement>(null)
  const count = asked?.length ?? 0
  const waiting = asked?.some((a) => !a.answer && !a.error) ?? false
  useEffect(() => { if (count) end.current?.scrollIntoView({ block: 'nearest' }) }, [count, waiting])
  const send = (question: string): void => {
    if (!question.trim() || waiting) return
    void ask(question.trim(), id)
    setText('')
  }
  const ideas = id ? ['What was decided?', 'What is still open?', 'What did I promise to do?'] : ['What did I promise this week?', 'Which decisions are still open?']
  return (
    <section className="mt-ask" aria-label={id ? 'Ask this meeting' : 'Ask all meetings'}>
      {!count && (
        <div className="mt-ideas">
          <p className="hint">{id ? 'Ask anything about this meeting.' : 'Ask across everything you have recorded.'} Answers point to where it was said, so you can check them.</p>
          <div>{ideas.map((q) => <button type="button" key={q} onClick={() => send(q)}>{q}</button>)}</div>
        </div>
      )}
      <ModelOffer kind="text" models={models}><p className="hint">Without a text model, answers are only passages found by their words.</p></ModelOffer>
      {asked?.map((a) => (
        <article key={a.id}>
          <h3 className="selectable">{a.question}</h3>
          {a.error ? <p className="mt-bad">There is no answer. {a.error}</p> : !a.answer ? <p className="mt-wait">Reading the {id ? 'transcript' : 'transcripts'}</p> : (
            <>
              <Markdown text={a.answer.text} onJump={onJump} />
              {a.answer.citations.length > 0 && (
                <ul className="mt-cites">
                  {a.answer.citations.map((c, i) => (
                    <li key={i}>
                      <button type="button" onClick={() => (c.meetingId === id && onJump ? onJump(c.at) : goTo(c.meetingId, c.at))}>
                        <b>{time(c.at)}</b>
                        <span>{c.meetingId !== id && <em>{titles?.get(c.meetingId) ?? 'Meeting'}</em>}{c.quote}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </article>
      ))}
      <form ref={end} onSubmit={(e) => { e.preventDefault(); send(text) }}>
        <input className="input" autoFocus={autoFocus} value={text} onChange={(e) => setText(e.target.value)} placeholder={id ? 'Ask about this meeting' : 'Ask about all your meetings'} aria-label="Question" />
        <Button type="submit" disabled={!text.trim() || waiting}>Ask</Button>
      </form>
    </section>
  )
}

export const copy = (id: string, what: 'summary' | 'transcript' | 'actions', done: string): void =>
  void invoke('meetings:copy', id, what).then(() => say({ text: done }), fail('Nothing was copied.'))

export const typing = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
