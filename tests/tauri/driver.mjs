// Lets the journeys drive the Tauri app with the calls they use on Electron: the small part of Playwright's interface that they need.
// Clicks and texts go in through Playwright's own page script; mouse and keyboard are the real ones of the test's screen (xdotool).
import { execFileSync, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const root = resolve(import.meta.dirname, '../..')
const program = process.env.TAURI_APP ?? join(process.env.CARGO_TARGET_DIR ?? join(root, 'shell/target'), 'debug/sayreel')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

/** Playwright's script that finds things in a page. It is only in its bundle, as a string. */
const finder = (() => {
  const bundle = readFileSync(join(dirname(createRequire(import.meta.url).resolve('playwright-core/package.json')), 'lib/coreBundle.js'), 'utf8')
  const at = bundle.lastIndexOf('\n', bundle.indexOf('module.exports.InjectedScript()'))
  const from = bundle.lastIndexOf("= '\\nvar __commonJS", at) + 2
  return new Function(`return ${bundle.slice(from, bundle.indexOf('\n', from)).replace(/;$/, '')}`)()
})()
const options = { isUnderTest: false, sdkLanguage: 'javascript', testIdAttributeName: 'data-testid', stableRafCount: 1, browserName: 'webkit', customEngines: [], isUtilityWorld: false }
const setup = `(() => { if (window.__find) return; const module = {}; ${finder}\n; window.__find = new (module.exports.InjectedScript())(globalThis, ${JSON.stringify(options)}) })()`

const value = (v) => (v === undefined ? 'undefined' : JSON.stringify(v))
const wanted = (v, exact) => (v instanceof RegExp ? String(v) : JSON.stringify(v) + (exact ? 's' : 'i'))

class Locator {
  constructor(page, path) { this.page = page; this.path = path }
  add(more) { return new Locator(this.page, this.path ? `${this.path} >> ${more}` : more) }
  locator(css, { hasText } = {}) { return hasText === undefined ? this.add(css) : this.add(css).filter({ hasText }) }
  getByRole(role, { name, exact, level } = {}) { return this.add(`internal:role=${role}${name === undefined ? '' : `[name=${wanted(name, exact)}]`}${level ? `[level=${level}]` : ''}`) }
  getByText(text, { exact } = {}) { return this.add(`internal:text=${wanted(text, exact)}`) }
  getByLabel(text, { exact } = {}) { return this.add(`internal:label=${wanted(text, exact)}`) }
  filter({ hasText }) { return this.add(`internal:has-text=${wanted(hasText)}`) }
  first() { return this.nth(0) }
  last() { return this.nth(-1) }
  nth(n) { return this.add(`nth=${n}`) }
  /** Runs `code` with `e` (the element, or undefined) and `all`. */
  run(code, one = true) {
    return this.page.run(`(async () => { ${setup}; const f = window.__find; const all = f.querySelectorAll(f.parseSelector(${JSON.stringify(this.path)}), document);
      ${one ? `if (all.length > 1) throw new Error('strict mode violation: ' + ${JSON.stringify(this.path)} + ' resolved to ' + all.length + ' elements');` : ''}
      const e = all[0]; ${code} })()`)
  }
  /** Tries until the code gives something. */
  async until(code, what, timeout = this.page.timeout) {
    const end = Date.now() + timeout
    for (;;) {
      const got = await this.run(code)
      if (got) return got
      if (Date.now() > end) throw new Error(`Timeout ${timeout}ms exceeded: ${what} ${this.path}`)
      await wait(50)
    }
  }
  count() { return this.run('return all.length', false) }
  isVisible() { return this.run('return !!e && f.utils.isElementVisible(e)') }
  waitFor({ state = 'visible', timeout } = {}) {
    return this.until({ visible: 'return !!e && f.utils.isElementVisible(e)', attached: 'return !!e', detached: 'return !e', hidden: 'return !e || !f.utils.isElementVisible(e)' }[state], `waiting for ${state}`, timeout)
  }
  scrollIntoViewIfNeeded() { return this.until('if (!e) return false; e.scrollIntoViewIfNeeded(); return true', 'scroll to') }
  click({ timeout, position } = {}) {
    return this.until(`if (!e || !f.utils.isElementVisible(e) || e.disabled || e.getAttribute('aria-disabled') === 'true') return false
      const place = JSON.stringify(e.getBoundingClientRect())
      await new Promise((r) => setTimeout(r, 30))
      if (JSON.stringify(e.getBoundingClientRect()) !== place) return false
      e.scrollIntoViewIfNeeded()
      const r = e.getClientRects()[0]; const p = ${value(position)}
      const x = r.x + (p ? p.x : r.width / 2), y = r.y + (p ? p.y : r.height / 2)
      const hit = document.elementFromPoint(x, y)
      const label = hit && hit.closest('label')
      if (!hit || !(e.contains(hit) || hit.contains(e) || (label && label.control === e))) return false
      const at = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, detail: 1, view: window }
      hit.dispatchEvent(new PointerEvent('pointermove', { ...at, pointerId: 1, isPrimary: true }))
      hit.dispatchEvent(new PointerEvent('pointerdown', { ...at, buttons: 1, pointerId: 1, isPrimary: true }))
      if (hit.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }))) { const g = hit.closest('button,a,input,textarea,select,[tabindex],[contenteditable]'); g ? g.focus() : document.activeElement?.blur() }
      hit.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerId: 1, isPrimary: true }))
      hit.dispatchEvent(new MouseEvent('mouseup', at))
      hit.click ? hit.click() : hit.dispatchEvent(new MouseEvent('click', at))
      return true`, 'click', timeout)
  }
  fill(text) {
    return this.until(`if (!e || e.disabled) return false
      e.focus()
      if (e.isContentEditable) { document.getSelection().selectAllChildren(e); document.execCommand('insertText', false, ${value(text)}); return true }
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, ${value(text)})
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }))
      return true`, 'fill')
  }
  selectOption(v) {
    return this.until(`if (!e) return false
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, ${value(v)})
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true`, 'choose in')
  }
  async read(code) { return (await this.until(`return e && { v: ${code} }`, 'read')).v }
  getAttribute(name) { return this.read(`e.getAttribute(${value(name)})`) }
  innerText() { return this.read('e.innerText') }
  inputValue() { return this.read('e.value') }
  boundingBox() { return this.read('(({ x, y, width, height }) => ({ x, y, width, height }))(e.getBoundingClientRect())') }
  evaluate(fn, arg) { return this.until('return !!e', 'read').then(() => this.run(`return (${fn})(e, ${value(arg)})`)) }
}

class Page extends EventEmitter {
  timeout = 30_000
  constructor(app, { id, url }) {
    super()
    this.app = app
    this.id = id
    this.address = url
    const top = new Locator(this, '')
    for (const name of ['locator', 'getByRole', 'getByText', 'getByLabel']) this[name] = (...a) => top[name](...a)
  }
  url() { return this.address }
  setDefaultTimeout(ms) { this.timeout = ms }
  waitForTimeout(ms) { return wait(ms) }
  run(code) { return this.app.ask('page', { window: this.id, code }) }
  evaluate(fn, arg) { return this.run(`(${fn})(${value(arg)})`) }
  async reload() {
    await this.run('void setTimeout(() => location.reload(), 50)')
    await wait(1500)
  }
  async place() {
    const { bounds } = (await this.app.ask('windows')).find((w) => w.id === this.id)
    // The page begins below the title bar of the window manager.
    const id = this.handle ??= execFileSync('xdotool', ['search', '--pid', String(this.app.child.pid)], { encoding: 'utf8' }).trim().split('\n').find((x) => {
      const g = this.geometry(x)
      return g && Math.abs(g.WIDTH - bounds.width) < 3 && Math.abs(g.HEIGHT - bounds.height) < 3 && Math.abs(g.X - bounds.x) < 40 && Math.abs(g.Y - bounds.y) < 60
    })
    if (!id) throw new Error('The window was not found on the screen')
    return { id, ...this.geometry(id) }
  }
  geometry(id) {
    try {
      // xdotool counts the title bar twice.
      const text = execFileSync('xwininfo', ['-id', id], { encoding: 'utf8', stdio: 'pipe' })
      const n = (name) => Number(new RegExp(`${name}:\\s*(-?\\d+)`).exec(text)[1])
      return { X: n('Absolute upper-left X'), Y: n('Absolute upper-left Y'), WIDTH: n('Width'), HEIGHT: n('Height') }
    } catch { return null }
  }
  async screenshot({ path }) {
    if (process.platform === 'win32') {
      // The whole screen, because the test has it for itself
      const code = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $p=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($p).CopyFromScreen(0,0,0,0,$p.Size); $p.Save('${path}')`
      return void execFileSync('powershell.exe', ['-NoProfile', '-Command', code], { stdio: 'pipe' })
    }
    if (process.platform !== 'linux') return
    const { id } = await this.place()
    execFileSync('import', ['-window', id, path], { stdio: 'pipe' })
  }
  at = { x: 0, y: 0 }
  mouse = {
    move: async (x, y, { steps = 1 } = {}) => {
      const { X, Y } = await this.place()
      for (let i = 1; i <= steps; i++) {
        execFileSync('xdotool', ['mousemove', ...[X + this.at.x + ((x - this.at.x) * i) / steps, Y + this.at.y + ((y - this.at.y) * i) / steps].map((n) => String(Math.round(n)))])
        await wait(25)
      }
      this.at = { x, y }
    },
    down: async () => { execFileSync('xdotool', ['mousedown', '1']); await wait(25) },
    up: async () => { execFileSync('xdotool', ['mouseup', '1']); await wait(25) },
    click: async (x, y) => { await this.mouse.move(x, y); await this.mouse.down(); await this.mouse.up() }
  }
  keyboard = {
    type: async (text) => { execFileSync('xdotool', ['type', '--delay', '15', text]); await wait(80) },
    press: async (key) => { execFileSync('xdotool', ['key', key.replace('Enter', 'Return').replace('Control', 'ctrl').replace('Shift', 'shift')]); await wait(80) }
  }
}

class App extends EventEmitter {
  pages = new Map()
  asked = new Map()
  last = 0
  constructor(child, line) {
    super()
    this.child = child
    this.line = line
    line.on('error', () => {})
    line.on('close', () => { clearInterval(this.watch); for (const { fail } of this.asked.values()) fail(new Error('The app has been closed')); this.asked.clear() })
    createInterface({ input: line }).on('error', () => {}).on('line', (text) => {
      const m = JSON.parse(text)
      if ('problem' in m) return this.windows().find((p) => p.url() === m.url)?.emit('pageerror', new Error(m.problem))
      const { done, fail } = this.asked.get(m.id)
      this.asked.delete(m.id)
      m.e === undefined ? done(m.v) : fail(new Error(m.e))
    })
    this.watch = setInterval(() => void this.look().catch(() => {}), 60)
  }
  ask(what, more = {}) {
    return new Promise((done, fail) => {
      if (this.line.destroyed) return fail(new Error('The app has been closed'))
      this.asked.set(++this.last, { done, fail })
      this.line.write(`${JSON.stringify({ id: this.last, do: what, ...more })}\n`)
    })
  }
  async look() {
    const now = await this.ask('windows')
    for (const id of this.pages.keys()) if (!now.some((w) => w.id === id)) this.pages.delete(id)
    for (const w of now) {
      if (this.pages.has(w.id)) continue
      const page = new Page(this, w)
      this.pages.set(w.id, page)
      this.emit('window', page)
    }
  }
  windows() { return [...this.pages.values()] }
  process() { return this.child }
  evaluate(fn, arg) { return this.ask('app', { code: String(fn), arg }) }
  async close() {
    const gone = new Promise((r) => (this.child.exitCode === null && this.child.signalCode === null ? this.child.once('exit', r) : r()))
    void this.evaluate(({ app }) => void setTimeout(() => app.quit(), 20)).catch(() => {})
    const late = setTimeout(() => this.child.kill('SIGKILL'), 12_000)
    await gone
    clearTimeout(late)
  }
}

export const _electron = {
  async launch({ env = process.env, args = [], timeout = 40_000 }) {
    const port = join(mkdtempSync(join(tmpdir(), 'driver-')), 'port')
    const given = args.filter((a) => !/\.[cm]?js$/.test(a) && a !== '--no-sandbox' && !a.startsWith('--use-fake'))
    const child = spawn(program, given, { env: { SAYREEL_NODE: process.execPath, ...env, SAYREEL_LOGIC: join(root, 'tests/tauri/start.mjs'), DRIVER_PORT: port }, cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.resume()
    child.stderr.resume()
    for (const end = Date.now() + timeout; !existsSync(port) || !readFileSync(port, 'utf8');) {
      if (child.exitCode !== null) throw new Error('The app ended at the start')
      if (Date.now() > end) { child.kill('SIGKILL'); throw new Error('The app did not start') }
      await wait(30)
    }
    const line = connect(Number(readFileSync(port, 'utf8')), '127.0.0.1')
    await new Promise((done, fail) => line.once('connect', done).once('error', fail))
    return new App(child, line)
  }
}
export default ''
