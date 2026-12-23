import type { SummaryTemplate } from '@shared/types'

const make = (id: string, name: string, prompt: string): SummaryTemplate => ({ id, name, prompt, builtIn: true })

export const templates: SummaryTemplate[] = [
  make('general', 'General', 'Cover what the meeting was about, the main points, what was decided and what is still open.'),
  make('one-to-one', 'One to one', 'Cover how things are going, progress since last time, what is in the way, feedback in both directions, and what was agreed.'),
  make('sales-call', 'Sales call', 'Cover who the customer is and what they need, their questions and doubts, budget and timing, other options they mentioned, and the next step.'),
  make('interview', 'Interview', 'Cover the background of the person interviewed, their main answers with examples, their own questions, and points to follow up. Report only what was said; do not judge the person.'),
  make('stand-up', 'Stand-up', 'For each person, cover what they finished, what they do next and what blocks them. Keep it very short.'),
  make('class', 'Class', 'Cover the topics in order, with the key ideas, definitions and examples of each, then homework and dates.')
]
