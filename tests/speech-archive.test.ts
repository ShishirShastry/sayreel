import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { checkRanges, decodeRange, type RangeResult } from '../src/main/speech/bz2'
import { TarReader } from '../src/main/speech/tar'

// The archives are made with the system's own tar and bzip2, so these tests need a system that has them.
let folder = ''
let archive = ''
const files: Record<string, Buffer> = {}
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'bz-'))
  mkdirSync(join(folder, 'model/test'), { recursive: true })
  files['model/noise.bin'] = randomBytes(2_500_000)
  files['model/runs.bin'] = Buffer.concat([Buffer.alloc(1_500_000), Buffer.from('aaaabbbbbcccccccccc'.repeat(9000)), Buffer.alloc(700, 7)])
  files['model/text.txt'] = Buffer.from(Array.from({ length: 60000 }, (_, i) => `word${(i * 7919) % 5003} `).join(''))
  files['model/empty'] = Buffer.alloc(0)
  files[`model/test/${'long'.repeat(40)}`] = Buffer.from('x')
  for (const [name, data] of Object.entries(files)) writeFileSync(join(folder, name), data)
  archive = join(folder, 'a.tar.bz2')
  // Short names: to the tar of Git for Windows, "C:" is another computer.
  execFileSync('tar', ['cjf', 'a.tar.bz2', 'model'], { cwd: folder })
})
afterAll(() => rmSync(folder, { recursive: true }))

const unpack = async (path: string, parts: number): Promise<Buffer> => {
  const file = await open(path)
  const { size } = await file.stat()
  const out: Buffer[] = []
  const ranges: RangeResult[] = []
  try {
    for (let i = 0; i < parts; i++)
      ranges.push(await decodeRange(file, Math.floor((size * i) / parts), Math.floor((size * (i + 1)) / parts), async (d) => out.push(Buffer.from(d))))
  } finally {
    await file.close()
  }
  checkRanges(ranges)
  return Buffer.concat(out)
}

test('decodes a file in one piece and in several, and takes the wanted files out', async () => {
  const whole = await unpack(archive, 1)
  expect(whole.equals(await unpack(archive, 7))).toBe(true)
  const tar = new TarReader((path) => (path in files ? join(folder, path.replaceAll('/', '_')) : null))
  for (let i = 0; i < whole.length; i += 77_777) await tar.push(whole.subarray(i, i + 77_777))
  await tar.end()
  expect(tar.written.length).toBe(Object.keys(files).length)
  for (const [name, data] of Object.entries(files)) expect(readFileSync(join(folder, name.replaceAll('/', '_'))).equals(data)).toBe(true)
})

test('notices a damaged and a cut file', async () => {
  const bytes = readFileSync(archive)
  const bad = join(folder, 'bad')
  bytes[bytes.length >> 1] ^= 4
  writeFileSync(bad, bytes)
  await expect(unpack(bad, 3)).rejects.toThrow('damaged')
  writeFileSync(bad, readFileSync(archive).subarray(0, bytes.length - 5000))
  await expect(unpack(bad, 1)).rejects.toThrow('damaged')
})
