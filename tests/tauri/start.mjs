// The app's logic with an open door for the tests (tests/tauri/driver.mjs). Started in place of out/core/start.js.
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import * as electron from '../../out/core/electron.js'

const { BrowserWindow, ipcMain } = electron
const lines = new Set()
const tell = (m) => { for (const l of lines) l.write(`${JSON.stringify(m)}\n`) }
const waiting = new Map()
ipcMain.handle('driver:answer', (_, id, ok, value) => { waiting.get(id)?.(ok, value); waiting.delete(id) })
ipcMain.handle('driver:problem', (event, text) => tell({ problem: text, url: event.senderFrame.url }))

let last = 0
/** Runs code in a page and waits for what it promises. */
const inPage = (window, code) => new Promise((done, fail) => {
  const id = ++last
  const gone = () => fail(new Error('Target page has been closed'))
  waiting.set(id, (ok, v) => { window.off('closed', gone); ok ? done(v) : fail(new Error(v)) })
  window.once('closed', gone)
  window.webContents.executeJavaScript(`void (async () => (${code}))().then(
    (v) => window.sayreel.invoke('driver:answer', ${id}, true, v), (e) => window.sayreel.invoke('driver:answer', ${id}, false, String(e && e.message || e)))`).catch(fail)
})
const does = {
  windows: () => BrowserWindow.getAllWindows().filter((w) => w.driven).map((w) => ({ id: w.id, url: w.url, bounds: w.getBounds() })),
  page: ({ window, code }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.id === window)
    if (!w) throw new Error('Target page has been closed')
    return inPage(w, code)
  },
  app: ({ code, arg }) => new Function('electron', 'arg', `return (${code})(electron, arg)`)(electron, arg)
}
const server = createServer((line) => {
  lines.add(line)
  line.on('close', () => lines.delete(line)).on('error', () => {})
  createInterface({ input: line }).on('error', () => {}).on('line', async (text) => {
    const { id, do: what, ...rest } = JSON.parse(text)
    try {
      line.write(`${JSON.stringify({ id, v: await does[what](rest) })}\n`)
    } catch (error) {
      line.write(`${JSON.stringify({ id, e: error.message })}\n`)
    }
  })
})
server.listen(0, '127.0.0.1', () => writeFileSync(process.env.DRIVER_PORT, String(server.address().port)))
server.unref()

// On a Mac the tests share the screen with a person: windows stay beside it and leave the keyboard alone. LOUD=1 shows them.
if (process.platform === 'darwin' && !process.env.LOUD) {
  const shown = BrowserWindow.prototype.showInactive
  BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive = function () {
    const { width } = this.getBounds()
    shown.call(this)
    this.setPosition(-width - 200, 100)
  }
  BrowserWindow.prototype.focus = function () {}
}

const hear = BrowserWindow.prototype.hear
BrowserWindow.prototype.hear = function (event, state) {
  if (event === 'loaded' && !this.url.startsWith('data:')) {
    this.webContents.executeJavaScript(`(() => {
      const tell = (t) => window.sayreel.invoke('driver:problem', t)
      const error = console.error
      console.error = (...a) => { error(...a); tell(a.map((x) => x instanceof Error ? x.stack : String(x)).join(' ')) }
      addEventListener('error', (e) => tell(e.message))
      addEventListener('unhandledrejection', (e) => tell(String(e.reason && e.reason.message || e.reason)))
    })()`).then(() => { this.driven = true }, () => {})
  }
  return hear.call(this, event, state)
}
await import('../../out/core/start.js')
