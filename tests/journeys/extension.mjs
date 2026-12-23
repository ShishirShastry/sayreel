// The browser extension with the real app and a real Chromium, on made-up call pages:
//   npx electron-vite build && [SAYREEL_MODELS=<folder>] node tests/journeys/extension.mjs
// The pages imitate what the extension looks for. They answer at the real addresses, but nothing here touches the real sites.
// Linux only, with xvfb, openbox and pulseaudio. CHROMIUM=<program> picks the browser, PICTURES=<folder> is where pictures go.
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const self = fileURLToPath(import.meta.url)
if (!process.env.JOURNEY_SCREEN) {
  const done = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24', process.execPath, self, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, JOURNEY_SCREEN: '1' } })
  process.exit(done.status ?? 1)
}
const { chromium } = await import('playwright-core')
// SHELL_KIND=tauri tests the Tauri app (tests/tauri/driver.mjs).
const { _electron, default: electron } = process.env.SHELL_KIND === 'tauri' ? await import('../tauri/driver.mjs') : { ...await import('playwright-core'), ...await import('electron') }
const root = resolve(self, '../../..')
const pictures = resolve(process.env.PICTURES ?? join(tmpdir(), 'sayreel-extension'))
mkdirSync(pictures, { recursive: true })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const check = (ok, what) => { if (!ok) throw new Error(what) }
const until = async (fn, what, seconds = 15, every = 10) => {
  const end = Date.now() + seconds * 1000
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > end) throw new Error(`Waited ${seconds} s for: ${what}`)
    await wait(every)
  }
}
let failed = false
const step = async (what, fn) => {
  try {
    const extra = await fn()
    console.log(`ok    ${what}${extra ? `: ${extra}` : ''}`)
  } catch (error) {
    failed = true
    console.log(`FAIL  ${what}\n      ${error.message}`)
  }
}

// ---------- A home, a sound server and the app, all of their own ----------
const home = mkdtempSync(join(tmpdir(), 'extension-'))
const data = join(home, 'data')
const profile = join(home, '.config/chromium')
mkdirSync(profile, { recursive: true })
mkdirSync(data)
const { NODE_OPTIONS: _, ...clean } = process.env
const env = { ...clean, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), SAYREEL_DATA: data, XDG_RUNTIME_DIR: home, PULSE_SERVER: `unix:${home}/server`, PULSE_COOKIE: `${home}/cookie` }
// What the browser starts has to find the built app too.
if (process.env.SHELL_KIND === 'tauri') Object.assign(env, { SAYREEL_NODE: process.execPath, SAYREEL_LOGIC: join(root, 'out/core/start.js') })
const pulse = spawn('pulseaudio', ['-n', '--daemonize=no', '--exit-idle-time=-1', '--use-pid-file=no', '--disable-shm=yes',
  '-L', `module-native-protocol-unix socket=${home}/server auth-anonymous=1`,
  '-L', 'module-null-sink sink_name=speakers', '-L', 'module-null-sink sink_name=voice',
  '-L', 'module-remap-source source_name=microphone master=voice.monitor source_properties=device.description=Microphone'], { env, stdio: 'ignore' })
await until(() => spawnSync('pactl', ['info'], { env }).status === 0, 'the sound server')
for (const c of [['set-default-sink', 'speakers'], ['set-default-source', 'microphone']]) execFileSync('pactl', c, { env })
const manager = spawn('openbox', { stdio: 'ignore' })
manager.on('error', () => {})
writeFileSync(join(data, 'settings.json'), JSON.stringify({ onboarded: true, theme: 'light' }))

async function openApp() {
  const app = await _electron.launch({ executablePath: electron, colorScheme: null, timeout: 40_000, env, args: [join(root, 'out/main/index.js'), '--no-sandbox'] })
  app.process().stderr.on('data', (d) => { if (process.env.VERBOSE) process.stderr.write(d) })
  const page = await until(() => app.windows().find((w) => w.url().includes('window=main')), 'the main window', 30)
  await page.locator('.shell').waitFor()
  return { app, page, ask: (c, ...a) => page.evaluate(([c, a]) => window.sayreel.invoke(c, ...a), [c, a]) }
}
let k = await openApp()

