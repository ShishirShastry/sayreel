// Takes real screenshots of real windows and checks the pixels of what is saved and exported.
//   npx electron-vite build && node tests/journeys/screenshots.mjs
// APP=<main.js> tests another build, PICTURES=<folder> is where pictures go. Linux with xvfb, openbox, xterm, xdotool, x11-utils, ImageMagick, ffmpeg.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const self = fileURLToPath(import.meta.url)
if (!process.env.JOURNEY_SCREEN) {
  const done = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24', process.execPath, self], { stdio: 'inherit', env: { ...process.env, JOURNEY_SCREEN: '1' } })
  process.exit(done.status ?? 1)
}
// SHELL_KIND=tauri tests the Tauri app (tests/tauri/driver.mjs).
const { _electron, default: electron } = process.env.SHELL_KIND === 'tauri' ? await import('../tauri/driver.mjs') : { ...await import('playwright-core'), ...await import('electron') }
const root = resolve(self, '../../..')
const pictures = resolve(process.env.PICTURES ?? join(tmpdir(), 'sayreel-screenshots'))
const data = mkdtempSync(join(tmpdir(), 'shots-'))
const [folder, saves] = [join(data, 'pictures'), join(data, 'saved')]
for (const f of [pictures, folder, saves]) mkdirSync(f, { recursive: true })
const { NODE_OPTIONS: _, ...env } = process.env
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const check = (ok, what) => { if (!ok) throw new Error(what) }
const until = async (fn, what, seconds = 15) => {
  for (const end = Date.now() + seconds * 1000; ;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`Waited ${seconds} s for: ${what}`)
    await wait(100)
  }
}
const run = (c, ...a) => execFileSync(c, a, { env, encoding: 'utf8' }).trim()
const mouse = (...a) => run('xdotool', ...a.map(String))
/** Any picture file as { width, height, at(x, y) } */
const pixels = (file) => {
  const [width, height] = run('identify', '-format', '%w %h', file).split(' ').map(Number)
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1e8 })
  return { width, height, at: (x, y) => [...raw.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)] }
}
const difference = (a, b, dx = 0, dy = 0) => {
  let most = 0
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
    const [p, q] = [a.at(x, y), b.at(x + dx, y + dy)]
    for (let i = 0; i < 3; i++) most = Math.max(most, Math.abs(p[i] - q[i]))
  }
  return most
}

const helpers = [spawn('openbox', [], { env, stdio: 'ignore' })]
await wait(500)
const terminal = (place, colour, text) => helpers.push(spawn('xterm', ['-geometry', place, '-bg', colour, '-fg', 'white', '-fa', 'monospace', '-fs', '14', '-T', text, '-e', `printf '\\033[?25l'; for i in 1 2 3 4 5 6; do echo "${text} $i secret 4929 1181"; done; sleep 600`], { env, stdio: 'ignore' }))
terminal('50x14+60+80', '#204060', 'Alpha')
await wait(700)
terminal('50x14+300+240', '#602040', 'Beta')
await wait(1200)

