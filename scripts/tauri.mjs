// Makes the Tauri version for the computer it runs on:
//   node scripts/tauri.mjs [--dir] [extra words for "tauri build"]
// --dir makes only the program with its parts, in shell/stage and the target folder, without an installer.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

const root = join(import.meta.dirname, '..')
/** The app's logic runs in this Node. A long-term version, the same everywhere. */
const NODE = '22.24.0'
const windows = process.platform === 'win32'
const os = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]
const extra = process.argv.slice(2).filter((a) => a !== '--dir')
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: root, stdio: 'inherit', ...options })

run(process.execPath, ['vite.tauri.mjs'])
const stage = join(root, 'shell/stage')
run(process.execPath, ['scripts/package.mjs', os, process.arch, '--stage', stage, '--out', 'out'])

// ---- Node, from its makers, checked against their list
const place = windows ? 'win' : process.platform
const file = windows ? `win-${process.arch}/node.exe` : `node-v${NODE}-${place}-${process.arch}.tar.gz`
const cache = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'sayreel-packages')
const kept = join(cache, `node-${NODE}-${place}-${process.arch}${windows ? '.exe' : ''}`)
if (!existsSync(kept)) {
  mkdirSync(cache, { recursive: true })
  const work = mkdtempSync(join(cache, 'fetch-'))
  const get = (name) => {
    const to = join(work, basename(name))
    run('curl', ['-fsSL', '--retry', '3', '-o', to, `https://nodejs.org/dist/v${NODE}/${name}`])
    return to
  }
  const sums = readFileSync(get('SHASUMS256.txt'), 'utf8')
  const wanted = sums.split('\n').map((l) => l.trim().split(/\s+/)).find(([, name]) => name === file)?.[0]
  const got = get(file)
  if (!wanted || createHash('sha256').update(readFileSync(got)).digest('hex') !== wanted) throw new Error(`${file} is not what its makers published`)
  if (!windows) {
    run('tar', ['-xzf', got, '--strip-components=1'], { cwd: work })
    // Half of it are names for debuggers. A changed program needs a new signature on a Mac, which it gets with the app.
    run('strip', process.platform === 'darwin' ? ['-x', join(work, 'bin/node')] : [join(work, 'bin/node')])
    if (process.platform === 'darwin') run('codesign', ['--force', '--sign', '-', '--entitlements', 'build/entitlements.mac.plist', join(work, 'bin/node')])
  }
  renameSync(windows ? got : join(work, 'bin/node'), kept)
  if (!windows) copyFileSync(join(work, 'LICENSE'), `${kept}-LICENSE`)
  rmSync(work, { recursive: true, force: true })
}
mkdirSync(join(stage, 'node'))
const node = join(stage, 'node', windows ? 'node.exe' : 'node')
copyFileSync(kept, node)
if (existsSync(`${kept}-LICENSE`)) copyFileSync(`${kept}-LICENSE`, join(stage, 'node/LICENSE'))
if (!windows) chmodSync(node, 0o755)
writeFileSync(join(stage, 'README.txt'), 'Made by scripts/tauri.mjs\n')

const bundles = process.argv.includes('--dir') ? ['--no-bundle'] : ['--bundles', { mac: 'app', win: 'nsis', linux: 'deb,appimage' }[os]]
run(process.execPath, [join(root, 'node_modules/@tauri-apps/cli/tauri.js'), 'build', ...bundles, ...extra], { cwd: join(root, 'shell') })
