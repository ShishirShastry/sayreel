// Uses the built app on a real desktop, for systems where run.mjs can't work: Windows, and Linux to try this script itself.
//   npx electron-vite build && SAYREEL_MODELS=<folder> node tests/journeys/desktop.mjs [import] [meeting] [dictation] [video] [screenshot]
// It moves the mouse and types into a window, so run it only where nobody is working. The microphone is Chromium's pretend one,
// which plays a file; the computer's own sound is not tried. Needs ffmpeg, and xvfb and xdotool on Linux.
// PROGRAM=<Sayreel.exe> tests a packed app, PICTURES=<folder> is where pictures go.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const self = fileURLToPath(import.meta.url)
const windows = process.platform === 'win32'
if (process.platform === 'linux' && !process.env.JOURNEY_SCREEN) {
  const done = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24', process.execPath, self, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, JOURNEY_SCREEN: '1' } })
  process.exit(done.status ?? 1)
}
const { _electron } = await import('playwright-core')
const { default: electron } = await import('electron')

const root = resolve(self, '../../..')
const pictures = resolve(process.env.PICTURES ?? join(tmpdir(), 'sayreel-desktop'))
const fixture = (name) => join(root, 'fixtures', name)
const { NODE_OPTIONS: _, ...env } = process.env
mkdirSync(pictures, { recursive: true })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const check = (ok, what) => { if (!ok) throw new Error(what) }
const until = async (fn, what, seconds = 30) => {
  const end = Date.now() + seconds * 1000
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > end) throw new Error(`Waited ${seconds} s for: ${what}`)
    await wait(150)
  }
}
const plain = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const has = (text, ...words) => { for (const w of words) check(plain(text).includes(plain(w)), `“${w}” is missing in: ${text}`) }