// ---------- The made-up call pages ----------
const paint = 'body{margin:0;height:100vh;background:#26282b;color:#eee;font:15px sans-serif}'
const pages = {
  meet: `<!doctype html><title>Meet - Harbor weekly</title><style>${paint} .t{display:inline-block;width:46%;height:60vh;margin:60px 1%;background:#3a3d42}</style>
    <div id=room><button id=join>Join now</button></div><script>
    join.onclick = () => { room.innerHTML = ['Ada Example', 'Ben Sample'].map((n, i) => '<div class=t data-participant-id=p' + i + '><div class=bars><i class=a></i></div><span class=notranslate>' + n + '</span></div>').join('') +
      '<button id=end jsname=CQylAd aria-label="Leave call"><i class=google-symbols>call_end</i></button>'; window.joinedAt = performance.timeOrigin + performance.now(); end.onclick = () => { room.textContent = 'You left the meeting' } }
    window.talk = (i, ms) => { const b = document.querySelectorAll('.bars i')[i]; let n = 0; const t = setInterval(() => { b.className = 'a' + n++ % 5 }, 80); setTimeout(() => clearInterval(t), ms) }</script>`,
  zoom: `<!doctype html><title>Zoom</title><style>${paint}iframe{border:0;width:100%;height:100vh}</style><iframe src="/wc/123456789/start"></iframe>`,
  zoomInside: `<!doctype html><title>Planning - Zoom</title><style>${paint}</style><button id=join>Join</button><div id=room></div><script>
    join.onclick = () => { join.remove(); room.innerHTML = '<div class="speaker-active-container__video-frame"><div class="video-avatar__avatar-footer"><span>Cleo Test</span></div></div><div class="footer__leave-btn-container"><button aria-label="Verlassen">x</button></div>' }</script>`,
  teams: `<!doctype html><title>(2) Calendar | Budget round | Microsoft Teams</title><style>${paint}</style><button id="prejoin-join-button">Join now</button><div id=room></div><script>
    document.getElementById('prejoin-join-button').onclick = (e) => { e.target.remove(); room.innerHTML = '<div data-stream-type="Video" aria-label="Dan Trial, video is on"><div data-tid="voice-level-stream-outline" id=v></div></div><button id="hangup-button">Leave</button>' }</script>`
}
const browser = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium', headless: false, viewport: { width: 1100, height: 640 }, env, colorScheme: 'light',
  ignoreDefaultArgs: ['--disable-extensions'], args: [`--disable-extensions-except=${join(root, 'extension')}`, `--load-extension=${join(root, 'extension')}`, '--no-sandbox']
})
const html = (body) => ({ contentType: 'text/html', body })
await browser.route(/^https:\/\/(meet\.google\.com|app\.zoom\.us|teams\.microsoft\.com|example\.com)\//, (route) => {
  const url = new URL(route.request().url())
  return route.fulfill(html(url.hostname === 'meet.google.com' ? pages.meet : url.hostname === 'teams.microsoft.com' ? pages.teams
    : url.hostname === 'app.zoom.us' ? (url.pathname.endsWith('/start') ? pages.zoomInside : pages.zoom) : '<title>Nothing</title>'))
})
const id = /EXTENSION_ID = '(\w+)'/.exec(readFileSync(join(root, 'src/main/extension/install.ts'), 'utf8'))[1]
const popup = async (scheme = 'light') => {
  const p = await browser.newPage()
  await p.emulateMedia({ colorScheme: scheme })
  await p.setViewportSize({ width: 296, height: 250 })
  await p.goto(`chrome-extension://${id}/popup.html`)
  return p
}
const errors = []
const visit = async (url) => {
  const p = await browser.newPage()
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push(m.text()) })
  await p.goto(url)
  return p
}
const pillOf = (p) => p.locator('sayreel-pill').count()
const main = (code) => k.app.evaluate(({ BrowserWindow }, c) => new Function('w', c)(BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('window=main'))), code)
// The pill is closed to scripts, so it is pressed where it is: its left end stays put.
const press = async (p) => p.mouse.click((await p.evaluate(() => innerWidth)) / 2 - 20, 33)
const started = async (id) => {
  await until(() => { try { return statSync(join(data, 'meetings', id, 'mic.wav')).size > 1000 } catch { return false } }, 'the sound')
  await wait(400)
}
const shotOf = async (p, name) => {
  for (const scheme of ['light', 'dark']) {
    await p.emulateMedia({ colorScheme: scheme })
    await wait(350)
    await p.screenshot({ path: join(pictures, `${name}-${scheme}.png`) })
  }
  await p.emulateMedia({ colorScheme: 'light' })
}

