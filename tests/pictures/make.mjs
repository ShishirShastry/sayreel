// Makes the pictures of the README and the website from the built app, with a made-up company (content.mjs).
//   npx electron-vite build && SAYREEL_MODELS=<folder with a speech model> xvfb-run -a -s "-screen 0 2880x1840x24" node tests/pictures/make.mjs <folder>
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, chromium } from 'playwright-core'
import electron from 'electron'
import { cursor, history, meetings, video } from './content.mjs'

const out = resolve(process.argv[2] ?? 'pictures')
const here = import.meta.dirname
const data = mkdtempSync(join(tmpdir(), 'pictures-'))
const at = (...parts) => { mkdirSync(join(data, ...parts.slice(0, -1)), { recursive: true }); return join(data, ...parts) }
const json = (value, ...parts) => writeFileSync(at(...parts), JSON.stringify(value))
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args])
mkdirSync(out, { recursive: true })

// ---- The company's own app, filmed by moving its clock
const shop = await chromium.launch({ executablePath: process.env.CHROME ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] })
const page = await shop.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })
await page.goto(`file://${here}/shop.html`)
await page.evaluate(() => document.fonts.ready)
const frames = mkdtempSync(join(tmpdir(), 'frames-'))
for (let i = 0; i < 180; i++) {
  await page.evaluate((t) => window.at(t), i / 15)
  await page.screenshot({ path: join(frames, `${String(i).padStart(3, '0')}.jpg`), type: 'jpeg', quality: 92 })
}
const stills = ['Tideline today', 'Tideline new booking']
mkdirSync(join(data, 'stills'))
for (const [i, t] of [3, 8].entries()) {
  await page.evaluate((v) => window.at(v), t)
  await page.screenshot({ path: join(data, 'stills', `${stills[i]}.png`) })
}
await shop.close()

const { id } = video({})
ffmpeg('-framerate', '15', '-i', join(frames, '%03d.jpg'), '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-g', '30', '-pix_fmt', 'yuv420p', at('projects', id, 'screen.mp4'))
// A hum that swells like speech: only its wave is seen
ffmpeg('-f', 'lavfi', '-i', 'aevalsrc=0.5*sin(1200*t)*abs(sin(5*t))*abs(sin(11*t+1))*lt(mod(t\\,2.9)\\,2.4):d=12:s=48000', '-c:a', 'aac', at('projects', id, 'mic.m4a'))
ffmpeg('-ss', '3', '-i', join(data, 'projects', id, 'screen.mp4'), '-frames:v', '1', '-vf', 'scale=640:-1', at('projects', id, 'thumbnail.png'))
json(cursor, 'projects', id, 'cursor.json')
const gradient = { type: 'gradient', id: process.env.GRADIENT ?? 'peach' }
json(video({
  aspect: '16:9', background: gradient, padding: 0.08, radius: 0.02, shadow: 0.6, cursor: { visible: true, size: 1.6, style: 'arrow', smoothing: 0.6, hideWhenIdle: false, clickEffect: 'ripple', clickSound: false },
  motionBlur: 0.4, zoomSpeed: 'medium', camera: { visible: true, mirror: true, shape: 'rounded', size: 0.24, corner: 'br', shrinkOnZoom: true }, keys: { visible: false }, captions: { visible: true, size: 1, position: 'bottom' }
}), 'projects', id, 'project.json')
for (const m of meetings) {
  json(m, 'meetings', m.id, 'meeting.json')
  if (m.id === 'm1') ffmpeg('-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=stereo', '-t', String(m.duration), at('meetings', m.id, 'audio.wav'))
}
json(history, 'dictation', 'history.json')
json(stills.map((name, i) => {
  copyFileSync(join(data, 'stills', `${name}.png`), at('pictures', `${name}.png`))
  const shot = `20260223-1010${i}0-tide${i}`
  ffmpeg('-i', join(data, 'pictures', `${name}.png`), '-vf', 'scale=640:-1', at('screenshots', `${shot}.jpg`))
  return { id: shot, file: join(data, 'pictures', `${name}.png`), name, createdAt: new Date().toISOString(), width: 2560, height: 1600, scale: 2 }
}), 'screenshots', 'shots.json')
json({ crop: null, look: { background: gradient.id, padding: 0.08, radius: 0.025, shadow: 0.6, aspect: '16:9' }, marks: [
  { id: 'a', kind: 'arrow', points: [[1790, 1450], [1985, 850]], color: '#e5352b', size: 3 }, { id: 'b', kind: 'text', points: [[1560, 1545]], color: '#e5352b', size: 3, text: 'Then press here' }
] }, 'screenshots', '20260223-101010-tide1.json')
json({ onboarded: true, theme: 'light' }, 'settings.json')

// ---- The app
const { NODE_OPTIONS: _, ...env } = process.env
const app = await _electron.launch({ executablePath: electron, args: [resolve(process.env.APP ?? 'out/main/index.js'), '--no-sandbox', '--force-device-scale-factor=2'], env: { ...env, SAYREEL_DATA: data }, colorScheme: null })
let main
while (!(main = app.windows().find((w) => w.url().includes('window=main')))) await new Promise((r) => setTimeout(r, 100))
main.setDefaultTimeout(10_000)
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('window=main')).setContentSize(1280, 800))
const go = (to) => main.evaluate((t) => window.sayreel.invoke('app:navigate', t), to)
const shot = async (name) => {
  for (const theme of ['light', 'dark']) {
    await main.evaluate((t) => window.sayreel.invoke('settings:set', { theme: t }), theme)
    await main.waitForTimeout(700)
    await main.screenshot({ path: join(out, `${name}-${theme}.png`) })
  }
}
const step = async (name, fn) => { try { await fn(); await shot(name); console.log('ok  ', name) } catch (e) { console.log('FAIL', name, e.message.split('\n')[0]); process.exitCode = 1; await main.screenshot({ path: join(out, `${name}-failed.png`) }) } }
const menu = (name) => main.getByRole('navigation').getByRole('button', { name, exact: true }).click()

await step('home', () => menu('Home'))
await step('meetings', () => menu('Meetings'))
await step('meeting', async () => { await main.getByText('Spring release').first().click(); await main.getByText('Decisions').waitFor() })
await step('dictation', async () => { await menu('Dictation'); await main.getByRole('group', { name: 'Part of dictation' }).getByRole('button', { name: 'History' }).click() })
await step('screenshots', () => menu('Screenshots'))
await step('screenshot', async () => { await main.getByRole('button', { name: /new booking/ }).first().click(); await main.waitForTimeout(800) })
await step('videos', () => menu('Videos'))
await step('video', async () => { await main.getByRole('button', { name: /How to add a booking/ }).first().click(); await main.waitForTimeout(2500); await main.mouse.click(780, 742); await main.waitForTimeout(1500) })
// The finished video, as the app makes it
if (process.argv.includes('--film')) {
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }) }, join(out, 'film.mp4'))
  await main.getByRole('button', { name: 'Export', exact: true }).click()
  await main.getByRole('button', { name: '1080p' }).click()
  await main.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click()
  await main.getByText('The video is saved.').waitFor({ timeout: 150_000 })
  console.log('ok   film')
}
await app.close()
