/*
 * Controls for every page. Import from '@/ui'.
 *   Button, Field, Switch, Segmented, Slider, Progress, Empty, time(seconds)
 *   Tabs      like Segmented, but quiet words with a line: the parts of one page
 *   Icon      <Icon name="trash" size={16} />            names are in ./icons.tsx
 *   Popover   <Popover label="Filter" button="Filter">...</Popover>        children may be (close) => ...
 *   Menu      <Menu label="More" items={[{ label: 'Delete', icon: 'trash', danger: true, onSelect }, '-']} />
 *   Dialog    <Dialog open title onClose actions={<Button/>}>...</Dialog>
 *   toast     toast('Copied', { kind: 'ok' }); invoke(...).catch(toastError); errorText(error)
 *   confirm   if (await confirm({ title: 'Delete this?', text, action: 'Delete', danger: true })) ...
 *   Row       <Row title="Play a sound" hint="..."><Switch/></Row>         one line of settings, inside a .card
 * Toasts and confirm only show in the main window.
 */
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import './ui.css'

export { Icon, type IconName } from './icons'
export { confirm, Dialog, errorText, Menu, type MenuItem, Overlays, Popover, toast, toastError } from './overlays'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'quiet' | 'danger'; icon?: boolean }
export const Button = ({ kind, icon, className = '', ...rest }: ButtonProps) => (
  <button type="button" className={`btn ${kind ?? ''} ${icon ? 'icon' : ''} ${className}`} {...rest} />
)

export const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
  <label className="field">
    <span>{label}</span>
    {children}
    {hint && <small>{hint}</small>}
  </label>
)

export const Switch = ({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) => (
  <input type="checkbox" role="switch" className="switch" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
)

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button type="button" key={v} aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  )
}

/** The parts of one page, as quiet words. */
export function Tabs<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {options.map(([v, text]) => <button type="button" key={v} aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  )
}

/** Keys as small caps, such as Ctrl Shift 2 */
export const Kbd = ({ keys }: { keys: string[] }) => <span className="keys">{keys.map((k, i) => <kbd key={i}>{k}</kbd>)}</span>

export const Slider = ({ value, min = 0, max = 1, step = 0.01, onChange, label }: { value: number; min?: number; max?: number; step?: number; onChange: (v: number) => void; label: string }) => (
  <input type="range" className="slider" aria-label={label} {...{ value, min, max, step }} onChange={(e) => onChange(Number(e.target.value))} />
)

export const Progress = ({ value, label }: { value: number; label: string }) => (
  <div className="progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}><div style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }} /></div>
)

export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="empty"><h2>{title}</h2>{children}</div>
)

export const time = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds))
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60]
  const tail = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${tail}` : `${m}:${tail}`
}

export const Row = ({ title, hint, children }: { title: ReactNode; hint?: ReactNode; children?: ReactNode }) => (
  <div className="setting"><div><div className="setting-title">{title}</div>{hint && <div className="hint">{hint}</div>}</div><div className="setting-control">{children}</div></div>
)