// ---------- Steps ----------
await step('without the app being set up, the popup says so and pages stay clean', async () => {
  const p = await popup()
  await p.locator('#missing').waitFor()
  check(!await p.locator('main').isVisible(), 'The actions are shown')
  await shotOf(p, 'popup-missing')
  await p.close()
  const call = await visit('https://meet.google.com/abc-defg-hij')
  await call.locator('#join').click()
  await wait(700)
  check(await pillOf(call) === 0, 'The pill is shown')
  await call.close()
})
await step('turn it on in Settings', async () => {
  await k.page.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).click()
  await k.page.getByLabel('Chrome extension').click()
  await k.page.getByText('Set up for Chromium.').waitFor()
  check((statSync(join(data, 'browser/link.sock')).mode & 0o777) === 0o600 && (statSync(join(data, 'browser/link.json')).mode & 0o777) === 0o600, 'Others may read the link')
  await k.page.locator('#settings-extension').scrollIntoViewIfNeeded()
  await k.page.screenshot({ path: join(pictures, 'settings.png') })
})

let meet
await step('opening a Meet page does nothing yet', async () => {
  await k.page.getByRole('navigation').getByRole('button', { name: 'Home', exact: true }).click()
  await main('w.hide()')
  meet = await visit('https://meet.google.com/abc-defg-hij')
  await until(async () => (await k.ask('extension:status')).connected, 'the link')
  await wait(1500)
  check(await pillOf(meet) === 0 && !await main('return w.isVisible()'), 'It reacts before joining')
})
await step('joining brings the app up and shows the pill', async () => {
  const shown = main('return new Promise((r) => w.once("show", () => r(Date.now())))')
  await k.page.evaluate(() => { window.listed = new Promise((r) => window.sayreel.on('meetings:callDetected', () => r(Date.now()))) })
  const listed = k.page.evaluate(() => window.listed)
  await meet.locator('#join').click()
  const at = await meet.evaluate(() => window.joinedAt)
  const times = [await shown - at, await listed - at].map(Math.round)
  await k.page.locator('.call-bar').getByText('You are in a Google Meet call.').waitFor()
  check(await pillOf(meet) === 1, 'No pill')
  check(await k.ask('meetings:active') === null, 'It records by itself')
  await meet.bringToFront()
  await shotOf(meet, 'pill-ready')
  await k.page.screenshot({ path: join(pictures, 'app-call.png') })
  return `window after ${times[0]} ms, offer in it after ${times[1]} ms`
})
await step('the page can’t press the pill', async () => {
  await meet.evaluate(() => document.querySelector('sayreel-pill').click())
  check(await meet.evaluate(() => document.querySelector('sayreel-pill').shadowRoot === null), 'The pill is open to the page')
  await wait(300)
  check(await k.ask('meetings:active') === null, 'The page started a recording')
})
let meeting
await step('press Record', async () => {
  const running = k.page.evaluate(() => new Promise((r) => {
    window.sayreel.on('meetings:changed', async () => { if (await window.sayreel.invoke('meetings:active')) r(Date.now()) })
  }))
  const at = Date.now()
  await press(meet)
  const time = await running - at
  meeting = (await until(() => k.ask('meetings:active'), 'the recording')).id
  const m = await k.ask('meetings:get', meeting)
  check(m.title === 'Harbor weekly' && m.app === 'meet', `It is called ${m.title}`)
  await wait(1200)
  await shotOf(meet, 'pill-recording')
  return `sound arrives after ${time} ms`
})
await step('it knows who talks', async () => {
  const speech = existsSync(join(root, 'fixtures/meeting-system.wav')) && process.env.SAYREEL_MODELS
  const player = speech && spawn('paplay', ['--device=speakers', join(root, 'fixtures/meeting-system.wav')], { env, stdio: 'ignore' })
  await meet.evaluate((ms) => window.talk(1, ms), speech ? 30_000 : 2500)
  if (player) await new Promise((r) => player.on('exit', r))
  else await wait(4000)
  await meet.mouse.move(500, 400)
  await wait(3500)
  await shotOf(meet, 'pill-small')
})
await step('leaving keeps the recording and says so', async () => {
  await meet.locator('#end').click()
  await until(async () => await k.page.evaluate(() => !document.querySelector('.call-bar')), 'the offer to go away')
  await wait(1300)
  check(await k.ask('meetings:active') && await pillOf(meet) === 1, 'It stopped')
  await shotOf(meet, 'pill-left')
})
await step('press again: it stops, and the names are in the transcript', async () => {
  await press(meet)
  await until(async () => !await k.ask('meetings:active'), 'the end')
  await until(async () => await pillOf(meet) === 0, 'the pill to go')
  const spans = JSON.parse(readFileSync(join(data, 'meetings', meeting, 'speaking.json'), 'utf8'))
  check(spans.length && spans.every((s) => s.name === 'Ben Sample' && s.end > s.start), `Heard ${JSON.stringify(spans)}`)
  if (!process.env.SAYREEL_MODELS) return 'no speech model given, only the times of the names were checked'
  const m = await until(async () => { const x = await k.ask('meetings:get', meeting); return x.status !== 'processing' && x }, 'the transcript', 90, 300)
  check(Object.values(m.speakers).includes('Ben Sample'), `Speakers: ${JSON.stringify(m.speakers)} ${m.error ?? ''}`)
  return JSON.stringify(m.speakers)
})
await meet.close()

