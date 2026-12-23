import type { EventName, Events, RequestName, Requests } from '@shared/api'

declare global {
  interface Window {
    sayreel: {
      invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
      on: (event: string, listener: (payload: unknown) => void) => () => void
    }
  }
}

export function invoke<K extends RequestName>(channel: K, ...args: Parameters<Requests[K]>): Promise<Awaited<ReturnType<Requests[K]>>> {
  return window.sayreel.invoke(channel, ...args) as Promise<Awaited<ReturnType<Requests[K]>>>
}

/** Returns a function that stops listening. */
export function on<K extends EventName>(event: K, listener: (payload: Events[K]) => void): () => void {
  return window.sayreel.on(event, listener as (payload: unknown) => void)
}
