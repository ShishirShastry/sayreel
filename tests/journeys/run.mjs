// Uses the built app the way a person would, with real speech models and made-up audio.
//   npx electron-vite build && SAYREEL_MODELS=<folder> node tests/journeys/run.mjs [call] [dictation] [meeting] [import] [video] [recovery]
// APP=<main.js> tests another build, PICTURES=<folder> is where pictures go.
// Linux only, with xvfb, openbox, xterm, xdotool, pulseaudio, ffmpeg and unzip: it gets a screen and a sound server of its own.
// (Chromium's pretend devices won't do: they also replace the picture of the recorded window and the computer's sound.)
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const self = fileURLToPath(import.meta.url)
if (!process.env.DISPLAY || !process.env.JOURNEY_SCREEN) {
  // Always a screen of its own: the clicks must not land on somebody's desktop.
  const done = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24', process.execPath, self, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, JOURNEY_SCREEN: '1' } })
  process.exit(done.status ?? 1)
}
// SHELL_KIND=tauri tests the Tauri app (tests/tauri/driver.mjs).
const { _electron, default: electron } = process.env.SHELL_KIND === 'tauri' ? await import('../tauri/driver.mjs') : { ...await import('playwright-core'), ...await import('electron') }

const root = resolve(self, '../../..')
const target = resolve(process.env.APP ?? join(root, 'out/main/index.js'))
const pictures = resolve(process.env.PICTURES ?? join(tmpdir(), 'sayreel-journeys'))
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

// ---------- Sound: what is played into "voice" is heard by the microphone, "speakers" is the computer's own sound ----------
const soundFolder = mkdtempSync(join(tmpdir(), 'journey-sound-'))
Object.assign(env, { XDG_RUNTIME_DIR: soundFolder, PULSE_SERVER: `unix:${soundFolder}/server`, PULSE_COOKIE: `${soundFolder}/cookie` })
const pulse = spawn('pulseaudio', ['-n', '--daemonize=no', '--exit-idle-time=-1', '--use-pid-file=no', '--disable-shm=yes',
  '-L', `module-native-protocol-unix socket=${soundFolder}/server auth-anonymous=1`,
  '-L', 'module-null-sink sink_name=speakers', '-L', 'module-null-sink sink_name=voice',
  '-L', 'module-remap-source source_name=microphone master=voice.monitor source_properties=device.description=Microphone'], { env, stdio: 'ignore' })
await until(() => spawnSync('pactl', ['info'], { env }).status === 0, 'the sound server', 10)
for (const c of [['set-default-sink', 'speakers'], ['set-default-source', 'microphone']]) execFileSync('pactl', c, { env })
const players = new Set()
const play = (name, sink = 'voice') => {
  // A voice reaches a real microphone at once, not in pieces of two seconds.
  const p = spawn('paplay', ['--latency-msec=30', `--device=${sink}`, fixture(name)], { env, stdio: 'ignore' })
  players.add(p)
  p.on('exit', () => players.delete(p))
}
const silence = () => { for (const p of players) p.kill() }

/** Starts the app on a folder of its own. */
async function open({ data = mkdtempSync(join(tmpdir(), 'journey-')), settings = {} } = {}) {
  const file = join(data, 'settings.json')
  if (!existsSync(file)) writeFileSync(file, JSON.stringify({ onboarded: true, theme: 'light', ...settings }))
  const app = await _electron.launch({
    executablePath: electron, colorScheme: null, timeout: 40_000, env: { ...env, SAYREEL_DATA: data },
    args: [target, '--no-sandbox']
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
  page.setDefaultTimeout(10_000)
  const saves = join(data, 'saved')
  mkdirSync(saves, { recursive: true })
  // No system dialogs: what is saved goes to a folder, what is opened is given.
  await app.evaluate(({ dialog }, folder) => {
    dialog.showSaveDialog = async (...a) => ({ canceled: false, filePath: `${folder}/${a.at(-1).defaultPath.split('/').pop()}` })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [globalThis.journeyFile] })
  }, saves)
  return {
    app, page, data, saves, problems, windowOf,
    give: (path) => app.evaluate((_, p) => { globalThis.journeyFile = p }, path),
    ask: (channel, ...args) => page.evaluate(([c, a]) => window.sayreel.invoke(c, ...a), [channel, args]),
    menu: (name) => page.getByRole('navigation').getByRole('button', { name, exact: true }).click(),
    button: (name, exact = false) => page.getByRole('button', { name, exact }).first(),
    shot: async (name) => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
        await page.waitForTimeout(150)
        await page.screenshot({ path: join(pictures, `${name}-${theme}.png`) })
      }
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
    },
    size: (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('window=main')).setContentSize(w, h), [width, height]),
    close: () => app.close().catch(() => {})
  }
}
const plain = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const has = (text, ...words) => { for (const w of words) check(plain(text).includes(plain(w)), `“${w}” is missing in: ${text}`) }

