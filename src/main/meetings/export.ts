import { crc32, deflateRawSync } from 'node:zlib'
import { languageName } from '@shared/languages'
import type { Meeting, Segment, TranslatedLine } from '@shared/types'

// ---------- Pieces ----------
interface Run { text: string; bold?: boolean; italic?: boolean }
interface Block { kind: 'title' | 'h1' | 'h2' | 'h3' | 'p' | 'bullet' | 'number' | 'todo'; runs: Run[]; depth?: number; done?: boolean; mark?: string; newPage?: boolean }

const clock = (t: number): string => {
  const s = Math.max(0, Math.floor(t))
  const two = (n: number): string => String(n).padStart(2, '0')
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`
}

export function speakerName(m: Meeting, key: string | undefined): string {
  if (!key) return ''
  const n = /^s(\d+)$/.exec(key)
  return m.speakers[key]?.trim() || (n ? `Speaker ${n[1]}` : key === 'me' ? 'Me' : 'Others')
}

export function inline(text: string): Run[] {
  const runs: Run[] = []
  let last = 0
  for (const m of text.matchAll(/\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])/g)) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index) })
    runs.push(m[3] ? { text: m[3], italic: true } : { text: m[1] ?? m[2], bold: true })
    last = m.index + m[0].length
  }
  if (last < text.length) runs.push({ text: text.slice(last) })
  return runs
}

export function parseMarkdown(markdown: string): Block[] {
  const out: Block[] = []
  let open = false
  for (const line of markdown.split('\n')) {
    if (!line.trim()) { open = false; continue }
    const depth = Math.min(3, Math.floor(/^\s*/.exec(line)![0].replace(/\t/g, '  ').length / 2))
    const s = line.trim()
    let m: RegExpExecArray | null
    if ((m = /^(#{1,6})\s+(.*)$/.exec(s))) {
      out.push({ kind: m[1].length === 1 ? 'h1' : m[1].length === 2 ? 'h2' : 'h3', runs: inline(m[2]) })
      open = false
    } else if ((m = /^[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(s))) out.push({ kind: 'todo', done: m[1] !== ' ', depth, runs: inline(m[2]) })
    else if ((m = /^[-*+•]\s+(.*)$/.exec(s))) out.push({ kind: 'bullet', depth, runs: inline(m[1]) })
    else if ((m = /^(\d+[.)])\s+(.*)$/.exec(s))) out.push({ kind: 'number', depth, mark: m[1], runs: inline(m[2]) })
    else if (/^(-{3,}|\*{3,})$/.test(s)) open = false
    else if (open) out[out.length - 1].runs.push(...inline(` ${s}`))
    else {
      out.push({ kind: 'p', runs: inline(s) })
      open = true
    }
  }
  return out
}

function summaryBlocks(m: Meeting): Block[] {
  return m.summary?.markdown.trim() ? parseMarkdown(m.summary.markdown) : []
}
export type Words = 'original' | 'translation' | 'both'
/** The translation of a segment or an action, unless its words were changed since */
function translated(m: Meeting, x: { id: string; text: string }): TranslatedLine | undefined {
  const line = m.translateTo ? m.translations?.[m.translateTo]?.[x.id] : undefined
  return line?.of === x.text ? line : undefined
}
const shown = (m: Meeting, x: { id: string; text: string }, words: Words): string => {
  const line = words === 'original' ? undefined : translated(m, x)
  if (!line) return x.text
  if (words === 'both') return `${x.text.trim()} / ${marked(line)}`
  // Whoever checks a doubtful line needs the words it came from.
  return line.check && line.text !== x.text ? `${line.text} [check this line: ${x.text.trim()}]` : marked(line)
}
const marked = (line: TranslatedLine): string => `${line.text}${line.check ? ' [check this line]' : ''}`

function actionBlocks(m: Meeting, words: Words = 'original'): Block[] {
  return m.actions.map((a) => ({ kind: 'todo', done: a.done, runs: [{ text: shown(m, a, words) }, ...(a.owner ? [{ text: ` (${a.owner})` }] : [])] }))
}

/** Pieces that one person says in a row become one paragraph. */
export function turns(m: Meeting): { at: number; name: string; text: string; other?: string }[] {
  const out: { at: number; name: string; text: string; other?: string; key?: string; end: number }[] = []
  for (const s of m.transcript.segments) {
    const line = translated(m, s)
    const other = line && marked(line)
    const last = out[out.length - 1]
    if (last && last.key === s.speaker && s.start - last.end < 4 && last.text.length < 600) {
      last.text += ` ${s.text.trim()}`
      last.other = [last.other, other].filter(Boolean).join(' ') || undefined
      last.end = s.end
    } else out.push({ at: s.start, name: speakerName(m, s.speaker), text: s.text.trim(), other, key: s.speaker, end: s.end })
  }
  return out.map(({ at, name, text, other }) => ({ at, name, text, ...(other ? { other } : {}) }))
}

/** One heading higher, so that each meeting is a chapter in a file with many */
const lower: Partial<Record<Block['kind'], Block['kind']>> = { title: 'h1', h1: 'h2', h2: 'h3' }
function documentOfAll(meetings: Meeting[], words: Words): Block[] {
  return [
    { kind: 'title', runs: [{ text: `Meetings (${meetings.length})` }] },
    ...meetings.flatMap((m) => document(m, words).map((b) => ({ ...b, kind: lower[b.kind] ?? b.kind, newPage: b.kind === 'title' })))
  ]
}

function document(m: Meeting, words: Words = 'original'): Block[] {
  const language = m.translateTo && m.translations?.[m.translateTo] ? languageName(m.translateTo) : ''
  if (!language) words = 'original'
  const title = (text: string): Block => ({ kind: 'h1', runs: [{ text }] })
  const date = new Date(m.createdAt).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' })
  const blocks: Block[] = [
    { kind: 'title', runs: [{ text: m.title }] },
    { kind: 'p', runs: [{ text: `${date}, ${Math.max(1, Math.round(m.duration / 60))} min` }] }
  ]
  const summary = summaryBlocks(m)
  if (summary.length) blocks.push(title('Summary'), ...summary.map((b): Block => (b.kind === 'h1' ? { ...b, kind: 'h2' } : b)))
  if (m.actions.length) blocks.push(title('Actions'), ...actionBlocks(m, words))
  if (m.notes.trim()) blocks.push(title('Notes'), ...parseMarkdown(m.notes).map((b): Block => (b.kind === 'h1' ? { ...b, kind: 'h2' } : b)))
  if (m.transcript.segments.length) {
    blocks.push(title(words === 'original' ? 'Transcript' : `Transcript${words === 'both' ? ' and' : ' in'} ${language}${words === 'both' ? ' translation' : ''}`))
    // For a translation alone each piece stands on its own, so that one without a translation shows its original words.
    const source = words === 'translation' ? { ...m, transcript: { segments: m.transcript.segments.map((s) => ({ ...s, text: shown(m, s, words) })) } } : m
    for (const t of turns(source)) blocks.push({ kind: 'p', runs: [{ text: `${t.name ? `${t.name} ` : ''}[${clock(t.at)}]`, bold: true }, { text: ` ${t.text}` }] }, ...(words === 'both' && t.other ? [{ kind: 'p' as const, runs: [{ text: t.other, italic: true }] }] : []))
  }
  return blocks
}

// ---------- Text ----------
function toMarkdown(blocks: Block[]): string {
  const run = (r: Run): string => (r.bold ? `**${r.text}**` : r.italic ? `*${r.text}*` : r.text)
  const lists = ['bullet', 'number', 'todo']
  return blocks.map((b, i) => {
    const text = b.runs.map(run).join('')
    const pad = '  '.repeat(b.depth ?? 0)
    const line = {
      title: `# ${text}`, h1: `## ${text}`, h2: `### ${text}`, h3: `#### ${text}`, p: text,
      bullet: `${pad}- ${text}`, number: `${pad}${b.mark} ${text}`, todo: `${pad}- [${b.done ? 'x' : ' '}] ${text}`
    }[b.kind]
    const next = blocks[i + 1]
    return line + (next && lists.includes(b.kind) && lists.includes(next.kind) ? '\n' : '\n\n')
  }).join('').trimEnd() + '\n'
}

