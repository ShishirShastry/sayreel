import type { ButtonHTMLAttributes, ReactNode } from 'react'
import './ui.css'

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

export const Slider = ({ value, min = 0, max = 1, step = 0.01, onChange, label }: { value: number; min?: number; max?: number; step?: number; onChange: (v: number) => void; label: string }) => (
  <input type="range" className="slider" aria-label={label} {...{ value, min, max, step }} onChange={(e) => onChange(Number(e.target.value))} />
)

export const Progress = ({ value, label }: { value: number; label: string }) => (
  <div className="progress" role="progressbar" aria-label={label} aria-valuenow={Math.round(value * 100)}><div style={{ width: `${value * 100}%` }} /></div>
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
