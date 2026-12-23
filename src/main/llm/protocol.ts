export interface Task {
  /** The task itself. What people said never goes in here. */
  system: string
  /** Quoted data, then the question or a reminder of the task */
  user: string
  /** JSON schema; the answer is then JSON of that shape */
  schema?: object
  /** A grammar (GBNF) for answers that are not JSON */
  grammar?: string
  maxTokens: number
  /** Goes to the translation model when one is installed */
  use?: 'translate'
}

export type ToWorker =
  | { type: 'generate'; job: number; model: string; task: Task }
  /** Loads the model ahead of time */
  | { type: 'load'; job: number; model: string }
  | { type: 'cancel'; job: number }

export type FromWorker =
  | { type: 'done'; job: number; text: string; cut: boolean }
  | { type: 'error'; job: number; message: string; code?: 'too-long' }
