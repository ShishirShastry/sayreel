import { contextBridge, ipcRenderer } from 'electron'

const name = /^[a-z]+:[A-Za-z]+$/

contextBridge.exposeInMainWorld('sayreel', {
  invoke: (channel: string, ...args: unknown[]) => {
    if (!name.test(channel)) throw new Error(`Bad channel: ${channel}`)
    return ipcRenderer.invoke(channel, ...args)
  },
  on: (event: string, listener: (payload: unknown) => void) => {
    if (!name.test(event)) throw new Error(`Bad event: ${event}`)
    const handler = (_: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on(event, handler)
    return () => ipcRenderer.removeListener(event, handler)
  }
})
