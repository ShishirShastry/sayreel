/** Runs before a worker: gives it Electron's process.parentPort. */
const port = {
  postMessage: (m: unknown): void => void process.send?.(m),
  on: (_: 'message', fn: (event: { data: unknown }) => void): void => void process.on('message', (data) => fn({ data })),
  once: (_: 'message', fn: (event: { data: unknown }) => void): void => void process.once('message', (data) => fn({ data }))
}
Object.defineProperty(process, 'parentPort', { value: port })
process.on('disconnect', () => process.exit(0))

export {}
