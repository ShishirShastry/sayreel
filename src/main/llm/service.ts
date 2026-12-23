import type { TextService } from '../context'
import { basicAnswer, basicSummary } from './basic'
import { askWithModel, polishWithModel, summarizeWithModel, type Generate } from './model'
import { polishWithRules } from './rules'
import { templates } from './templates'

/** Everything works without a model; with one it works better. When the model fails, the plain way steps in. */
export function createText(model: { ready(): boolean; generate: Generate }, polishMs = 3000): TextService {
  // The model does one thing at a time. While it writes a summary, dictation does not wait for it.
  let writing = 0
  const slow = (minutes: number): Generate => async (task) => {
    writing++
    try {
      return await model.generate(task, AbortSignal.timeout(minutes * 60_000))
    } finally {
      writing--
    }
  }
  return {
    ready: () => model.ready(),
    async polish(raw, options) {
      const ruled = polishWithRules(raw, options)
      return options.useModel && !writing && model.ready() ? polishWithModel(model.generate, raw, ruled, options, polishMs) : ruled
    },
    async summarize(meeting, template) {
      if (model.ready() && meeting.transcript.segments.length) {
        try {
          return await summarizeWithModel(slow(15), meeting, template)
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
    templates: () => templates.map((t) => ({ ...t }))
  }
}
