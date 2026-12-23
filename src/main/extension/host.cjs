// Runs as plain Node, started by the browser. Passes messages between the extension and the app.
// The browser's side: 4 bytes of length, then JSON. The app's side: one line of JSON each.
const { spawn } = require('node:child_process')
const { readFileSync, watch } = require('node:fs')
const { connect } = require('node:net')
const { join } = require('node:path')

let socket
let late

const toBrowser = (message) => {
  const body = Buffer.from(JSON.stringify(message))
  const head = Buffer.alloc(4)
  head.writeUInt32LE(body.length)
  process.stdout.write(Buffer.concat([head, body]))
}
/** Where the app listens, the secret that opens it, and how to start it. Only this person can read the file. */
const link = () => JSON.parse(readFileSync(join(__dirname, 'link.json'), 'utf8'))

function reach(first) {
  if (socket) return
  let to
  try { to = link() } catch { return first && toBrowser({ type: 'app', running: false }) }
  const mine = socket = connect(to.path)
  let open = false
  let rest = ''
  mine.setEncoding('utf8')
  mine.on('connect', () => mine.write(`${JSON.stringify({ secret: to.secret })}\n`))
  mine.on('data', (text) => {
    if (!open) {
      open = true
      clearTimeout(late)
      toBrowser({ type: 'app', running: true })
    }
    const lines = (rest + text).split('\n')
    rest = lines.pop()
    for (const line of lines) toBrowser(JSON.parse(line))
  })
  mine.on('error', () => {})
  mine.on('close', () => {
    socket = undefined
    if (open || first) toBrowser({ type: 'app', running: false })
  })
}

function startApp() {
  if (socket) return
  const failed = () => toBrowser({ type: 'error', text: 'Sayreel did not open. Open it yourself, then try again.' })
  try {
    const { program, args } = link()
    // Through "open", or macOS would ask for the microphone in the browser's name.
    const bundle = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(program)?.[1]
    const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env
    const child = bundle && !args.length ? spawn('/usr/bin/open', ['-a', bundle], { env, stdio: 'ignore' }) : spawn(program, args, { env, detached: true, stdio: 'ignore' })
    child.on('error', failed)
    child.unref()
    clearTimeout(late)
    late = setTimeout(failed, 30_000)
  } catch { failed() }
}

let input = Buffer.alloc(0)
process.stdin.on('data', (data) => {
  input = Buffer.concat([input, data])
  while (input.length >= 4) {
    const end = 4 + input.readUInt32LE()
    if (end > 65_536) process.exit(1)
    if (input.length < end) return
    const message = JSON.parse(input.toString('utf8', 4, end))
    input = input.subarray(end)
    if (message.type === 'start') startApp()
    else socket?.write(`${JSON.stringify(message)}\n`)
  }
})
process.stdin.on('end', () => (socket ? socket.end(() => process.exit(0)) : process.exit(0)))

// The app writes the file each time it starts.
try { watch(__dirname, (_, name) => { if (!name || name === 'link.json') reach() }) } catch { /* turned off meanwhile */ }
reach(true)
