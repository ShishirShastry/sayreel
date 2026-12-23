import type { TextService } from '../context'
import { basicAnswer, basicSummary } from './basic'
import { askWithModel, polishWithModel, summarizeWithModel, type Generate } from './model'
import { polishWithRules } from './rules'
import { templates } from './templates'
import { translateSegments } from './translate'

/** Everything works without a model; with one it works better. When the model fails, the plain way steps in. */
export function createText(model: { ready(): boolean; generate: Generate; /** A model made for translating is installed */ specialist?(): boolean }, polishMs = 3000): TextService {
  // The model does one thing at a time. While it writes a summary, dictation does not wait for it.
  let writing = 0
  const slow = (minutes: number): Generate => async (task, signal) => {
    writing++
    try {
      return await model.generate(task, AbortSignal.any([AbortSignal.timeout(minutes * 60_000), ...(signal ? [signal] : [])]))
    } finally {
      writing--
    }
  }
  const translator = (): boolean => {
    if (model.specialist?.()) return true
    if (model.ready()) return false
    throw new Error('Translating needs a text model. Download one in Settings.')
  }
  return {
    ready: () => model.ready(),
    async polish(raw, options) {
      const ruled = polishWithRules(raw, options)
      return options.useModel && !writing && model.ready() ? polishWithModel(model.generate, raw, ruled, options, polishMs) : ruled
    },
    async summarize(meeting, template, options = {}) {
      if (model.ready() && meeting.transcript.segments.length) {
        try {
          return await summarizeWithModel(slow(15), meeting, template, options.language)
        } catch (error) {
          console.error('The summary fell back to picked sentences:', error)
        }
      }
      return basicSummary(meeting, template)
    },
    async ask(question, meetings) {
      if (model.ready() && meetings.length) {
        try {
          const answer = await askWithModel(slow(5), question, meetings)
          if (answer) return answer
        } catch (error) {
          console.error('The answer fell back to matching passages:', error)
        }
      }
      return basicAnswer(question, meetings)
    },
    translate: async (segments, options) => translateSegments(slow(5), segments, options, translator()),
    async translateText(text, to, options = {}) {
      const lines = text.split('\n')
      const done = await translateSegments(slow(2), lines.map((line, i) => ({ id: String(i), text: line })), { ...options, to }, translator())
      return lines.map((line, i) => (line.trim() ? done[i]!.text : line)).join('\n')
    },
    templates: () => templates.map((t) => ({ ...t }))
  }
}
