import { Fragment, type ReactNode } from 'react'
import { invoke } from '@/lib/api'

/** Small markdown reader. Text from a model only ever becomes React text, never HTML. */
export type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'p' | 'quote' | 'code'; text: string }
  | { type: 'list'; ordered: boolean; start: number; items: Item[] }
  | { type: 'table'; rows: string[][] }
  | { type: 'hr' }
export interface Item { text: string; done?: boolean; children: Block[] }

const bullet = /^(\s*)(?:([-*+•])|(\d{1,4})[.)])\s+(.*)$/
const cells = (line: string): string[] => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())

const isTable = (lines: string[], i: number): boolean => lines[i].includes('|') && /^\s*\|?\s*:?-{2,}[-:|\s]*$/.test(lines[i + 1] ?? '') && lines[i + 1].includes('|')

export function parse(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')
  const out: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (!line.trim()) i++
    else if (/^\s{0,3}```/.test(line)) {
      const body: string[] = []
      for (i++; i < lines.length && !/^\s{0,3}```/.test(lines[i]); i++) body.push(lines[i])
      i++
      out.push({ type: 'code', text: body.join('\n') })
    } else if (heading) {
      out.push({ type: 'heading', level: heading[1].length, text: heading[2] })
      i++
    } else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push({ type: 'hr' })
      i++
    } else if (/^\s*>/.test(line)) {
      const body: string[] = []
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*>\s?/, ''))
      out.push({ type: 'quote', text: body.join('\n').trim() })
    } else if (isTable(lines, i)) {
      const rows = [cells(line)]
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]))
      out.push({ type: 'table', rows })
    } else if (bullet.test(line)) {
      const [block, next] = list(lines, i)
      out.push(block)
      i = next
    } else {
      const body = [line.trim()]
      for (i++; i < lines.length && lines[i].trim() && !bullet.test(lines[i]) && !isTable(lines, i) && !/^\s{0,3}(#{1,6}\s|>|```)/.test(lines[i]); i++) body.push(lines[i].trim())
      out.push({ type: 'p', text: body.join('\n') })
    }
  }
  return out
}

function list(lines: string[], from: number): [Block, number] {
  const first = bullet.exec(lines[from])!
  const indent = first[1].length
  const ordered = !!first[3]
  const items: Item[] = []
  let i = from
  while (i < lines.length) {
    const m = bullet.exec(lines[i])
    if (m && m[1].length < indent) break
    if (m && m[1].length >= indent + 2 && items.length) {
      const [child, next] = list(lines, i)
      items.at(-1)!.children.push(child)
      i = next
    } else if (m) {
      if (!!m[3] !== ordered) break
      const box = /^\[([ xX])\]\s+(.*)$/.exec(m[4])
      items.push({ text: box ? box[2] : m[4], ...(box && { done: box[1] !== ' ' }), children: [] })
      i++
    } else if (!lines[i].trim()) {
      const next = bullet.exec(lines[i + 1] ?? '')
      if (!next || next[1].length < indent) break
      i++
    } else if (/^\s{2,}\S/.test(lines[i]) && items.length) {
      items.at(-1)!.text += ` ${lines[i].trim()}`
      i++
    } else break
  }
  return [{ type: 'list', ordered, start: Number(first[3] ?? 1), items }, i]
}

const inlineRule = /(`[^`\n]+`)|\*\*(\S(?:.*?\S)?)\*\*|__(\S(?:.*?\S)?)__|\*([^\s*](?:[^*\n]*[^\s*])?)\*|(?<![\w])_([^\s_](?:[^_\n]*[^\s_])?)_(?![\w])|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|[[(]((?:\d{1,2}:)?\d{1,3}:\d{2})[\])]/g

export const seconds = (clock: string): number => clock.split(':').reduce((t, part) => t * 60 + Number(part), 0)

export function Inline({ text, onJump }: { text: string; onJump?: (t: number) => void }): ReactNode {
  const out: ReactNode[] = []
  let at = 0
  for (const m of text.matchAll(inlineRule)) {
    if (m.index > at) out.push(text.slice(at, m.index))
    at = m.index + m[0].length
    const inner = (t: string): ReactNode => <Inline text={t} onJump={onJump} />
    const key = m.index
    if (m[1]) out.push(<code key={key}>{m[1].slice(1, -1)}</code>)
    else if (m[2] ?? m[3]) out.push(<strong key={key}>{inner(m[2] ?? m[3])}</strong>)
    else if (m[4] ?? m[5]) out.push(<em key={key}>{inner(m[4] ?? m[5])}</em>)
    else if (m[6]) out.push(<button key={key} type="button" className="mt-link" title={m[7]} onClick={() => void invoke('app:openExternal', m[7])}>{m[6]}</button>)
    else if (onJump) out.push(<button key={key} type="button" className="mt-stamp" aria-label={`Go to ${m[8]}`} onClick={() => onJump(seconds(m[8]))}>{m[8]}</button>)
    else out.push(m[0])
  }
  out.push(text.slice(at))
  return out.map((node, i) => <Fragment key={i}>{node}</Fragment>)
}

function Blocks({ blocks, onJump }: { blocks: Block[]; onJump?: (t: number) => void }): ReactNode {
  const top = Math.min(...blocks.map((b) => (b.type === 'heading' ? b.level : 9)))
  return blocks.map((b, i) => {
    switch (b.type) {
      case 'heading': {
        const H = b.level === top ? 'h3' : 'h4'
        return <H key={i}><Inline text={b.text} onJump={onJump} /></H>
      }
      case 'p': return <p key={i}><Inline text={b.text} onJump={onJump} /></p>
      case 'quote': return <blockquote key={i}><Inline text={b.text} onJump={onJump} /></blockquote>
      case 'code': return <pre key={i}>{b.text}</pre>
      case 'hr': return <hr key={i} />
      case 'table': return (
        <div className="mt-table" key={i}><table>
          <thead><tr>{b.rows[0].map((c, j) => <th key={j}><Inline text={c} onJump={onJump} /></th>)}</tr></thead>
          <tbody>{b.rows.slice(1).map((r, k) => <tr key={k}>{r.map((c, j) => <td key={j}><Inline text={c} onJump={onJump} /></td>)}</tr>)}</tbody>
        </table></div>
      )
      case 'list': {
        const items = b.items.map((item, j) => (
          <li key={j} className={item.done === undefined ? undefined : 'task'}>
            {item.done !== undefined && <span aria-label={item.done ? 'Done' : 'To do'}>{item.done ? '☑ ' : '☐ '}</span>}
            <Inline text={item.text} onJump={onJump} />
            {item.children.length > 0 && <Blocks blocks={item.children} onJump={onJump} />}
          </li>
        ))
        return b.ordered ? <ol key={i} start={b.start}>{items}</ol> : <ul key={i}>{items}</ul>
      }
    }
  })
}

export const Markdown = ({ text, onJump }: { text: string; onJump?: (t: number) => void }) => (
  <div className="mt-md selectable"><Blocks blocks={parse(text)} onJump={onJump} /></div>
)
