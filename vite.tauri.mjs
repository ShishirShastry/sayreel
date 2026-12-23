// Builds the app for the Tauri shell: out/core (the logic, for Node), out/page (what runs before each page) and out/renderer (the pages).
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { build } from 'vite'

const shared = { '@shared': resolve('src/shared') }
const common = { configFile: false, logLevel: 'warn' }

/** Parts that also run in plain Node load Electron only when they need it. */
const late = {
  name: 'late',
  transform(code) {
    // Either kind of quotes: other steps may have rewritten them.
    const call = /\bload\((['"])electron\1\)/g
    if (call.test(code)) return `import * as standIn from 'electron'\n${code.replace(call, 'standIn')}`
  }
}

/** import file from './picture.png?asset' gives the path of a copy */
const assets = {
  name: 'assets', enforce: 'pre',
  async resolveId(id, from) {
    if (!id.endsWith('?asset')) return
    const found = await this.resolve(id.slice(0, -6), from, { skipSelf: true })
    return `\0asset:${found.id}`
  },
  load(id) {
    if (!id.startsWith('\0asset:')) return
    const file = id.slice(7)
    this.emitFile({ type: 'asset', fileName: `assets/${basename(file)}`, source: readFileSync(file) })
    return `import { join } from 'node:path'; export default join(${JSON.stringify('@@core')}, 'assets', ${JSON.stringify(basename(file))})`
  },
  renderChunk(code) {
    return code.replaceAll('"@@core"', 'import.meta.dirname')
  }
}

await Promise.all([
  build({
    ...common, plugins: [assets, late], resolve: { alias: { ...shared, electron: resolve('src/tauri/electron.ts') } },
    ssr: { noExternal: ['mediabunny'], external: ['sherpa-onnx-node', 'node-llama-cpp', 'uiohook-napi'] },
    build: {
      ssr: true, ssrEmitAssets: true, target: 'node22', outDir: 'out/core', emptyOutDir: true, minify: false,
      rollupOptions: {
        input: { start: 'src/tauri/start.ts', electron: 'src/tauri/electron.ts', reader: 'src/tauri/reader.ts', port: 'src/tauri/port.ts', 'speech-worker': 'src/main/speech/worker.ts', 'llm-worker': 'src/main/llm/worker.ts' },
        output: { entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js' }
      }
    }
  }),
  build({ ...common, publicDir: false, build: { outDir: 'out/page', lib: { entry: 'src/tauri/page.ts', name: 'sayreelPage', formats: ['iife'], fileName: () => 'page.js' } } }),
  build({
    ...common, root: 'src/renderer', resolve: { alias: { ...shared, '@': resolve('src/renderer/src') } },
    plugins: [react(), {
      name: 'rules', transformIndexHtml: (html) => html
        .replaceAll('sayreel-media:', 'sayreel-media: http://sayreel-media.localhost http://127.0.0.1:*').replace(' ws://localhost:*', ' ipc: http://ipc.localhost')
    }],
    build: { outDir: resolve('out/renderer'), emptyOutDir: true, rollupOptions: { input: resolve('src/renderer/index.html') } }
  })
])
