// Puts the browser extension into one zip: node scripts/extension.mjs
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const from = join(root, 'extension')
const { version } = JSON.parse(readFileSync(join(from, 'manifest.json'), 'utf8'))
const zip = join(root, 'dist', `sayreel-extension-${version}.zip`)
const files = readdirSync(from).filter((n) => n !== 'README.md' && !n.startsWith('.'))
mkdirSync(join(root, 'dist'), { recursive: true })
rmSync(zip, { force: true })
if (process.platform === 'win32') execFileSync('tar', ['-a', '-cf', zip, ...files], { cwd: from })
else execFileSync('zip', ['-qrX', zip, ...files], { cwd: from })
console.log(`${zip}, ${Math.round(statSync(zip).size / 1024)} KB`)
