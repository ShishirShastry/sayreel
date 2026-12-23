import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { create } from 'zustand'
import { Icon, type IconName } from './icons'

type PopoverProps = {
  /** What the button says to screen readers, and as a tooltip when the button has no text */
  label: string
  /** Content of the button */
  button: ReactNode
  /** Class of the button. Default "btn" */
  buttonClass?: string
  align?: 'start' | 'end'
  disabled?: boolean
  role?: 'menu' | 'dialog'
  children: ReactNode | ((close: () => void) => ReactNode)
}

/** A button that opens a small panel beside it. Closes with Escape and on a click elsewhere. */
export function Popover({ label, button, buttonClass = 'btn', align = 'start', disabled, role = 'dialog', children }: PopoverProps) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const close = (): void => panel.current?.hidePopover()
  return (
    <>
      <button type="button" className={buttonClass} aria-label={label} title={typeof button === 'string' ? undefined : label} disabled={disabled}
        aria-haspopup={role} aria-expanded={open} popoverTarget={id}>{button}</button>
      <div ref={panel} id={id} popover="auto" role={role} aria-label={label} className={`popover ${align}`}
        onToggle={(e) => {
          const now = e.newState === 'open'
          setOpen(now)
          if (now) requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('button:not(:disabled), input, select, textarea, [tabindex]')?.focus())
        }}>
        {open && (typeof children === 'function' ? children(close) : children)}
      </div>
    </>
  )
}

export type MenuItem = { label: string; icon?: IconName; danger?: boolean; disabled?: boolean; checked?: boolean; onSelect: () => void } | '-'

/** A button with a list of actions. '-' draws a line. Without `button` it is a quiet "more" button. */
export function Menu({ items, label, button, buttonClass, align = 'end', disabled }: { items: MenuItem[] } & Omit<PopoverProps, 'children' | 'button' | 'role'> & { button?: ReactNode }) {
  const move = (e: KeyboardEvent<HTMLDivElement>): void => {
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    const to = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    all[to]?.focus()
  }
  return (
    <Popover label={label} role="menu" align={align} disabled={disabled} button={button ?? <Icon name="more" />} buttonClass={buttonClass ?? (button ? 'btn' : 'btn quiet icon')}>
      {(close) => (
        <div className="menu" onKeyDown={move}>
          {items.map((item, i) => item === '-' ? <hr key={i} /> : (
            <button type="button" key={i} role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked}
              className={item.danger ? 'danger' : ''} disabled={item.disabled} onClick={() => { close(); item.onSelect() }}>
              {item.icon && <Icon name={item.icon} size={16} />}
              <span>{item.label}</span>
              {item.checked && <Icon name="check" size={16} />}
            </button>
          ))}
        </div>
      )}
    </Popover>
  )
}

/** A window over the page. Put buttons in `actions`; the first button there gets no special meaning. */
export function Dialog({ open, title, onClose, children, actions, width = 440 }: { open: boolean; title: string; onClose: () => void; children?: ReactNode; actions?: ReactNode; width?: number }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog ref={ref} className="dialog" style={{ width }} aria-labelledby={id}
      onCancel={(e) => { if (e.target === ref.current) { e.preventDefault(); onClose() } }}
      onMouseDown={(e) => { if (e.target === ref.current) onClose() }}>
      {open && (
        <div className="dialog-body">
          <header><h2 id={id}>{title}</h2><button type="button" className="btn quiet icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
          <div className="dialog-content">{children}</div>
          {actions && <footer>{actions}</footer>}
        </div>
      )}
    </dialog>
  )
}

interface ToastItem { id: number; text: string; kind: 'info' | 'ok' | 'error'; action?: { label: string; run: () => void } }
interface Question { title: string; text?: string; action: string; danger?: boolean; answer: (yes: boolean) => void }
const store = create<{ toasts: ToastItem[]; question: Question | null }>(() => ({ toasts: [], question: null }))
let next = 1
const drop = (id: number): void => store.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))

/** A short message at the bottom of the main window. Errors stay until closed. */
export function toast(text: string, options: { kind?: ToastItem['kind']; action?: ToastItem['action'] } = {}): void {
  const id = next++
  const kind = options.kind ?? 'info'
  store.setState((s) => ({ toasts: [...s.toasts.filter((t) => t.text !== text), { id, text, kind, action: options.action }].slice(-3) }))
  if (kind !== 'error') setTimeout(() => drop(id), options.action ? 9000 : 4500)
}

/** Shows what went wrong, without the technical wrapping that Electron adds. For .catch(toastError). */
export const toastError = (error: unknown): void => toast(errorText(error), { kind: 'error' })
export const errorText = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')

/** Asks before something that can't be undone: if (await confirm({ title: 'Delete this meeting?', action: 'Delete', danger: true })) ... */
export const confirm = (q: Omit<Question, 'answer'>): Promise<boolean> =>
  new Promise((resolve) => {
    store.getState().question?.answer(false)
    store.setState({ question: { ...q, answer: (yes) => { store.setState({ question: null }); resolve(yes) } } })
  })

/** Draws toasts and confirm questions. The main window has one already. */
export function Overlays() {
  const { toasts, question } = store()
  return (
    <>
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.kind !== 'info' && <Icon name={t.kind === 'ok' ? 'check' : 'warning'} />}
            <span>{t.text}</span>
            {t.action && <button type="button" className="btn quiet" onClick={() => { drop(t.id); t.action?.run() }}>{t.action.label}</button>}
            <button type="button" className="btn quiet icon" aria-label="Close message" onClick={() => drop(t.id)}><Icon name="close" size={16} /></button>
          </div>
        ))}
      </div>
      <Dialog open={!!question} title={question?.title ?? ''} onClose={() => question?.answer(false)} actions={<>
        <button type="button" className="btn" onClick={() => question?.answer(false)}>Cancel</button>
        <button type="button" className={question?.danger ? 'btn danger-fill' : 'btn primary'} onClick={() => question?.answer(true)}>{question?.action}</button>
      </>}>{question?.text && <p>{question.text}</p>}</Dialog>
    </>
  )
}