const journeys = {
  async call(step) {
    const k = await open()
    let browser
    try {
      step('the app is hidden, a browser opens the microphone')
      const main = (code) => k.app.evaluate(({ BrowserWindow }, c) => new Function('w', c)(BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('window=main'))), code)
      await main('w.hide()')
      browser = spawn('parec', ['--property=application.process.binary=chrome', '--property=application.process.id=1'], { env, stdio: ['ignore', 'ignore', 'ignore'] })
      await until(() => main('return w.isVisible()'), 'the app to come up', 15)
      const bar = k.page.locator('.call-bar')
      await bar.waitFor()
      check(await k.ask('meetings:active') === null, 'It records by itself')
      await k.shot('call')
      step('record it')
      await bar.getByRole('button', { name: 'Record' }).click()
      await until(() => k.ask('meetings:active'), 'the recording', 10)
      await k.ask('meetings:stop')
      return k.problems
    } finally {
      browser?.kill()
      await k.close()
    }
  },
  async dictation(step) {
    const k = await open()
    try {
      await k.menu('Dictation')
      const box = k.page.getByLabel('Try it here')
      step('speak')
      await k.button('Start dictating').click()
      await k.button('Stop and insert').waitFor()
      await wait(700)
      play('dictation.wav')
      const overlay = await k.windowOf('dictation-overlay')
      await overlay.getByText(/quick reply/).waitFor({ timeout: 25_000 })
      await k.shot('dictation-listening')
      await overlay.screenshot({ path: join(pictures, 'dictation-overlay.png') })
      await until(() => !players.size, 'the end of the speech')
      step('text lands in the box')
      await k.button('Stop and insert').click()
      const text = await until(() => box.inputValue(), 'text in the box')
      console.log('     ', text)
      has(text, 'Laur', 'Wednesday', 'new designs', 'budget')
      step('it is in the history')
      await k.shot('dictation-done')
      await k.button('History', true).click()
      await k.page.locator('.dict-list').getByText('new designs').waitFor()
      await k.shot('dictation-history')
      step('it is polished')
      check(!/\bum\b/i.test(text), 'The filler words are still there')
      check(!/Tuesday/.test(text), 'The correction “no wait” was not followed')
      return k.problems
    } finally { await k.close() }
  },

  async meeting(step) {
    const k = await open()
    try {
      await k.menu('Meetings')
      await k.shot('meetings-empty')
      step('record')
      await k.button('Start recording').click()
      await k.page.getByText('Recording', { exact: true }).waitFor()
      play('meeting-mic.wav')
      play('meeting-system.wav', 'speakers')
      step('live words')
      await k.page.getByLabel('Live transcript').first().getByText(/plan for the harbor/i).waitFor({ timeout: 20_000 })
      step('note and mark')
      await k.page.getByLabel('Your notes').fill('Ask about the zebra budget')
      await k.button('Mark this moment').click()
      await k.page.getByLabel('Live transcript').first().getByText(/release notes/i).waitFor({ timeout: 30_000 })
      await k.shot('meeting-live')
      await k.size(900, 600)
      await wait(300)
      await k.shot('meeting-live-small')
      await k.size(1180, 775)
      const live = await k.ask('meetings:get', (await k.ask('meetings:active')).id)
      check(['me', 'them'].every((w) => live.transcript.segments.some((s) => s.speaker === w)), 'Not both sides are in the live transcript')
      step('stop')
      await k.button('Stop', true).click()
      const item = await until(async () => (await k.ask('meetings:list')).find((m) => m.status === 'ready'), 'the final transcript', 40)
      const m = await k.ask('meetings:get', item.id)
      has(m.transcript.segments.map((s) => s.text).join(' '), 'plan', 'release notes', 'new search')
      const mine = m.transcript.segments.filter((s) => s.speaker === 'me').map((s) => s.text).join(' ')
      check(/release notes/i.test(mine) && !/new search/i.test(mine), `The sides are mixed up. Mine: ${mine}`)
      check(new Set(m.transcript.segments.map((s) => s.id)).size === m.transcript.segments.length, 'Ids are used twice')
      check(m.highlights.length === 1, `${m.highlights.length} marks instead of 1`)
      check(m.notes === 'Ask about the zebra budget', `The note is “${m.notes}”`)
      step('basic summary with actions')
      await wait(600)
      await k.shot('meeting-finished')
      check(m.summary?.markdown, `No summary. ${m.error ?? ''}`)
      check(m.summary.source === 'basic', 'The summary is not a basic one')
      check(m.actions.some((a) => /release notes/i.test(a.text)), `The action is missing: ${JSON.stringify(m.actions)}`)
      step('export')
      for (const [name, ext] of [['Markdown', 'md'], ['Word document', 'docx']]) {
        await k.button('Export').click()
        await k.page.getByRole('menuitem', { name }).click()
        const file = await until(() => readdirSync(k.saves).find((f) => f.endsWith(`.${ext}`)), `a ${ext} file`)
        await wait(200)
        const text = ext === 'md' ? readFileSync(join(k.saves, file), 'utf8') : execFileSync('unzip', ['-p', join(k.saves, file), 'word/document.xml'], { encoding: 'utf8' })
        has(text.replace(/<[^>]+>/g, ' '), 'release notes', 'zebra budget')
      }
      step('ask, with a jump')
      await k.page.getByRole('tab', { name: 'Ask' }).click()
      await k.page.getByLabel('Question').fill('Who writes the release notes?')
      await k.button('Ask', true).click()
      const cite = k.page.locator('.mt-cites button').first()
      await cite.waitFor({ timeout: 20_000 })
      await k.shot('meeting-ask')
      await cite.click()
      await k.page.locator('.mt-row.flash').first().waitFor()
      step('search')
      await k.button('All meetings').click()
      await k.page.getByLabel('Search meetings').fill('release notes')
      await k.page.locator('.mt-entry mark').first().waitFor()
      await k.shot('meetings-search')
      await k.page.getByLabel('Search meetings').fill('xylophone')
      await k.page.getByText(/No meeting mentions/).waitFor()
      return k.problems
    } finally { await k.close() }
  },

  async import(step) {
    const k = await open()
    try {
      await k.give(fixture('meeting.wav'))
      await k.menu('Meetings')
      step('import')
      await k.button('Import a file').click()
      await k.page.getByLabel('Title', { exact: true }).waitFor()
      await wait(1500)
      await k.shot('import-working')
      const item = await until(async () => (await k.ask('meetings:list')).find((m) => m.status !== 'processing'), 'the transcript', 50)
      let m = await k.ask('meetings:get', item.id)
      step('two voices')
      const said = m.transcript.segments.map((s) => `${s.speaker}: ${s.text}`).join('\n')
      check(m.status === 'ready', `The meeting is not ready: ${m.error}`)
      const voices = [...new Set(m.transcript.segments.map((s) => s.speaker))]
      check(voices.length === 2, `${voices.length} voices:\n${said}`)
      has(said, 'most customers', 'twelve dollars', 'beta testers')
      step('rename one')
      await k.page.locator('.mt-who').first().click()
      await k.page.getByLabel('Name, everywhere in this meeting').fill('Anna')
      await k.button('Rename', true).click()
      await until(async () => Object.values((await k.ask('meetings:get', item.id)).speakers).includes('Anna'), 'the new name')
      await k.page.locator('.mt-who', { hasText: 'Anna' }).first().waitFor()
      await until(async () => { const x = await k.ask('meetings:get', item.id); return /Anna/.test(x.summary.markdown) && x.actions.some((a) => a.owner === 'Anna') }, 'the new name in the summary and the actions')
      step('at 900 by 600')
      await k.shot('import-finished')
      await k.size(900, 600)
      await wait(400)
      await k.shot('import-finished-small')
      await k.page.getByRole('tab', { name: 'Transcript' }).click()
      await wait(200)
      await k.shot('import-transcript-small')
      step('summary')
      m = await k.ask('meetings:get', item.id)
      check(m.summary?.markdown, `No summary. ${m.error ?? ''}`)
      check(m.actions.length >= 3, `Only these actions: ${JSON.stringify(m.actions)}`)
      return k.problems
    } finally { await k.close() }
  },

  async video(step) {
    const moving = spawn('xterm', ['-T', 'Moving window', '-geometry', '90x28+60+80', '-e', 'sh', '-c', 'i=0; while :; do i=$((i+1)); printf "line %s of something that moves\\n" $i; sleep 0.1; done'], { stdio: 'ignore' })
    const k = await open({ settings: { recorder: { countdown: 0, fps: 30 } } })
    try {
      await k.menu('Videos')
      step('choose the window')
      await k.page.getByRole('group', { name: 'What to record' }).getByRole('button', { name: 'Window', exact: true }).click()
      await k.button(/Moving window/).click()
      await wait(500)
      await k.shot('recorder')
      step('record with clicks')
      await k.button('Record', true).click()
      const bar = await k.windowOf('recorder-bar')
      await until(async () => (await k.ask('recorder:state')).phase === 'recording', 'the recording')
      play('dictation.wav')
      const mouse = (...a) => execFileSync('xdotool', a.map(String))
      for (const [x, y] of [[200, 200], [420, 300], [300, 380], [240, 180]]) {
        mouse('mousemove', x, y)
        await wait(700)
        mouse('click', 1)
        await wait(1900)
      }
      await bar.screenshot({ path: join(pictures, 'recorder-bar.png') })
      await bar.getByRole('button', { name: 'Stop', exact: true }).click()
      step('the editor opens')
      await k.button('Export', true).waitFor({ timeout: 30_000 })
      const { id } = (await k.ask('projects:list'))[0]
      const before = await k.ask('projects:get', id)
      check(before.project.duration > 8, `Only ${before.project.duration} s`)
      check(before.project.mic, 'No microphone track')
      check(before.cursor.clicks.filter((c) => c.type === 'down').length === 4, `${before.cursor.clicks.length} click events instead of 4 presses`)
      check(before.project.zooms.length > 0, 'No automatic zoom')
      await k.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('window=main')).show())
      await wait(1000)
      await k.shot('editor')
      step('words')
      await k.page.getByRole('tab', { name: 'Words' }).click()
      await k.button('Turn speech into text').click()
      await k.page.locator('.words-text').waitFor({ timeout: 30_000 })
      has(await k.page.locator('.words-text').innerText(), 'Laur', 'new designs')
      step('remove fillers')
      await k.button('Clean up').click()
      await k.page.getByRole('menuitem', { name: 'Remove filler words and long pauses' }).click()
      await k.button('Remove', true).waitFor()
      await k.shot('editor-fillers')
      await k.button('Remove', true).click()
      await k.page.locator('.words-text .gone').first().waitFor()
      step('background')
      await k.page.getByRole('tab', { name: 'Look' }).click()
      await k.page.getByRole('group', { name: 'Background' }).getByRole('button', { name: 'Colour' }).click()
      await k.page.locator('.swatches button').nth(2).click()
      const after = (await until(async () => {
        const now = await k.ask('projects:get', id)
        return now.project.style.background.type === 'color' && now
      }, 'the change to be saved')).project
      const length = after.clips.reduce((n, c) => n + (c.end - c.start) / c.speed, 0)
      check(length < before.project.duration - 0.2, 'The video did not get shorter')
      await k.size(900, 600)
      await wait(500)
      await k.shot('editor-small')
      step('export')
      await k.button('Export', true).click()
      const sizes = k.page.getByRole('group', { name: 'Size' })
      check(await sizes.getByRole('button', { name: '1080p' }).getAttribute('aria-pressed') === 'true', '1080p is not the default')
      await k.shot('editor-export-first')
      await sizes.getByRole('button', { name: '720p' }).click()
      await k.page.locator('.export .more summary').click()
      await k.page.getByRole('group', { name: 'Frames per second' }).getByRole('button', { name: '30' }).click()
      await k.shot('editor-export')
      await k.page.locator('.export').getByRole('button', { name: 'Export', exact: true }).click()
      await k.page.getByText('The video is saved.').waitFor({ timeout: 90_000 })
      await k.shot('editor-exported')
      const file = join(k.saves, readdirSync(k.saves).find((f) => f.endsWith('.mp4')))
      const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' }))
      const video = info.streams.find((s) => s.codec_type === 'video')
      const audio = info.streams.find((s) => s.codec_type === 'audio')
      console.log(`      ${video?.codec_name} ${video?.width}×${video?.height}, ${audio?.codec_name}, ${info.format.duration} s, ${statSync(file).size} bytes`)
      check(video?.width === 1280 && video.height === 720, 'Wrong size')
      check(audio, 'No sound in the video')
      check(Math.abs(info.format.duration - length) < 0.3, `${info.format.duration} s instead of ${length} s`)
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '3', '-i', file, '-frames:v', '1', join(pictures, 'video-frame.png')])
      step('the sound alone')
      await k.button('Export again').click()
      check(await sizes.getByRole('button', { name: '1080p' }).getAttribute('aria-pressed') === 'true' || await sizes.getByRole('button', { name: '720p' }).getAttribute('aria-pressed') === 'true', 'No size is chosen')
      await k.page.getByLabel('Format').selectOption('wav')
      await k.page.locator('.export').getByRole('button', { name: 'Export', exact: true }).click()
      await until(() => readdirSync(k.saves).find((f) => f.endsWith('.wav') && !f.startsWith('.')), 'a WAV file', 30)
      return k.problems
    } finally {
      moving.kill()
      await k.close()
    }
  },

  async recovery(step) {
    const k = await open()
    let id
    try {
      await k.menu('Meetings')
      step('record, then kill')
      await k.button('Start recording').click()
      await k.page.getByText('Recording', { exact: true }).waitFor()
      await k.page.getByLabel('Your notes').fill('Written before the crash')
      play('meeting-mic.wav')
      await wait(10_000)
      ;({ id } = await k.ask('meetings:active'))
      // A screen recording at the same time
      await k.ask('settings:set', { recorder: { countdown: 0 } })
      const source = (await k.ask('recorder:sources')).find((x) => x.kind === 'screen')
      await k.ask('recorder:start', { sourceId: source.id, sourceKind: 'screen', sourceName: source.name, displayId: source.displayId, micId: 'default', systemAudio: true, fps: 30, countdown: 0 })
      await until(async () => (await k.ask('recorder:state')).elapsed > 5, 'five seconds of screen video')
    } finally {
      k.app.process().kill('SIGKILL')
      await wait(1000)
    }
    const again = await open({ data: k.data })
    try {
      step('it is there after a restart')
      const m = await until(async () => { const x = await again.ask('meetings:get', id); return x.status !== 'processing' && x.status !== 'recording' && x }, 'the recovered meeting', 30)
      check(m.status === 'ready', `${m.status}: ${m.error}`)
      check(m.duration > 7, `Only ${m.duration} s were kept`)
      check(m.notes === 'Written before the crash', 'The notes are lost')
      has(m.transcript.segments.map((s) => s.text).join(' '), 'plan')
      await again.menu('Meetings')
      await again.page.locator('.mt-entry').first().click()
      await again.page.locator('.mt-row').first().waitFor()
      await again.shot('recovered')
      step('the screen video is there too')
      const videos = await until(async () => { const x = await again.ask('projects:list'); return x.length && x }, 'the recovered video')
      check(videos[0].duration > 3, `Only ${videos[0].duration} s of video were kept`)
      await again.menu('Videos')
      await again.button(/^Open .*Screen|^Open Screen video/).click()
      await again.button('Export', true).waitFor()
      await wait(700)
      await again.shot('recovered-video')
      return again.problems
    } finally { await again.close() }
  }
}

const wanted = process.argv.slice(2)
const unknown = wanted.filter((w) => !journeys[w])
if (unknown.length) { console.error(`Unknown: ${unknown.join(', ')}. There are: ${Object.keys(journeys).join(', ')}`); process.exit(2) }
const manager = spawn('openbox', { stdio: 'ignore' })
manager.on('error', () => {})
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
  silence()
  if (problems.length) failed++
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name}, ${Math.round((Date.now() - began) / 1000)} s${problems.map((p) => `\n       ${p}`).join('')}`)
}
manager.kill()
pulse.kill()
process.exit(failed ? 1 : 0)