await step('Zoom, inside its frame', async () => {
  await main('w.hide()')
  const p = await visit('https://app.zoom.us/wc/123456789/join')
  const inside = p.frameLocator('iframe')
  await inside.locator('#join').click()
  await k.page.locator('.call-bar').getByText('You are in a Zoom call.').waitFor()
  await until(() => inside.locator('sayreel-pill').count(), 'the pill')
  check(await pillOf(p) === 0, 'There are two pills')
  await press(p)
  const { id } = await until(() => k.ask('meetings:active'), 'the recording')
  check((await k.ask('meetings:get', id)).title === 'Planning', 'Wrong title')
  await started(id)
  check(await pillOf(p) === 0, 'There are two pills while recording')
  await k.ask('meetings:stop')
  check(/Cleo Test/.test(readFileSync(join(data, 'meetings', id, 'speaking.json'), 'utf8')), 'No name')
  await p.close()
})
await step('Teams', async () => {
  const p = await visit('https://teams.microsoft.com/v2/')
  await p.locator('#prejoin-join-button').click()
  await k.page.locator('.call-bar').getByText('You are in a Teams call.').waitFor()
  await p.waitForTimeout(300)
  await press(p)
  const { id } = await until(() => k.ask('meetings:active'), 'the recording')
  check((await k.ask('meetings:get', id)).title === 'Budget round', 'Wrong title')
  await started(id)
  await p.evaluate(() => { document.getElementById('v').className = 'vdi-frame-occlusion' })
  await wait(500)
  await p.evaluate(() => { document.getElementById('v').className = '' })
  await until(() => existsSync(join(data, 'meetings', id, 'speaking.json')), 'the name')
  check(/"Dan Trial"/.test(readFileSync(join(data, 'meetings', id, 'speaking.json'), 'utf8')), 'Wrong name')

  const q = await popup()
  await q.getByText('Stop recording').waitFor()
  await shotOf(q, 'popup-recording')
  await q.locator('#record').click()
  await until(async () => !await k.ask('meetings:active'), 'the end')
  await q.getByText('Record a meeting').waitFor()
  await q.close()
  // Closing the page is leaving, too.
  await p.close()
  await k.page.locator('.call-bar').waitFor({ state: 'detached' })
})
await step('other pages get nothing', async () => {
  const p = await visit('https://example.com/abc-defg-hij')
  await p.evaluate(() => { document.body.innerHTML = '<button aria-label="Leave call">x</button>' })
  await wait(500)
  check(await pillOf(p) === 0, 'The pill is there')
  await p.close()
})
await step('the popup', async () => {
  const began = Date.now()
  const p = await popup()
  await p.locator('main').waitFor()
  const time = Date.now() - began
  await shotOf(p, 'popup')
  await main('w.hide()')
  await p.locator('#screen').click()
  await until(() => main('return w.isVisible()'), 'the app')
  await k.page.getByRole('group', { name: 'What to record' }).waitFor()
  if (!p.isClosed()) await p.close()
  await until(async () => !(await k.ask('extension:status')).connected, 'the link to close when nothing needs it')
  return `ready after ${time} ms, tab included`
})
await step('what the content script costs', async () => {
  const p = await visit('https://meet.google.com/abc-defg-hij')
  const cdp = await browser.newCDPSession(p)
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: 50 })
  await cdp.send('Profiler.start')
  await p.reload()
  await wait(500)
  const { profile } = await cdp.send('Profiler.stop')
  const own = new Set(profile.nodes.filter((n) => n.callFrame.url.includes('call.js')).map((n) => n.id))
  const ms = profile.samples.reduce((n, s, i) => n + (own.has(s) ? profile.timeDeltas[i] : 0), 0) / 1000
  await p.locator('#join').click()
  await wait(400)
  await cdp.send('Profiler.start')
  // A busy page: 20,000 changes while in a call
  await p.evaluate(async () => { for (let i = 0; i < 200; i++) { for (let n = 0; n < 100; n++) { const e = document.createElement('p'); document.body.append(e); e.remove() } await new Promise((r) => setTimeout(r, 1)) } })
  const busy = (await cdp.send('Profiler.stop')).profile
  const mine = new Set(busy.nodes.filter((n) => n.callFrame.url.includes('call.js')).map((n) => n.id))
  const load = busy.samples.reduce((n, s, i) => n + (mine.has(s) ? busy.timeDeltas[i] : 0), 0) / 1000
  await p.close()
  return `${statSync(join(root, 'extension/call.js')).size} bytes, ${ms.toFixed(1)} ms at page start, ${load.toFixed(1)} ms for 20,000 changes of the page`
})
await step('the app is closed; a press opens it and records', async () => {
  const p = await visit('https://meet.google.com/abc-defg-hij')
  await p.locator('#join').click()
  await until(() => pillOf(p), 'the pill')
  await k.app.close()
  await wait(700)
  check(await pillOf(p) === 1, 'The pill is gone')
  const old = readFileSync(join(data, 'browser/link.json'), 'utf8')
  const began = Date.now()
  await press(p)
  await wait(150)
  await shotOf(p, 'pill-opening')
  await until(() => readFileSync(join(data, 'browser/link.json'), 'utf8') !== old, 'the app', 30)
  const list = join(data, 'meetings')
  const recording = () => readdirSync(list).some((n) => { try { return JSON.parse(readFileSync(join(list, n, 'meeting.json'), 'utf8')).status === 'recording' && statSync(join(list, n, 'mic.wav')).size > 1000 } catch { return false } })
  await until(recording, 'the recording', 30)
  const time = Date.now() - began
  await wait(1000)
  await shotOf(p, 'pill-opened')
  await press(p)
  await until(() => !recording(), 'the end', 20)
  await p.close()
  return `${time} ms from the press`
})
await step('turning it off takes everything away', async () => {
  // The app that the browser started. Electron's lock names the process.
  const own = (pid) => { try { return /\/sayreel$/.test(readlinkSync(`/proc/${pid}/exe`)) && readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`SAYREEL_DATA=${data}`) && !readFileSync(`/proc/${pid}/environ`, 'utf8').includes('ELECTRON_RUN_AS_NODE') } catch { return false } }
  const pid = Number(process.env.SHELL_KIND === 'tauri' ? readdirSync('/proc').find(own) : readlinkSync(join(data, 'SingletonLock')).split('-').pop())
  process.kill(pid)
  await until(() => !existsSync(`/proc/${pid}`), 'the app to quit', 20)
  k = await openApp()
  await k.ask('settings:set', { extension: false })
  await until(() => !existsSync(join(data, 'browser')) && !existsSync(join(profile, 'NativeMessagingHosts/app.sayreel.desktop.json')), 'the files to go')
})
if (errors.length) { failed = true; console.log(`Errors on the pages:\n  ${errors.join('\n  ')}`) }
await browser.close()
await k.app.close().catch(() => {})
manager.kill()
pulse.kill()
console.log(`Pictures: ${pictures}`)
process.exit(failed ? 1 : 0)