writeFileSync(join(data, 'settings.json'), JSON.stringify({ onboarded: true, theme: 'light', screenshots: { folder } }))
const app = await _electron.launch({ executablePath: electron, colorScheme: null, timeout: 40_000, env: { ...env, SAYREEL_DATA: data }, args: [resolve(process.env.APP ?? join(root, 'out/main/index.js')), '--no-sandbox'] })
const problems = []
const listen = (p) => { p.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) }); p.on('pageerror', (e) => problems.push(e.message)) }
app.windows().forEach(listen)
app.on('window', listen)
if (process.env.VERBOSE) app.process().stderr.on('data', (d) => process.stderr.write(d))
const windowOf = (name) => until(() => app.windows().find((w) => w.url().includes(`window=${name}`)), `the window ${name}`)
let failed = 0
const step = async (name, fn) => {
  try { await fn(); console.log('ok  ', name) } catch (e) { failed++; console.log('FAIL', name, '\n    ', e.message.split('\n').slice(0, 4).join('\n     ')) }
}
try {
  const page = await windowOf('main')
  page.setDefaultTimeout(8000)
  await app.evaluate(({ dialog }, to) => { dialog.showSaveDialog = async (...a) => ({ canceled: false, filePath: `${to}/${a.at(-1).defaultPath.split('/').pop()}` }) }, saves)
  const ask = (c, ...a) => page.evaluate(([x, y]) => window.sayreel.invoke(x, ...y), [c, a])
  const list = async () => (await ask('screenshots:list', 50)).items
  const shot = async (name) => {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
      await wait(200)
      await page.screenshot({ path: join(pictures, `${name}-${theme}.png`) })
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  }
  const size = (w, h) => app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().includes('window=main')).setContentSize(x, y), [w, h])
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const screenNow = (name) => { const f = join(pictures, `${name}.png`); run('import', '-window', 'root', f); return f }
  const pickerReady = async () => { const p = await windowOf('shot-picker'); await p.locator('.pick-bar').waitFor(); await wait(300); return p }
  const taken = async (n) => { await until(async () => (await list()).length === n, `${n} screenshots`); return (await list())[0] }

  await page.getByRole('navigation').getByRole('button', { name: 'Screenshots', exact: true }).click()
  await page.getByRole('button', { name: 'Take a screenshot' }).waitFor()
  await wait(500)
  await shot('page-empty')

  // What the desktop looks like without our windows
  await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) if (w.isVisible()) w.hide() })
  await wait(600)
  const desktop = pixels(screenNow('desktop'))

  await step('area with the shortcut: exact pixels, copied, saved, small preview', async () => {
    run('xdotool', 'search', '--name', 'Beta', 'windowfocus', '--sync')
    const focus = run('xdotool', 'getwindowfocus')
    mouse('key', 'ctrl+shift+1')
    await pickerReady()
    mouse('mousemove', 200, 150, 'mousedown', 1)
    mouse('mousemove', 400, 300)
    mouse('mousemove', 620, 460)
    await wait(200)
    screenNow('picker-area')
    mouse('mouseup', 1)
    const s = await taken(1)
    const got = pixels(s.file)
    check(got.width === 420 && got.height === 310, `The size is ${got.width} x ${got.height}`)
    check(difference(got, desktop, 200, 150) === 0, 'The pixels differ from the screen')
    const pop = await windowOf('shot-preview')
    await pop.getByRole('button', { name: 'Copy' }).waitFor()
    await wait(400)
    screenNow('preview')
    await until(() => run('xdotool', 'getwindowfocus') === focus, 'the focus back in the app in use', 3)
    execFileSync('sh', ['-c', `xclip -selection clipboard -t image/png -o > ${data}/clip.png`], { env })
    check(difference(pixels(join(data, 'clip.png')), got) === 0, 'The clipboard has something else')
  })

  await step('the preview goes away by itself', async () => {
    mouse('mousemove', 20, 20)
    await until(() => !app.windows().some((w) => w.url().includes('shot-preview')), 'the end of the preview', 9)
  })

  await step('window: free one from the frozen moment, covered one whole', async () => {
    for (const [n, name, x, y, colour] of [[2, 'Beta', 500, 400, [96, 32, 64]], [3, 'Alpha', 100, 120, [32, 64, 96]]]) {
      void ask('screenshots:take', 'window', true)
      const p = await pickerReady()
      mouse('mousemove', x, y)
      mouse('mousemove', x + 3, y + 3)
      await p.locator('.pick-label', { hasText: name }).waitFor({ timeout: 3000 })
      await wait(150)
      if (n === 2) screenNow('picker-window')
      mouse('click', 1)
      const got = pixels((await taken(n)).file)
      const g = Object.fromEntries(run('xdotool', 'search', '--name', `^${name}$`, 'getwindowgeometry', '--shell').split('\n').map((l) => l.split('=')))
      check(got.width === Number(g.WIDTH) && got.height === Number(g.HEIGHT), `${name} is ${got.width} x ${got.height}, not ${g.WIDTH} x ${g.HEIGHT}`)
      check(String(got.at(got.width - 6, got.height - 6)) === String(colour), `${name}: the lower right corner is ${got.at(got.width - 6, got.height - 6)}`)
    }
  })

  await step('whole screen, with our window open: it is not in the picture', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('window=main')).show())
    await wait(500)
    await ask('screenshots:closePreview')
    check(await ask('screenshots:take', 'screen', true), 'Nothing was taken')
    const got = pixels((await taken(4)).file)
    check(got.width === 1280 && got.height === 800 && difference(got, desktop) === 0, `The pixels differ by ${difference(got, desktop)}`)
    await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('window=main')).isVisible()), 'the main window back')
  })

  await step('Escape cancels, a delay counts down', async () => {
    void ask('screenshots:take', 'area', true)
    await pickerReady()
    mouse('key', 'Escape')
    await until(() => !app.windows().some((w) => w.url().includes('shot-picker')), 'the end of the picker', 4)
    await ask('settings:set', { screenshots: { delay: 3 } })
    const from = Date.now()
    const waiting = ask('screenshots:take', 'screen')
    await (await windowOf('shot-preview')).getByText('Screenshot coming up').waitFor()
    screenNow('countdown')
    await waiting
    check(Date.now() - from >= 3000, 'It did not wait')
    check(difference(pixels((await taken(5)).file), desktop) === 0, 'The countdown is in the picture')
    await ask('settings:set', { screenshots: { delay: 0 } })
    await ask('screenshots:closePreview')
  })

  await step('editor: draw, blur, crop, undo; the exported pixels', async () => {
    await size(1180, 780)
    const s = (await list()).at(-1)
    await ask('app:navigate', `screenshots/${s.id}`)
    const picture = page.locator('.sed-picture')
    await picture.waitFor()
    await wait(500)
    const box = await picture.boundingBox()
    const fit = box.width / 420
    const dragOn = async (x1, y1, x2, y2) => {
      await page.mouse.move(box.x + x1 * fit, box.y + y1 * fit)
      await page.mouse.down()
      await page.mouse.move(box.x + ((x1 + x2) / 2) * fit, box.y + ((y1 + y2) / 2) * fit)
      await page.mouse.move(box.x + x2 * fit, box.y + y2 * fit)
      await page.mouse.up()
    }
    const before = pixels(s.file)
    // The letters of Beta start about 100 pixels right and 110 below
    const hidden = { x: 110, y: 112, width: 260, height: 60 }
    const loud = (p, r) => { let n = 0; for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width - 1; x++) if (Math.abs(p.at(x, y)[1] - p.at(x + 1, y)[1]) > 24) n++; return n }
    check(loud(before, hidden) > 200, `There are no letters where the test expects them: ${loud(before, hidden)}`)
    await button('Blur').click()
    await dragOn(hidden.x, hidden.y, hidden.x + hidden.width, hidden.y + hidden.height)
    await button('Arrow').click()
    await dragOn(40, 260, 140, 190)
    await button('Numbered step').click()
    await page.mouse.click(box.x + 30 * fit, box.y + 270 * fit)
    await button('Text').click()
    await page.mouse.click(box.x + 180 * fit, box.y + 250 * fit)
    await page.keyboard.type('Look here')
    await page.keyboard.press('Enter')
    await shot('editor-draw')
    const saveAs = async (kind, ext) => {
      const had = readdirSync(saves).length
      await button('Save as').click()
      await page.getByRole('menuitem', { name: kind }).click()
      await until(() => readdirSync(saves).length > had && !readdirSync(saves).some((f) => f.endsWith('.tmp')), `a ${ext} file`)
      return join(saves, readdirSync(saves).find((f) => f.endsWith(ext)))
    }
    const png = pixels(await saveAs('PNG', '.png'))
    check(png.width === 420 && png.height === 310, 'The size changed')
    check(loud(png, hidden) === 0, `Letters are left under the blur: ${loud(png, hidden)}`)
    check(String(png.at(5, 5)) === String(before.at(5, 5)) && String(png.at(400, 200)) === String(before.at(400, 200)), 'Pixels beside the blur changed')
    const [r, g] = png.at(90, 225)
    check(r > 180 && g < 90, `No red arrow at its middle: ${png.at(90, 225)}`)
    await button('Crop').click()
    const handle = page.locator('.sed-handle').first()
    const h = await handle.boundingBox()
    await page.mouse.move(h.x + 7, h.y + 7)
    await page.mouse.down()
    await page.mouse.move(h.x + 7 + 100 * fit, h.y + 7 + 100 * fit, { steps: 4 })
    await page.mouse.up()
    await shot('editor-crop')
    await page.getByRole('button', { name: /^Crop to/ }).click()
    const webp = pixels(await saveAs('WebP', '.webp'))
    check(Math.abs(webp.width - 320) <= 1 && Math.abs(webp.height - 210) <= 1, `The crop is ${webp.width} x ${webp.height}`)
    const cropped = pixels(join(saves, readdirSync(saves).find((f) => f.endsWith('.webp'))))
    check(Math.abs(cropped.at(300, 100)[0] - before.at(400, 200)[0]) < 8, 'The crop is at another place')
    await button('Background').click()
    await wait(300)
    await shot('editor-look')
    await button('Adjust').click()
    await wait(200)
    await page.getByLabel('Rounded corners').fill('0.05')
    await shot('editor-adjust')
    await page.keyboard.press('Escape')
    await size(900, 600)
    await wait(400)
    await shot('editor-small')
    const jpg = pixels(await saveAs('JPEG', '.jpg'))
    check(jpg.width > webp.width && jpg.height > webp.height, 'The background adds no space')
    await button('Copy').click()
    await page.getByText('Copied').waitFor()
    await size(1180, 780)
    check(difference(pixels(s.file), before) === 0, 'The original changed')
    for (let i = 0; i < 3; i++) await button('Undo').click()
    await wait(300)
    check(Math.abs((await picture.boundingBox()).width / fit - 420) < 2, 'Undo did not bring the whole picture back')
    await button('Back to screenshots').click()
    await until(async () => (await list()).at(-1).edited, 'the kept edit')
  })

  await step('page with pictures, options, delete', async () => {
    await wait(500)
    await shot('page')
    await size(900, 600)
    await button('Options').click()
    await wait(400)
    await shot('options')
    await page.keyboard.press('Escape')
    await shot('page-small')
    const s = (await list())[0]
    await ask('screenshots:delete', s.id)
    check(!existsSync(s.file) && (await list()).length === 4, 'It is still there')
  })
} finally {
  await app.close().catch(() => {})
  for (const h of helpers) h.kill()
}
if (problems.length) console.log('Messages in the windows:\n ', [...new Set(problems)].join('\n  '))
console.log(failed ? `${failed} failed` : 'All good', pictures)
process.exit(failed ? 1 : 0)