function toText(blocks: Block[]): string {
  const lists = ['bullet', 'number', 'todo']
  return blocks.map((b, i) => {
    const text = b.runs.map((r) => r.text).join('')
    const pad = '  '.repeat(b.depth ?? 0)
    const line = b.kind === 'bullet' ? `${pad}• ${text}` : b.kind === 'number' ? `${pad}${b.mark} ${text}` : b.kind === 'todo' ? `${pad}${b.done ? '☑' : '☐'} ${text}` : text
    const next = blocks[i + 1]
    return line + (next && ((lists.includes(b.kind) && lists.includes(next.kind)) || /^h\d$/.test(b.kind)) ? '\n' : '\n\n')
  }).join('').trimEnd() + '\n'
}

const escape = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function toHtml(blocks: Block[]): string {
  let html = ''
  let list: 'ul' | 'ol' | null = null
  for (const b of blocks) {
    const want = b.kind === 'number' ? 'ol' : b.kind === 'bullet' || b.kind === 'todo' ? 'ul' : null
    if (want !== list) html += `${list ? `</${list}>` : ''}${want ? `<${want}>` : ''}`
    list = want
    const text = b.runs.map((r) => (r.bold ? `<b>${escape(r.text)}</b>` : r.italic ? `<i>${escape(r.text)}</i>` : escape(r.text))).join('')
    const tag = { title: 'h1', h1: 'h2', h2: 'h3', h3: 'h4', p: 'p', bullet: 'li', number: 'li', todo: 'li' }[b.kind]
    html += `<${tag}>${b.kind === 'todo' ? (b.done ? '☑ ' : '☐ ') : ''}${text}</${tag}>`
  }
  return html + (list ? `</${list}>` : '')
}

