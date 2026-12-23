// Makes the app for one system, from any system:
//   node scripts/package.mjs <mac|win|linux> [arm64|x64] [--dir | --zip] [--skip-build] [--out <built app folder>]
// --zip makes only a zip to unpack and start: the Windows installer needs Windows or a working Wine.
// --stage <folder> stops before the app is made and leaves the Tauri version's parts there; scripts/tauri.mjs uses it.
// npm only installs native parts for the computer it runs on, so this copies the plain packages, fetches the
// right native ones with `npm pack`, and runs electron-builder in that folder. Programs from native/bin/<system>/
// go into resources/bin. Only the newest result for each system and processor stays in dist.
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, statSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const value = (name) => (flag(name) ? args[args.indexOf(name) + 1] : undefined)
const [os, givenArch] = args
if (!['mac', 'win', 'linux'].includes(os)) {
  console.error('Usage: node scripts/package.mjs <mac|win|linux> [arm64|x64] [--dir] [--skip-build] [--out folder]')
  process.exit(1)
}
const arch = ['arm64', 'x64'].includes(givenArch) ? givenArch : os === 'mac' ? 'arm64' : 'x64'
const windowsHost = process.platform === 'win32'
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const run = (command, params, options = {}) => execFileSync(command, params, { stdio: 'inherit', ...options })

// Only what the main process loads at run time. Everything for the windows is already inside out/.
const runtime = ['sherpa-onnx-node', 'node-llama-cpp', 'uiohook-napi']
const nodeName = { mac: 'darwin', win: 'win32', linux: 'linux' }[os]
const native = {
  'sherpa-onnx-node': [`sherpa-onnx-${os === 'mac' ? 'darwin' : os}-${arch}`],
  // Vulkan covers graphics cards of every make. CUDA is left out: several hundred MB for one make.
  'node-llama-cpp': os === 'mac'
    ? [`@node-llama-cpp/${arch === 'arm64' ? 'mac-arm64-metal' : 'mac-x64'}`]
    : [`@node-llama-cpp/${os}-${arch}`, ...(arch === 'x64' ? [`@node-llama-cpp/${os}-x64-vulkan`] : [])]
}

const main = flag('--stage') ? 'core' : 'main'
if (!flag('--stage') && !flag('--skip-build') && !flag('--out')) run('npx', ['electron-vite', 'build'], { cwd: root, shell: windowsHost })
const app = resolve(value('--out') ?? join(root, 'out'))
if (!existsSync(join(app, main, main === 'core' ? 'start.js' : 'index.js'))) throw new Error(`No built app in ${app}`)

