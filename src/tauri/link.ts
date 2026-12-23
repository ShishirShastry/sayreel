import { writeSync } from 'node:fs'
import { join } from 'node:path'
import { Worker, receiveMessageOnPort, MessageChannel } from 'node:worker_threads'

type Head = Record<string, unknown> & { t: string; id?: number; v?: unknown; e?: string }
interface Arrived { head: Head; body: Buffer }
export interface Answer<T = unknown> { v: T; body: Buffer }

const waiting = new Int32Array(new SharedArrayBuffer(4))
const { port1, port2 } = new MessageChannel()
const reader = new Worker(join(import.meta.dirname, 'reader.js'), { workerData: { waiting, port: port2 }, transferList: [port2], stdin: false })
const open = new Map<number, { done(a: Answer): void; fail(e: Error): void }>()
let last = 0
let onOther: (m: Arrived) => void = () => {}
let onEnd: () => void = () => {}
/** Came in while the main thread waited for something else; kept in order */
let early: (Arrived | null)[] = []

const read = (m: unknown): Arrived | null => {
  if (!m) return null
  const { head, all, at } = m as { head: Head; all: Uint8Array; at: number }
  return { head, body: Buffer.from(all.buffer, all.byteOffset + at, all.byteLength - at) }
}
const deliver = (m: Arrived | null): void => {
  if (!m) return onEnd()
  if (m.head.t !== 'result') return onOther(m)
  const asked = open.get(m.head.id!)
  open.delete(m.head.id!)
  if (m.head.e !== undefined) asked?.fail(new Error(m.head.e))
  else asked?.done({ v: m.head.v, body: m.body })
}
port1.on('message', (m) => {
  const before = early
  early = []
  before.forEach(deliver)
  deliver(read(m))
})
reader.on('error', (error) => { console.error('The link to the window system broke:', error); onEnd() })

/** Everything but answers. Nothing is lost before this is set, because messages wait for the first turn of the event loop. */
export function listen(other: (m: Arrived) => void, end: () => void): void {
  onOther = other
  onEnd = end
}

export function send(head: Head, body: Uint8Array = new Uint8Array(0)): void {
  const text = Buffer.from(JSON.stringify(head))
  const start = Buffer.allocUnsafe(8 + text.length)
  start.writeUInt32LE(4 + text.length + body.byteLength, 0)
  start.writeUInt32LE(text.length, 4)
  text.copy(start, 8)
  for (const part of [start, body]) {
    for (let at = 0; at < part.byteLength;) {
      try {
        at += writeSync(1, part, at)
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException
        if (code === 'EPIPE') return // the window system is gone; the reader notices
        if (code !== 'EAGAIN') throw error
      }
    }
  }
}

export function ask<T>(op: string, a: unknown = {}, body?: Uint8Array): Promise<Answer<T>> {
  const id = ++last
  return new Promise((done, fail) => {
    open.set(id, { done: done as (a: Answer) => void, fail })
    send({ t: 'call', id, op, a }, body)
  })
}

/** Asks and forgets. A refusal is only written down. */
export function tell(op: string, a: unknown = {}, body?: Uint8Array): void {
  ask(op, a, body).catch((error) => console.error(`${op}:`, error.message))
}

/** Waits for the answer. Only for what takes well under a millisecond, and for pictures. */
export function askNow<T>(op: string, a: unknown = {}, body?: Uint8Array): Answer<T> {
  const id = ++last
  Atomics.store(waiting, 0, id)
  send({ t: 'call', id, op, a }, body)
  if (Atomics.wait(waiting, 0, id, 10_000) === 'timed-out') throw new Error(`No answer: ${op}`)
  for (let next = receiveMessageOnPort(port1); next; next = receiveMessageOnPort(port1)) {
    const m = read(next.message)
    if (m?.head.t === 'result' && m.head.id === id) {
      if (early.length) setImmediate(() => { const before = early; early = []; before.forEach(deliver) })
      if (m.head.e !== undefined) throw new Error(m.head.e)
      return { v: m.head.v as T, body: m.body }
    }
    early.push(m)
  }
  throw new Error(`The answer is missing: ${op}`)
}