export function forClipboard(m: Meeting, what: 'summary' | 'transcript' | 'actions', words: Words = 'original'): { text: string; html: string } {
  const blocks = what === 'summary' ? summaryBlocks(m) : what === 'actions' ? actionBlocks(m)
    : document({ ...m, summary: undefined, actions: [], notes: '' }, words).slice(3)
  if (!blocks.length) throw new Error(what === 'summary' ? 'There is no summary yet.' : what === 'actions' ? 'There are no actions yet.' : 'There is no transcript yet.')
  return { text: toText(blocks), html: toHtml(blocks) }
}

// ---------- Subtitles ----------
export function toSrt(m: Meeting, words: Words = 'original'): string {
  const time = (t: number): string => {
    const ms = Math.max(0, Math.round(t * 1000))
    const two = (n: number): string => String(Math.floor(n)).padStart(2, '0')
    return `${two(ms / 3600000)}:${two((ms / 60000) % 60)}:${two((ms / 1000) % 60)},${String(ms % 1000).padStart(3, '0')}`
  }
  const cues = m.transcript.segments.flatMap((s) => {
    const line = words === 'original' ? undefined : translated(m, s)
    // The timing of single words does not fit a translation.
    const other = line && split({ ...s, words: undefined, text: line.text })
    const parts = !other ? split(s) : words === 'translation' ? other : side(s, line.text)
    return parts.map((p, i) => ({ ...p, name: i ? '' : speakerName(m, s.speaker) }))
  })
  return cues.map((c, i) => {
    const text = `${c.name ? `${c.name}: ` : ''}${c.text}`
    return `${i + 1}\r\n${time(c.start)} --> ${time(Math.max(c.end, c.start + 0.3))}\r\n${text.split('\n').map(wrap).join('\r\n')}\r\n`
  }).join('\r\n')
}

/** Original and translation in the same subtitles: both are cut into equally many parts */
function side(s: Segment, other: string): { start: number; end: number; text: string }[] {
  const own = split(s)
  const theirs = split({ ...s, words: undefined, text: other })
  const count = Math.max(own.length, theirs.length)
  const tokens = [s.text, other].map((t) => t.trim().split(/\s+/))
  return Array.from({ length: count }, (_, i) => ({
    start: s.start + ((s.end - s.start) * i) / count, end: s.start + ((s.end - s.start) * (i + 1)) / count,
    text: tokens.map((t) => t.slice(Math.round((t.length * i) / count), Math.round((t.length * (i + 1)) / count)).join(' ')).filter(Boolean).join('\n')
  }))
}

const wrap = (text: string): string => {
  if (text.length <= 42) return text
  const middle = text.length / 2
  let best = -1
  for (let i = text.indexOf(' '); i >= 0; i = text.indexOf(' ', i + 1)) if (best < 0 || Math.abs(i - middle) < Math.abs(best - middle)) best = i
  return best < 0 ? text : `${text.slice(0, best)}\r\n${text.slice(best + 1)}`
}

/** At most 80 letters or 6 seconds in one subtitle */
function split(s: Segment): { start: number; end: number; text: string }[] {
  let words = s.words?.length ? s.words.map((w) => ({ ...w, text: w.text.trim() })).filter((w) => w.text) : null
  if (!words) {
    const tokens = s.text.trim().split(/\s+/)
    const each = (s.end - s.start) / tokens.length
    words = tokens.map((text, i) => ({ text, start: s.start + i * each, end: s.start + (i + 1) * each }))
  }
  const out: { start: number; end: number; text: string }[] = []
  for (const w of words) {
    const last = out[out.length - 1]
    if (last && last.text.length + w.text.length < 80 && w.end - last.start <= 6) {
      last.text += ` ${w.text}`
      last.end = w.end
    } else out.push({ start: w.start, end: w.end, text: w.text })
  }
  return out
}