// A package that the main process needs but that isn't packed would stop the app at every start.
for (const name of readdirSync(join(app, main), { recursive: true }).filter((n) => /\.[cm]?js$/.test(n))) {
  for (const [, from] of readFileSync(join(app, main, name), 'utf8').matchAll(/(?:^|[;\n}])\s*(?:import|export)\b[^;'"]*?["']([^."'][^"']*)["']|\b(?:import|require)\(\s*["']([^."'][^"']*)["']\s*\)/g).map((m) => [0, m[1] ?? m[2]])) {
    const wanted = from.split('/').slice(0, from.startsWith('@') ? 2 : 1).join('/')
    if (wanted === 'electron' || isBuiltin(from) || runtime.includes(wanted) || /^[A-Z]/.test(wanted)) continue
    throw new Error(`${main}/${name} needs ${from}, which is not packed. Add it to "runtime", or bundle it in electron.vite.config.ts.`)
  }
}

const info = read(join(root, 'package.json'))
const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
const output = join(root, 'dist', `${os}-${arch}-${stamp}`)
mkdirSync(output, { recursive: true })
const stage = mkdtempSync(join(tmpdir(), `sayreel-${os}-${arch}-`))
let finished = false
// Tells other runs that this folder is in use
const building = join(output, '.building')
writeFileSync(building, String(process.pid))
process.on('exit', () => {
  rmSync(stage, { recursive: true, force: true })
  if (!finished) rmSync(output, { recursive: true, force: true })
})

// Folders inside a package that never run
const unused = {
  'uiohook-napi': (path) => /^(libuiohook|src|build|binding\.gyp)(\/|$)/.test(path) || (/^prebuilds\/./.test(path) && path.split('/')[1] !== `${nodeName}-${arch}`),
  'node-llama-cpp': (path) => /^(templates|bins|llama\/(gitRelease\.bundle|xpack|addon|patches|profiles|toolchains))(\/|$)/.test(path)
}

// ---- plain packages, with everything they need
const seen = new Set()
function copy(name, from, optional = false) {
  let at = from
  let folder
  for (;;) {
    folder = join(at, 'node_modules', name)
    if (existsSync(join(folder, 'package.json'))) break
    if (at === root || at === dirname(at)) {
      if (optional) return
      throw new Error(`${name} is not installed (needed by ${relative(root, from) || 'the app'})`)
    }
    at = dirname(at)
  }
  if (seen.has(folder)) return
  seen.add(folder)
  const pack = read(join(folder, 'package.json'))
  if (pack.os || pack.cpu) return // native part for this computer; the right one is fetched below
  cpSync(folder, join(stage, relative(root, folder)), {
    recursive: true,
    filter: (file) => {
      const path = relative(folder, file).replaceAll('\\', '/')
      return !path.split('/').includes('node_modules') && !unused[name]?.(path)
    }
  })
  for (const dep of Object.keys(pack.dependencies ?? {})) if (!pack.optionalDependencies?.[dep]) copy(dep, folder)
  for (const dep of Object.keys(pack.optionalDependencies ?? {})) copy(dep, folder, true)
}
for (const name of runtime) copy(name, root)

// ---- native packages of the target system, kept in a cache between runs
const cache = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'sayreel-packages')
mkdirSync(cache, { recursive: true })
for (const [parent, names] of Object.entries(native)) {
  const wanted = read(join(root, 'node_modules', parent, 'package.json')).optionalDependencies
  for (const name of names) {
    const version = wanted[name]
    if (!version) throw new Error(`${parent} has no package ${name}`)
    const kept = join(cache, `${name.replace(/[@/]/g, '_')}-${version}`)
    if (!existsSync(kept)) {
      const work = mkdtempSync(join(cache, 'fetch-'))
      // npm checks the download against the registry's checksum
      run('npm', ['pack', `${name}@${version}`, '--silent', '--pack-destination', work], { cwd: work, shell: windowsHost })
      const file = readdirSync(work).find((f) => f.endsWith('.tgz'))
      run('tar', ['-xzf', file], { cwd: work })
      renameSync(join(work, 'package'), kept)
    }
    cpSync(kept, join(stage, 'node_modules', name), { recursive: true })
  }
}

// ---- the app itself
cpSync(main === 'core' ? join(app, main) : app, join(stage, main === 'core' ? 'out/core' : 'out'), { recursive: true })
cpSync(join(root, 'build'), join(stage, 'build'), { recursive: true })
cpSync(join(root, 'electron-builder.yml'), join(stage, 'electron-builder.yml'))
// The folder must exist, or electron-builder complains
const bin = join(stage, 'bin')
mkdirSync(bin)
const helpers = join(root, 'native/bin', os)
if (existsSync(helpers)) {
  cpSync(helpers, bin, { recursive: true, filter: (file) => !/\.(pdb|dSYM|map|lib|exp|o|obj)$/i.test(file) })
  const programs = readdirSync(bin)
  if (os !== 'win') for (const name of programs) chmodSync(join(bin, name), 0o755)
  console.log(`Own programs: ${programs.join(', ') || 'none'}`)
} else console.log(`No own programs for this system (${helpers} does not exist)`)
const version = (name) => read(join(root, 'node_modules', name, 'package.json')).version
writeFileSync(join(stage, 'package.json'), JSON.stringify({
  name: info.name, productName: info.productName, version: info.version, description: info.description, license: info.license,
  author: 'Sayreel contributors', homepage: 'https://github.com/ShishirShastry/sayreel', type: info.type, main: info.main, desktopName: 'sayreel.desktop',
  dependencies: Object.fromEntries(runtime.map((n) => [n, version(n)]))
}, null, 2))

if (flag('--stage')) {
  const to = resolve(value('--stage'))
  rmSync(to, { recursive: true, force: true })
  mkdirSync(to, { recursive: true })
  // Notes, types and debugging data are of no use to the app; licences stay.
  const needless = (file) => /\.(map|pdb|lib|exp|ilk|tsbuildinfo|d\.[cm]?ts|md)$/i.test(file) && !/licen[cs]e|notice/i.test(basename(file))
  for (const part of ['out', 'node_modules', 'package.json']) cpSync(join(stage, part), join(to, 'app', part), { recursive: true, filter: (file) => !needless(file) })
  cpSync(bin, join(to, 'bin'), { recursive: true })
  process.exit(0)
}

run(process.execPath, [
  join(root, 'node_modules/electron-builder/cli.js'), `--${os}`, ...(flag('--dir') || os === 'mac' ? ['dir'] : flag('--zip') ? ['zip'] : []), `--${arch}`,
  '--projectDir', stage, '--publish', 'never',
  `-c.electronVersion=${version('electron')}`, `-c.directories.output=${output}`
], { cwd: stage })

if (os === 'mac') {
  const folder = join(output, readdirSync(output).find((f) => /^mac/.test(f)))
  const zip = join(output, `Sayreel-${info.version}-mac-${arch}-unsigned.zip`)
  // Links inside the app must stay links, or signing fails.
  if (process.platform === 'darwin') run('ditto', ['-c', '-k', '--keepParent', 'Sayreel.app', zip], { cwd: folder })
  else run('zip', ['-qry', zip, 'Sayreel.app'], { cwd: folder })
  cpSync(join(root, 'build/entitlements.mac.plist'), join(output, 'entitlements.mac.plist'))
  cpSync(join(root, 'scripts/finish-mac.sh'), join(output, 'finish-mac.sh'))
  console.log(`\nNow sign it on a Mac:\n  bash finish-mac.sh ${basename(zip)}`)
}

if (os === 'win' && !flag('--dir') && !flag('--zip')) {
  // It holds the whole app; a small one is what is left when making it was cut short.
  const setup = readdirSync(output).find((n) => n.endsWith('-setup.exe'))
  if (!setup || statSync(join(output, setup)).size < 50e6) throw new Error('The Windows installer is missing or incomplete')
}

// ---- only what people need, and only the newest
if (!flag('--dir')) {
  for (const name of readdirSync(output)) {
    if (/-unpacked$|^mac(-arm64)?$|\.blockmap$|\.nsis\.7z$|^builder-.*\.ya?ml$|^latest.*\.yml$/.test(name)) rmSync(join(output, name), { recursive: true, force: true })
  }
} else for (const name of readdirSync(output)) if (/^builder-.*\.ya?ml$/.test(name)) rmSync(join(output, name))
finished = true
rmSync(building)
const inUse = (folder) => {
  try {
    return !!process.kill(Number(readFileSync(join(folder, '.building'), 'utf8')), 0)
  } catch {
    return false
  }
}
for (const name of readdirSync(join(root, 'dist'))) {
  // A trial run with --dir doesn't replace real packages
  if (flag('--dir') && readdirSync(join(root, 'dist', name)).some((n) => /\.(zip|exe|dmg|deb|AppImage)$/.test(n))) continue
  if (new RegExp(`^${os}-${arch}-\\d{8}-\\d{6}$`).test(name) && name < basename(output) && !inUse(join(root, 'dist', name))) rmSync(join(root, 'dist', name), { recursive: true, force: true })
}
console.log(`\nDone: ${output}\n${readdirSync(output).map((n) => `  ${n}`).join('\n')}`)
