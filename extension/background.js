// Passes messages between call pages, the popup and the app. Sleeps when no call page and no popup is open.
let app // the link to the program that the app installed
let running = false
let recording = null // { since, paused, seconds }
let wanted // a press that waits for the app to start
let next = 1
const pages = new Map() // port -> { page, tab, call }

const state = ({ tab }) => ({
  type: 'state', running, recording,
  call: [...pages.values()].findLast((p) => p.tab === tab && p.call)?.call ?? null
})
const tellAll = () => { for (const [port, page] of pages) port.postMessage(state(page)) }

function open() {
  if (app) return
  app = chrome.runtime.connectNative('app.sayreel.desktop')
  app.onMessage.addListener((m) => {
    if (m.type === 'app') {
      running = m.running
      recording = null
      if (running) {
        for (const { page, call } of pages.values()) if (call) app.postMessage({ type: 'call', page, call })
        if (wanted) app.postMessage(wanted)
        wanted = undefined
      }
    } else if (m.type === 'state') recording = m.recording && { ...m.recording, since: Date.now() - m.recording.seconds * 1000 }
    else if (m.type === 'error') {
      wanted = undefined
      for (const port of pages.keys()) port.postMessage(m)
      return
    }
    tellAll()
  })
  app.onDisconnect.addListener(() => {
    void chrome.runtime.lastError // read, or Chrome reports it
    app = wanted = undefined
    running = false
    recording = null
    // The app isn't installed, or the extension is off in its settings.
    for (const port of pages.keys()) port.postMessage({ type: 'missing' })
  })
}

const rest = () => {
  if ([...pages.values()].some((p) => p.call || p.popup) || !app) return
  app.disconnect()
  app = undefined
  running = false
  recording = null
}

chrome.runtime.onConnect.addListener((port) => {
  const me = { page: next++, tab: port.sender.tab?.id, call: null, popup: port.name === 'popup' }
  pages.set(port, me)
  port.onDisconnect.addListener(() => {
    pages.delete(port)
    if (me.call && running) app.postMessage({ type: 'call', page: me.page, call: null })
    rest()
  })
  port.onMessage.addListener((m) => {
    if (m.type === 'popup') me.tab = m.tab
    if (m.type === 'call') me.call = m.call
    const known = !!app
    if (m.type === 'popup' || (m.type === 'call' && m.call)) open()
    if (m.type === 'popup' && known) port.postMessage(state(me))
    if (m.type === 'popup' || !app) return
    if (running) app.postMessage({ ...m, page: me.page })
    else if (m.type !== 'call' && m.type !== 'speaking' && m.type !== 'stop') {
      wanted = m
      app.postMessage({ type: 'start' })
    }
    if (m.type === 'call') rest()
  })
})
