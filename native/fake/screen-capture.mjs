// Speaks the protocol of native/PROTOCOL.md with a test picture from ffmpeg, to try the recorder without a Mac or Windows.
// FAKE_HELPER: 'permission' fails before it is ready, 'crash' dies 1.5 s into the recording, 'closed' ends by itself
// after 1.5 s, 'silent' never becomes ready.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const say = (type, more = {}) => process.stdout.write(`${JSON.stringify({ type, ...more })}\n`)
const mode = process.env.FAKE_HELPER ?? ''
const fail = (code, message) => { say('error', { code, message }); process.exitCode = 1; process.stdin.destroy() }

if (args.includes('--list')) {
  say('list', { displays: [{ id: 1, width: 1280, height: 720 }], windows: [{ id: 7, title: 'Test', app: 'Test', pid: 1, bounds: { x: 0, y: 0, width: 640, height: 360 } }] })
} else if (mode === 'permission') fail('permission', 'Screen recording is not allowed.')
else if (mode === 'silent') setInterval(() => {}, 1000)
else record()

function record() {
  const fps = Number(value('--fps')) || 30
  const output = value('--output')
  const [width, height] = [1280, 720]
  if (!output || !(value('--display') ?? value('--window'))) return fail('arguments', 'Usage: see PROTOCOL.md')
  const size = width * height * 3 / 2
  // Frames go to ffmpeg at a fixed rate counted in recorded time, so that pauses are really left out.
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', String(fps), '-bf', '0', '-flush_packets', '1', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', output],
  { stdio: ['pipe', 'ignore', 'inherit'] })
  ff.on('error', () => { fail('encoder', 'ffmpeg is missing'); process.exit() })
  let base = 0
  let from = null
  let frames = 0
  let ending = false
  const elapsed = (at) => (from === null ? base : base + Math.max(0, at - from) / 1000)
  const write = (until) => {
    while (frames < Math.round(until * fps)) {
      // Grey gets brighter by one step each frame, so a test can tell which one it sees
      const frame = Buffer.alloc(size, 128)
      frame.fill(16 + (frames % 200), 0, width * height)
      ff.stdin.write(frame)
      frames++
    }
  }
  const end = (at, reason) => {
    if (ending) return
    ending = true
    clearInterval(timer)
    base = elapsed(at)
    from = null
    write(base)
    ff.once('close', () => { say('stopped', { duration: frames / fps, reason }); process.exit(0) })
    ff.stdin.end()
  }
  const timer = setInterval(() => {
    if (from === null) return
    const t = elapsed(Date.now())
    write(t)
    if (t > 1.5 && mode === 'crash') { ff.kill('SIGKILL'); process.kill(process.pid, 'SIGKILL') }
    if (t > 1.5 && mode === 'closed') end(Date.now(), 'closed')
  }, 1000 / fps)
  let began = false
  const command = (line) => {
    const [name, moment] = line.trim().split(' ')
    const at = Number(moment) || Date.now()
    if (name === 'resume' && from === null && !ending) {
      from = at
      if (!began) say('started', { startedAt: at, width, height })
      began = true
    } else if (name === 'pause' && from !== null) {
      base = elapsed(at)
      from = null
    } else if (name === 'stop') end(at, 'command')
  }
  createInterface({ input: process.stdin }).on('line', command).on('close', () => end(Date.now(), 'input-closed'))
  say('ready', { width, height, codec: 'avc' })
  if (!args.includes('--wait')) command('resume')
}
