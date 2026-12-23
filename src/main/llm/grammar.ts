/** The few parts of JSON schema that are used here */
interface Schema { type?: string; properties?: Record<string, Schema>; items?: Schema; minItems?: number; maxItems?: number; minLength?: number; maxLength?: number }

/**
 * A grammar that makes a model write JSON of this shape, on one line.
 * node-llama-cpp can make one too, but its grammar allows a line break and spaces that only lead to the end of a list:
 * models that like to write a space before a quote end up there, and every list stays empty or stops after one item.
 */
export function grammarFor(schema: object): string {
  const rules = [String.raw`char ::= [^"\\\x7F\x00-\x1F] | "\\" (["\\/bfnrt] | "u" [0-9a-fA-F]{4})`]
  const rule = (body: string): string => {
    rules.push(`r${rules.length} ::= ${body}`)
    return `r${rules.length - 1}`
  }
  const write = (s: Schema): string => {
    switch (s.type) {
      case 'object': return rule(`"{" ${Object.entries(s.properties ?? {}).map(([key, value]) => `"\\"${key}\\":" [ ]? ${write(value)}`).join(' "," [ ]? ')} "}"`)
      case 'array': {
        const item = write(s.items!)
        const some = `${item} ("," [ ]? ${item}){${Math.max(0, (s.minItems ?? 0) - 1)},${(s.maxItems ?? 100) - 1}}`
        return rule(`"[" ${s.minItems ? some : `(${some})?`} "]"`)
      }
      case 'string': return rule(`"\\"" char{${s.minLength ?? 0},${s.maxLength ?? 2000}} "\\""`)
      case 'integer': return '("0" | [1-9] [0-9]{0,5})'
      case 'boolean': return '("true" | "false")'
      default: throw new Error(`No grammar for ${s.type}`)
    }
  }
  const root = write(schema as Schema)
  return [`root ::= ${root}`, ...rules].join('\n')
}
