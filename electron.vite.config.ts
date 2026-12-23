import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

const shared = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: {
    resolve: { alias: shared },
    build: {
      // Goes into the built file. What stays outside must be in "runtime" in scripts/package.mjs.
      externalizeDeps: { exclude: ['mediabunny'] },
      rollupOptions: {
        // Workers run in their own utility process so that heavy models never block the app.
        input: {
          index: resolve('src/main/index.ts'),
          'speech-worker': resolve('src/main/speech/worker.ts'),
          'llm-worker': resolve('src/main/llm/worker.ts')
        }
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        input: resolve('src/preload/index.ts'),
        output: { format: 'cjs', entryFileNames: 'index.cjs' }
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    resolve: { alias: { ...shared, '@': resolve('src/renderer/src') } },
    plugins: [react()],
    build: { rollupOptions: { input: resolve('src/renderer/index.html') } }
  }
})
