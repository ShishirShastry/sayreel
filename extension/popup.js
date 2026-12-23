const $ = (id) => document.getElementById(id)
const port = chrome.runtime.connect({ name: 'popup' })
let state
let clock
let leaving = false

function draw() {
  const { recording, call } = state
  clearInterval(clock)
  $('record').className = recording ? 'on' : ''
  $('label').textContent = recording ? 'Stop recording' : call?.joined ? 'Record this meeting' : 'Record a meeting'
  $('hint').textContent = 'Tell the others that you are recording.'
  if (!recording) return
  const s = Math.max(0, Math.floor(recording.paused ? recording.seconds : (Date.now() - recording.since) / 1000))
  const two = (n) => String(n).padStart(2, '0')
  $('hint').textContent = `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}${recording.paused ? ', paused' : ''}`
  clock = setInterval(draw, 1000)
}

port.onMessage.addListener((m) => {
  $('error').hidden = m.type !== 'error'
  if (m.type === 'error') $('error').textContent = m.text
  else {
    document.querySelector('main').hidden = m.type === 'missing'
    $('missing').hidden = m.type !== 'missing'
  }
  if (m.type === 'state') state = m
  if (leaving && state?.running) return close()
  if (state && m.type !== 'missing') draw()
})

$('record').addEventListener('click', () => {
  port.postMessage({ type: state.recording ? 'stop' : 'record' })
  $('hint').textContent = state.recording ? 'Saving' : state.running ? 'Starting' : 'Opening Sayreel'
})
for (const type of ['screen', 'screenshot', 'open']) $(type).addEventListener('click', () => {
  port.postMessage({ type })
  // The app has to start first, and only an open popup or call page keeps the link to it.
  if (state.running) setTimeout(close, 50)
  else {
    leaving = true
    $('hint').textContent = 'Opening Sayreel'
  }
})
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => port.postMessage({ type: 'popup', tab: tab?.id }))
