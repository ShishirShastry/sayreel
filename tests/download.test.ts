import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { downloadFile } from '../src/main/lib/download'

const body = randomBytes(3_000_000)
let server: Server
let base = ''
let folder = ''
let ranges: (string | undefined)[] = []
let cuts = 0
let etag = '"one"'

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/moved') return void res.writeHead(302, { location: '/file' }).end()
    if (req.url === '/gone') return void res.writeHead(404).end('no')
    if (req.url === '/portal') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<p>Sign in</p>')
    ranges.push(req.headers.range)
    const from = req.headers['if-range'] === etag ? Number(/\d+/.exec(req.headers.range ?? '')?.[0] ?? 0) : 0
    const rest = body.subarray(from)
    res.writeHead(from ? 206 : 200, {
      etag,
      'content-length': rest.length,
      ...(from ? { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } : {})
    })
    if (req.url === '/slow') return void res.write(rest.subarray(0, 500_000))
    if (cuts > 0) {
      cuts--
      return void res.write(rest.subarray(0, 1_000_000), () => setTimeout(() => res.destroy(), 50))
    }
    res.end(rest)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  folder = await mkdtemp(join(tmpdir(), 'dl-'))
})
afterAll(async () => {
  server.closeAllConnections()
  server.close()
  await rm(folder, { recursive: true })
})
beforeEach(() => {
  ranges = []
  cuts = 0
  etag = '"one"'
})

test('follows a redirect, survives lost connections and checks the hash', async () => {
  cuts = 2
  const dest = join(folder, 'sub/a.bin')
  const seen: number[] = []
  await downloadFile(`${base}/moved`, dest, { sha256: createHash('sha256').update(body).digest('hex'), onProgress: (p) => seen.push(p.fraction) })
  expect((await readFile(dest)).equals(body)).toBe(true)
  expect(ranges[0]).toBeUndefined()
  expect(ranges.slice(1).every((r) => /^bytes=[1-9]/.test(r!))).toBe(true)
  expect(seen.at(-1)).toBe(1)
  expect(existsSync(`${dest}.part`)).toBe(false)
})

test('a cancelled download resumes, unless the file on the server changed', async () => {
  const dest = join(folder, 'b.bin')
  const stop = new AbortController()
  await expect(downloadFile(`${base}/slow`, dest, { signal: stop.signal, onProgress: () => stop.abort() })).rejects.toMatchObject({ name: 'AbortError' })
  expect(existsSync(dest)).toBe(false)
  expect((await stat(`${dest}.part`)).size).toBeGreaterThan(0)
  etag = '"two"'
  await downloadFile(`${base}/file`, dest)
  expect(ranges.at(-1)).toMatch(/^bytes=/)
  expect((await readFile(dest)).equals(body)).toBe(true)
})

test('errors are clear and leave no file', async () => {
  const dest = join(folder, 'c.bin')
  await expect(downloadFile(`${base}/gone`, dest)).rejects.toThrow('no longer available')
  await expect(downloadFile(`${base}/portal`, dest)).rejects.toThrow('web page')
  await expect(downloadFile(`${base}/file`, dest, { sha256: '00' })).rejects.toThrow('damaged')
  await expect(downloadFile('http://127.0.0.1:1/x', dest, { retries: 1 })).rejects.toThrow('connection')
  expect(existsSync(dest)).toBe(false)
  expect(existsSync(`${dest}.part`)).toBe(false)
})