// ---------- Word ----------
export function zip(files: Record<string, string | Buffer>): Buffer {
  const parts: Buffer[] = []
  const directory: Buffer[] = []
  let at = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content as string)
    const packed = deflateRawSync(data)
    const path = Buffer.from(name)
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0) // version needed
    common.writeUInt16LE(0x0800, 2) // names are UTF-8
    common.writeUInt16LE(8, 4) // deflate
    common.writeUInt16LE(0, 6)
    common.writeUInt16LE(0x21, 8) // 1 January 1980
    common.writeUInt32LE(crc32(data), 10)
    common.writeUInt32LE(packed.length, 14)
    common.writeUInt32LE(data.length, 18)
    common.writeUInt16LE(path.length, 22)
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), common, path, packed)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(at, 10)
    directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, path)
    at += 30 + path.length + packed.length
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 0, 'latin1')
  const count = Object.keys(files).length
  end.writeUInt16LE(count, 8)
  end.writeUInt16LE(count, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, central, end])
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

/** Several meetings go into one file, each on a new page */
export function toDocx(m: Meeting | Meeting[], words: Words = 'original'): Buffer {
  const body = (Array.isArray(m) ? documentOfAll(m, words) : document(m, words)).map((b) => {
    const style = { title: 'Title', h1: 'Heading1', h2: 'Heading2', h3: 'Heading3', bullet: 'ListParagraph', number: 'ListParagraph', todo: 'ListParagraph', p: '' }[b.kind]
    const depth = b.depth ?? 0
    const props = (style ? `<w:pStyle w:val="${style}"/>` : '') +
      (b.newPage ? '<w:pageBreakBefore/>' : '') +
      (b.kind === 'bullet' ? `<w:numPr><w:ilvl w:val="${depth}"/><w:numId w:val="1"/></w:numPr>` : '') +
      (b.kind === 'todo' || b.kind === 'number' ? `<w:ind w:left="${360 * (depth + 1)}" w:hanging="360"/>` : '')
    const runs = [...(b.kind === 'todo' ? [{ text: b.done ? '☑\t' : '☐\t' }] : b.kind === 'number' ? [{ text: `${b.mark}\t` }] : []), ...b.runs] as Run[]
    const xml = runs.map((r) => {
      const look = `${r.bold ? '<w:b/>' : ''}${r.italic ? '<w:i/>' : ''}`
      const text = r.text.split('\t').map((t) => (t ? `<w:t xml:space="preserve">${escape(t)}</w:t>` : '')).join('<w:tab/>')
      return `<w:r>${look ? `<w:rPr>${look}</w:rPr>` : ''}${text}</w:r>`
    }).join('')
    return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${xml}</w:p>`
  }).join('')
  const heading = (id: string, name: string, size: number, level: number): string =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:spacing w:before="${level < 0 ? 0 : 280}" w:after="100"/>${level < 0 ? '' : `<w:outlineLvl w:val="${level}"/>`}</w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`
  const styles = `${XML}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>` +
    '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    heading('Title', 'Title', 40, -1) + heading('Heading1', 'heading 1', 30, 0) + heading('Heading2', 'heading 2', 26, 1) + heading('Heading3', 'heading 3', 23, 2) +
    '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="60"/><w:ind w:left="360"/></w:pPr></w:style></w:styles>'
  const levels = [0, 1, 2, 3].map((i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('')
  const kinds = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  return zip({
    '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${type}.numbering+xml"/></Types>`,
    '_rels/.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${kinds}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${kinds}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${kinds}/numbering" Target="numbering.xml"/></Relationships>`,
    'word/document.xml': `${XML}<w:document ${W}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1304" w:right="1304" w:bottom="1304" w:left="1304" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    'word/styles.xml': styles,
    'word/numbering.xml': `${XML}<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`
  })
}

export function exportMeeting(m: Meeting, format: 'md' | 'txt' | 'srt' | 'docx' | 'json', words: Words = 'original'): string | Buffer {
  if (format === 'srt') {
    if (!m.transcript.segments.length) throw new Error('There is no transcript to make subtitles from yet.')
    return toSrt(m, words)
  }
  if (format === 'docx') return toDocx(m, words)
  if (format === 'json') return JSON.stringify(m, null, 2)
  return format === 'md' ? toMarkdown(document(m, words)) : toText(document(m, words))
}

/** A file name that every system accepts */
export const fileName = (title: string): string =>
  // eslint-disable-next-line no-control-regex
  title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 100) || 'Meeting'
