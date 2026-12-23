import type { DictationEntry } from '@shared/types'

export const countWords = (text: string): number => text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu)?.length ?? 0

/** Minutes saved against typing 40 words a minute, a common average. */
export function usage(entries: DictationEntry[]): { words: number; minutesSaved: number; count: number } {
  const words = entries.reduce((n, e) => n + countWords(e.text), 0)
  const spoken = entries.reduce((n, e) => n + e.duration, 0) / 60
  return { words, minutesSaved: Math.max(0, Math.round(words / 40 - spoken)), count: entries.length }
}
