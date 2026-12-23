// Starts the built app, opens every page in both themes and fails on any error in a window.
//   npx electron-vite build && xvfb-run -a node tests/e2e/app.mjs [main.js or a packaged program] [folder for pictures]
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// SHELL_KIND=tauri tests the Tauri app (tests/tauri/driver.mjs).
const { _electron, default: electron } = process.env.SHELL_KIND === 'tauri' ? await import('../tauri/driver.mjs') : { ...await import('playwright-core'), ...await import('electron') }

const target = resolve(process.argv[2] ?? 'out/main/index.js')
const pictures = resolve(process.argv[3] ?? '/tmp/shell')
mkdirSync(pictures, { recursive: true })
const data = process.env.SAYREEL_DATA ?? mkdtempSync(join(tmpdir(), 'sayreel-e2e-'))
const script = target.endsWith('.js')
const flags = ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
// Settings of node that Electron refuses
const { NODE_OPTIONS: _, ...env } = process.env

const app = await _electron.launch({
  executablePath: script ? electron : target, args: [...(script ? [target] : []), ...flags], env: { ...env, SAYREEL_DATA: data }, timeout: 60_000,
  // Otherwise every page is told that the system prefers light
  colorScheme: null
})
const problems = []
const listen = (page) => {
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${page.url().split('?')[1]}: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`${page.url().split('?')[1]}: ${e.message}`))
}
app.windows().forEach(listen)
app.on('window', listen)
app.process().stderr.on('data', (d) => { if (process.env.VERBOSE) process.stderr.write(d) })

let failed = false
const step = async (name, fn) => {
  const before = problems.length
  try {
    await fn()
  } catch (error) {
    problems.push(`${name}: ${error.message}`)
  }
  const fresh = problems.slice(before)
  if (fresh.length) failed = true
  console.log(`${fresh.length ? 'FAIL' : 'ok  '} ${name}${fresh.map((p) => `\n       ${p}`).join('')}`)
}

