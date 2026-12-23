// Collects the licences of everything inside the app into the About page. Run after changing packages:
//   node scripts/licences.mjs
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const texts = ['']
const textId = (text) => {
  const clean = text.replace(/\r\n/g, '\n').trim()
  const at = texts.indexOf(clean)
  return at >= 0 ? at : texts.push(clean) - 1
}
const parts = new Map()

function add(name, from, optional) {
  let at = from
  let folder
  while (!existsSync(join((folder = join(at, 'node_modules', name)), 'package.json'))) {
    if (at === root) {
      if (optional) return
      throw new Error(`${name} is not installed`)
    }
    at = dirname(at)
  }
  const info = read(join(folder, 'package.json'))
  const key = `${info.name} ${info.version}`
  if (parts.has(key)) return
  // Native packages of one computer; their parent stands for them.
  if (!info.os) {
    const files = readdirSync(folder).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f) && !/\.(js|json)$/.test(f))
    const text = files.map((f) => readFileSync(join(folder, f), 'utf8')).join('\n\n')
    const license = typeof info.license === 'string' ? info.license : info.license?.type ?? info.licenses?.map((l) => l.type).join(' or ') ?? 'See text'
    parts.set(key, { name: info.name, version: info.version, license, text: textId(text) })
  }
  for (const dep of Object.keys(info.dependencies ?? {})) add(dep, folder, !!info.optionalDependencies?.[dep])
}

const app = read(join(root, 'package.json'))
for (const name of Object.keys(app.dependencies)) add(name, root)
const electron = join(root, 'node_modules/electron')
parts.set('electron', { name: 'Electron', version: read(join(electron, 'package.json')).version, license: 'MIT', text: textId(readFileSync(join(electron, 'LICENSE'), 'utf8')) })

// Inside the native packages, without a file of their own there
const more = [
  ['Chromium', 'BSD-3-Clause and others', 'https://source.chromium.org/chromium/chromium/src/+/main:LICENSE. The full list is in LICENSES.chromium.html in the Electron release.'],
  ['FFmpeg (media part of Chromium)', 'LGPL-2.1-or-later', 'A separate library in the app, from the Electron release. Source: https://github.com/electron/electron and https://ffmpeg.org'],
  ['ONNX Runtime', 'MIT', 'Copyright (c) Microsoft Corporation. https://github.com/microsoft/onnxruntime/blob/main/LICENSE'],
  ['llama.cpp and ggml', 'MIT', 'Copyright (c) 2023-2026 The ggml authors. https://github.com/ggml-org/llama.cpp/blob/master/LICENSE'],
  ['libuiohook', 'LGPL-3.0', 'Part of uiohook-napi, which is a separate file in the app and hears shortcuts and clicks. Source: https://github.com/kwhat/libuiohook and https://github.com/SnosMe/uiohook-napi'],
  // Downloaded by the person, not in the app
  ['Parakeet speech models', 'CC-BY-4.0', 'Parakeet TDT 0.6B v3 by NVIDIA, https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3, licensed under https://creativecommons.org/licenses/by/4.0/. Converted to ONNX and made smaller by the sherpa-onnx project.'],
  ['TitaNet voice model', 'CC-BY-4.0', 'TitaNet by NVIDIA, https://github.com/NVIDIA/NeMo, licensed under https://creativecommons.org/licenses/by/4.0/. Converted to ONNX by the sherpa-onnx project.'],
  ['Whisper speech models', 'MIT', 'Copyright (c) 2022 OpenAI. https://github.com/openai/whisper/blob/main/LICENSE'],
  ['Silero VAD', 'MIT', 'Copyright (c) 2020-present Silero Team. https://github.com/snakers4/silero-vad/blob/master/LICENSE'],
  ['pyannote segmentation', 'MIT', 'Copyright (c) CNRS. https://huggingface.co/pyannote/segmentation-3.0']
]
for (const [name, license, text] of more) parts.set(name, { name, license, text: textId(text) })

const list = [...parts.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
writeFileSync(join(root, 'src/renderer/src/pages/settings/licences.json'), JSON.stringify({ parts: list, texts }))
const odd = list.filter((p) => !/MIT|ISC|BSD|Apache|MPL|0BSD|BlueOak|CC0|Python|Unlicense|CC-BY-4/i.test(p.license))
console.log(`${list.length} parts, ${texts.length - 1} texts${odd.length ? `. Look at: ${odd.map((p) => `${p.name} (${p.license})`).join(', ')}` : ''}`)