/** Clicks at these places of the screen, one after the other. */
function click(places) {
  if (!windows) {
    return (async () => { for (const [x, y] of places) { execFileSync('xdotool', ['mousemove', x, y, 'click', 1].map(String)); await wait(1500) } })()
  }
  const code = `Add-Type -Name M -Namespace W -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, System.UIntPtr e);'
${places.map(([x, y]) => `[W.M]::SetCursorPos(${x}, ${y}); Start-Sleep -Milliseconds 300; [W.M]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [W.M]::mouse_event(4,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 1200`).join('\n')}`
  return new Promise((done, fail) => spawn('powershell', ['-NoProfile', '-Command', code], { stdio: 'inherit' }).on('error', fail).on('exit', (n) => (n ? fail(new Error(`powershell: ${n}`)) : done())))
}

/** Another program, with a text field and something orange that moves. */
async function openOther() {
  const folder = mkdtempSync(join(tmpdir(), 'other-app-'))
  writeFileSync(join(folder, 'package.json'), '{"name":"other-app","main":"main.js"}')
  writeFileSync(join(folder, 'main.js'), `const { app, BrowserWindow } = require('electron')
app.setPath('userData', ${JSON.stringify(join(folder, 'data'))})
app.whenReady().then(() => new BrowserWindow({ x: 40, y: 40, width: 700, height: 520, title: 'Other app', alwaysOnTop: true }).loadFile('page.html'))`)
  writeFileSync(join(folder, 'page.html'), `<title>Other app</title><style>body{margin:0;background:#f7812f;font:20px sans-serif}textarea{position:absolute;left:20px;top:20px;width:600px;height:200px}
i{position:absolute;top:300px;width:60px;height:60px;background:#fff;animation:m 2s linear infinite alternate}@keyframes m{to{transform:translateX(600px)}}</style><textarea autofocus></textarea><i></i>`)
  const app = await _electron.launch({ executablePath: electron, env, args: [folder, '--no-sandbox'] })
  return { app, page: await app.firstWindow(), close: () => app.close().catch(() => {}) }
}

/** Starts the app on a folder of its own. `voice` is the file that the microphone hears. */
async function open({ voice, settings = {} } = {}) {
  const data = mkdtempSync(join(tmpdir(), 'desktop-'))
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ onboarded: true, theme: 'light', ...settings }))
  const app = await _electron.launch({
    executablePath: process.env.PROGRAM ?? electron, colorScheme: null, timeout: 60_000, env: { ...env, SAYREEL_DATA: data },
    args: [...(process.env.PROGRAM ? [] : [join(root, 'out/main/index.js')]), '--no-sandbox',
      ...(voice ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${fixture(voice)}%noloop`] : [])]
  })
  const problems = []
  const listen = (page) => {
    const name = () => page.url().split('?')[1]
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`${name()}: ${m.text()}`) })
    page.on('pageerror', (e) => problems.push(`${name()}: ${e.message}`))
  }
  app.windows().forEach(listen)
  app.on('window', listen)
  app.process().stderr.on('data', (d) => { if (process.env.VERBOSE) process.stderr.write(d) })
  const windowOf = (name) => until(() => app.windows().find((w) => w.url().includes(`window=${name}`)), `the window ${name}`)
  const page = await windowOf('main')
  page.setDefaultTimeout(20_000)
  const saves = join(data, 'saved')
  mkdirSync(saves)
  await app.evaluate(({ dialog }, folder) => {
    dialog.showSaveDialog = async (...a) => ({ canceled: false, filePath: `${folder}/${a.at(-1).defaultPath.split(/[\\/]/).pop()}` })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [globalThis.journeyFile] })
  }, saves)
  return {
    app, page, data, saves, problems, windowOf,
    give: (path) => app.evaluate((_, p) => { globalThis.journeyFile = p }, path),
    ask: (channel, ...args) => page.evaluate(([c, a]) => window.sayreel.invoke(c, ...a), [channel, args]),
    main: (what) => app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('window=main'))[w](), what),
    menu: (name) => page.getByRole('navigation').getByRole('button', { name, exact: true }).click(),
    button: (name, exact = false) => page.getByRole('button', { name, exact }).first(),
    shot: (name) => page.screenshot({ path: join(pictures, `${name}.png`) }),
    close: () => app.close().catch(() => {})
  }
}
/** How much of a picture or film has the orange of the other window, 0 to 1 */
const orange = (file) => {
  const p = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=64:36', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'])
  let n = 0
  for (let i = 0; i < p.length; i += 3) if (p[i] > 225 && p[i + 1] > 105 && p[i + 1] < 150 && p[i + 2] < 80) n++
  return n / (p.length / 3)
}

const journeys = {
  async import(step) {
    const k = await open()
    try {
      await k.give(fixture('meeting.wav'))
      await k.menu('Meetings')
      step('import')
      await k.button('Import a file').click()
      const began = Date.now()
      const item = await until(async () => (await k.ask('meetings:list')).find((m) => m.status !== 'processing'), 'the transcript', 150)
      const m = await k.ask('meetings:get', item.id)
      check(m.status === 'ready', `The meeting is not ready: ${m.error}`)
      console.log(`      ${Math.round(m.duration)} s of speech in ${Math.round((Date.now() - began) / 1000)} s`)
      const said = m.transcript.segments.map((s) => `${s.speaker}: ${s.text}`).join('\n')
      has(said, 'most customers', 'beta testers')
      // The voice sounds a little different each time the test file is made, and the price is then written in another way.
      check(/(twelve|12) dollars|\$ ?12/i.test(said), `The price is missing:\n${said}`)
      check(new Set(m.transcript.segments.map((s) => s.speaker)).size === 2, `Not two voices:\n${said}`)
      check(m.summary?.markdown, 'No summary')
      step('Word file')
      await k.button('Export').click()
      await k.page.getByRole('menuitem', { name: 'Word document' }).click()
      const file = await until(() => readdirSync(k.saves).find((f) => f.endsWith('.docx')), 'the Word file')
      check(readFileSync(join(k.saves, file)).subarray(0, 2).toString() === 'PK', 'Not a Word file')
      await k.shot('import')
      return k.problems
    } finally { await k.close() }
  },

  async meeting(step) {
    const k = await open({ voice: 'meeting-mic.wav' })
    try {
      await k.menu('Meetings')
      step('record')
      await k.button('Start recording').click()
      await k.page.getByText('Recording', { exact: true }).waitFor()
      step('live words')
      await k.page.getByLabel('Live transcript').first().getByText(/plan for the harbor/i).waitFor({ timeout: 40_000 })
      await k.shot('meeting-live')
      await wait(8000)
      step('stop')
      await k.button('Stop', true).click()
      const item = await until(async () => (await k.ask('meetings:list')).find((m) => m.status === 'ready' || m.status === 'error'), 'the final transcript', 90)
      const m = await k.ask('meetings:get', item.id)
      check(m.status === 'ready', `${m.error}`)
      // Without a sound card the pretend microphone is also heard as the computer's sound, so whose words they are says nothing here.
      const said = m.transcript.segments.map((s) => `${s.speaker}: ${s.text}`).join('\n')
      console.log(`      ${said.slice(0, 160)}`)
      has(said, 'good morning', 'plan')
      await k.shot('meeting')
      return k.problems
    } finally { await k.close() }
  },

  async dictation(step) {
    const k = await open({ voice: 'dictation.wav' })
    const other = await openOther()
    try {
      await other.page.locator('textarea').waitFor()
      await wait(2500)
      await k.main('hide')
      step('the other app is in front')
      await click([[300, 180]])
      await until(() => other.page.evaluate(() => document.hasFocus() && document.activeElement.tagName === 'TEXTAREA'), 'the text field to be chosen', 10)
      step('speak')
      const overlay = await k.windowOf('dictation-overlay')
      const shown = []
      await k.ask('dictation:start')
      await until(async () => {
        const text = await overlay.locator('body').innerText()
        if (text !== shown.at(-1)) shown.push(text)
        return /quick reply/i.test(text)
      }, 'the words', 25).catch((error) => { throw new Error(`${error.message}. Shown: ${JSON.stringify(shown)}`) })
      await overlay.screenshot({ path: join(pictures, 'dictation-overlay.png') })
      await wait(7000)
      step('the text lands in the other app')
      await k.ask('dictation:stop')
      const text = await until(() => other.page.locator('textarea').inputValue(), 'the text', 30)
      console.log('     ', text)
      has(text, 'Wednesday', 'new designs', 'budget')
      check(!/\bum\b/i.test(text), 'The filler words are still there')
      const { x, y } = await other.page.evaluate(() => ({ x: screenX, y: screenY }))
      check(x < 200 && y < 200, 'The other window has moved')
      return k.problems
    } finally { await other.close(); await k.close() }
  },

  async video(step) {
    const other = await openOther()
    const k = await open({ settings: { recorder: { countdown: 0, fps: 30 } } })
    try {
      const screen = (await k.ask('recorder:sources')).find((x) => x.kind === 'screen')
      check(screen, 'No screen to record')
      await k.main('hide')
      step('record with clicks')
      await k.ask('recorder:start', { sourceId: screen.id, sourceKind: 'screen', sourceName: screen.name, displayId: screen.displayId, micId: null, systemAudio: false, fps: 30, countdown: 0 })
      await until(async () => (await k.ask('recorder:state')).phase === 'recording', 'the recording')
      await click([[300, 200], [500, 420], [200, 480]])
      await wait(1500)
      const id = await k.ask('recorder:stop')
      check(id, 'Nothing was recorded')
      step('the editor opens')
      await k.main('show')
      await k.button('Export', true).waitFor({ timeout: 30_000 })
      const saved = await k.ask('projects:get', id)
      check(saved.project.duration > 4, `Only ${saved.project.duration} s`)
      const presses = saved.cursor.clicks.filter((c) => c.type === 'down').length
      check(presses === 3, `${presses} clicks instead of 3`)
      check(saved.project.zooms.length > 0, 'No automatic zoom')
      await wait(1500)
      await k.shot('editor')
      step('export')
      await k.button('Export', true).click()
      await k.page.locator('.export').getByRole('button', { name: 'Export', exact: true }).click()
      const began = Date.now()
      await k.page.getByText('The video is saved.').waitFor({ timeout: 240_000 })
      const file = join(k.saves, readdirSync(k.saves).find((f) => f.endsWith('.mp4')))
      const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' }))
      const video = info.streams.find((s) => s.codec_type === 'video')
      console.log(`      ${video.codec_name} ${video.width}×${video.height}, ${Number(info.format.duration).toFixed(1)} s, made in ${Math.round((Date.now() - began) / 1000)} s`)
      check(video.height === 1080, 'Not 1080p')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '1', '-i', file, '-frames:v', '1', join(pictures, 'video-frame.png')])
      check(orange(file) > 0.08, `The orange window is not in the film: ${orange(file)}`)
      return k.problems
    } finally { await other.close(); await k.close() }
  },

  async screenshot(step) {
    const other = await openOther()
    const folder = mkdtempSync(join(tmpdir(), 'shots-'))
    const k = await open({ settings: { screenshots: { folder } } })
    try {
      await k.main('hide')
      await wait(1000)
      step('the whole screen')
      await k.ask('screenshots:take', 'screen', true)
      const { items } = await until(async () => { const l = await k.ask('screenshots:list', 5); return l.total && l }, 'the screenshot')
      const { shot } = await k.ask('screenshots:get', items[0].id)
      check(existsSync(shot.file), 'The file is missing')
      console.log(`      ${shot.width}×${shot.height}`)
      check(orange(shot.file) > 0.08, `The orange window is not in the picture: ${orange(shot.file)}`)
      return k.problems
    } finally { await other.close(); await k.close() }
  }
}

const wanted = process.argv.slice(2)
let failed = 0
for (const name of wanted.length ? wanted : Object.keys(journeys)) {
  const began = Date.now()
  let at = 'start'
  const problems = []
  try {
    problems.push(...await journeys[name]((what) => { at = what }))
  } catch (error) {
    problems.push(`at “${at}”: ${error.message}`)
  }
  if (problems.length) failed++
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name}, ${Math.round((Date.now() - began) / 1000)} s${problems.map((p) => `\n       ${p}`).join('')}`)
}
process.exit(failed ? 1 : 0)