try {
  const find = async () => {
    for (let i = 0; i < 300; i++) {
      const page = app.windows().find((w) => w.url().includes('window=main'))
      if (page) return page
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('The main window did not open')
  }
  const page = await find()
  page.setDefaultTimeout(10_000)
  const shot = (name) => page.screenshot({ path: join(pictures, `${name}.png`) })
  const theme = async (t) => {
    await page.evaluate((v) => window.sayreel.invoke('settings:set', { theme: v }), t)
    // The page's security rules forbid waitForFunction.
    for (let i = 0; (await page.evaluate(() => document.documentElement.dataset.theme)) !== t; i++) {
      if (i > 50) throw new Error(`The theme did not become ${t}`)
      await page.waitForTimeout(100)
    }
  }

  await page.getByRole('heading', { name: /without sending/ }).waitFor()
  await step('first steps', async () => {
    await theme('light')
    await page.getByRole('heading', { name: /without sending/ }).waitFor()
    await shot('setup-1')
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByRole('heading', { name: 'Let Sayreel hear and see' }).waitFor()
    await page.waitForTimeout(300)
    await shot('setup-2')
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByRole('heading', { name: 'Download what does the work' }).waitFor()
    await shot('setup-3')
    await theme('dark')
    await shot('setup-3-dark')
    await page.locator('footer button').last().click()
    await page.getByRole('heading', { name: 'What would you like to do?' }).waitFor()
  })
  for (const t of ['light', 'dark']) {
    await theme(t)
    for (const name of ['Home', 'Meetings', 'Dictation', 'Videos', 'Screenshots', 'Settings']) {
      await step(`${name}, ${t}`, async () => {
        await page.getByRole('navigation').getByRole('button', { name, exact: true }).click()
        await page.locator('.page > *').first().waitFor()
        await page.waitForTimeout(700)
        if (await page.getByText('This page stopped working').count()) throw new Error('The page crashed')
        await shot(`${name.toLowerCase().replace(' ', '-')}-${t}`)
      })
    }
    for (const name of ['Models', 'Kinds of summary', 'Video recording', 'Permissions', 'Files', 'About Sayreel']) {
      await step(`settings, ${name}, ${t}`, async () => {
        await page.getByRole('region', { name: 'Advanced' }).getByRole('button', { name: new RegExp(`^${name}`) }).click()
        await page.getByRole('heading', { name, level: 1 }).waitFor()
        await page.waitForTimeout(300)
        await shot(`settings-${name.toLowerCase().replaceAll(' ', '-')}-${t}`)
        await page.locator('.page').getByRole('button', { name: 'Settings', exact: true }).click()
      })
    }
    for (const name of ['Style', 'Words', 'Snippets', 'Keys', 'History']) {
      await step(`dictation, ${name}, ${t}`, async () => {
        await page.getByRole('navigation').getByRole('button', { name: 'Dictation', exact: true }).click()
        await page.getByRole('group', { name: 'Part of dictation' }).getByRole('button', { name }).click()
        await page.waitForTimeout(300)
        await shot(`dictation-${name.toLowerCase()}-${t}`)
      })
    }
    await page.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).click()
  }
  await step('a kind of summary can be added', async () => {
    await page.getByRole('button', { name: /^Kinds of summary/ }).click()
    await page.getByRole('button', { name: 'New kind' }).click()
    await page.getByLabel('Name', { exact: true }).fill('Customer call')
    await page.getByLabel('What it should contain').fill('What the customer needs.')
    await shot('dialog-dark')
    await page.getByRole('button', { name: 'Save' }).click()
    await page.locator('.setting-title', { hasText: 'Customer call' }).waitFor()
  })
  await step('nothing is cut off at 900 px', async () => {
    await theme('light')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('window=main')).setContentSize(900, 600))
    for (const name of ['Home', 'Settings', 'Meetings', 'Dictation', 'Videos', 'Screenshots']) {
      await page.getByRole('navigation').getByRole('button', { name, exact: true }).click()
      await page.waitForTimeout(400)
      await shot(`${name.toLowerCase().replace(' ', '-')}-900`)
      const wide = await page.evaluate(() => { const p = document.querySelector('.page'); return p.scrollWidth - p.clientWidth })
      if (wide > 1) throw new Error(`${name} is ${wide} px too wide`)
    }
  })
  await step('no part of the settings is cut off at 900 px', async () => {
    for (const t of ['light', 'dark']) {
      await theme(t)
      for (const name of ['general', 'speech', 'models', 'templates', 'recorder', 'permissions', 'storage', 'about']) {
        await page.evaluate((n) => window.sayreel.invoke('app:navigate', `settings/${n}`), name)
        await page.waitForTimeout(250)
        await shot(`settings-${name}-900-${t}`)
        const wide = await page.evaluate(() => { const p = document.querySelector('.page'); return p.scrollWidth - p.clientWidth })
        if (wide > 1) throw new Error(`${name} is ${wide} px too wide`)
      }
    }
    await theme('light')
  })
  await step('closing the window keeps the app', async () => {
    const hidden = await app.evaluate(async ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('window=main'))
      w.close()
      await new Promise((r) => setTimeout(r, 300))
      return !w.isDestroyed() && !w.isVisible()
    })
    if (!hidden) throw new Error('The window is gone or still shown')
    await page.evaluate(() => window.sayreel.invoke('app:navigate', 'meetings'))
    await page.locator('.nav.active', { hasText: 'Meetings' }).waitFor()
  })
  await step('another folder for models, moved by a restart', async () => {
    const other = mkdtempSync(join(tmpdir(), 'sayreel-other-'))
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }) }, other)
    await page.evaluate(() => window.sayreel.invoke('app:navigate', 'settings/models'))
    await page.getByRole('button', { name: 'Change folder' }).click()
    await page.getByText('Used once Sayreel restarts').waitFor()
    await page.locator('.move').scrollIntoViewIfNeeded()
    await shot('settings-move')
    await page.evaluate(() => window.sayreel.invoke('app:navigate', 'settings/storage'))
    await page.waitForTimeout(300)
    await page.locator('.move').scrollIntoViewIfNeeded()
    await shot('settings-files')
  })
  await step('permissions on a Mac (imitated)', async () => {
    await app.evaluate(({ ipcMain }) => {
      for (const c of ['permissions:get', 'app:info']) ipcMain.removeHandler(c)
      ipcMain.handle('permissions:get', () => ({ microphone: 'denied', screen: 'denied', accessibility: 'ask', camera: 'granted' }))
      ipcMain.handle('app:info', () => ({ version: '0.1.0', platform: 'darwin', wayland: false, dataFolder: '/Users/ada/Library/Application Support/Sayreel' }))
    })
    await page.reload()
    await page.getByRole('heading', { name: 'What would you like to do?' }).waitFor()
    await shot('home-mac')
    await page.evaluate(() => window.sayreel.invoke('app:navigate', 'setup'))
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByText('Turned on already, but still not allowed?').click()
    await page.waitForTimeout(300)
    await shot('setup-2-mac')
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.waitForTimeout(300)
    await shot('setup-3-900')
  })
  await step('only https links open', async () => {
    const refused = await page.evaluate(() => window.sayreel.invoke('app:openExternal', 'file:///etc/passwd').then(() => false, () => true))
    if (!refused) throw new Error('A file link was opened')
  })
  await step('one Quit ends the app, also after its window was closed', async () => {
    const program = app.process()
    const ended = new Promise((r) => program.once('exit', () => r(true)))
    await app.evaluate(({ app: a, BrowserWindow }) => {
      BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('window=main')).close()
      setTimeout(() => a.quit(), 300)
    })
    if (!await Promise.race([ended, new Promise((r) => setTimeout(() => r(false), 10_000))])) throw new Error('The app still runs 10 s after Quit')
  })
} finally {
  const program = app.process()
  const done = app.close()
  await Promise.race([done, new Promise((r) => setTimeout(r, 12_000))])
  if (program.exitCode === null) program.kill('SIGKILL')
}
console.log(failed ? '\nFailed' : `\nAll good. Pictures: ${pictures}`)
process.exit(failed ? 1 : 0)
