// Draws every icon size from build/*.svg. Run: npx electron --no-sandbox scripts/icons.mjs (needs a display)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow } from 'electron'

const build = fileURLToPath(new URL('../build/', import.meta.url))

const draw = async (page, svg, size, scale = 1) => {
  const url = await page.executeJavaScript(`(async () => {
    const image = new Image()
    image.src = 'data:image/svg+xml;base64,${readFileSync(`${build}${svg}.svg`).toString('base64')}'
    await image.decode()
    const c = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} })
    const s = ${size * scale}, at = (${size} - s) / 2
    c.getContext('2d').drawImage(image, at, at, s, s)
    return c.toDataURL('image/png')
  })()`)
  return Buffer.from(url.split(',')[1], 'base64')
}

const ico = (images) => {
  const head = Buffer.alloc(6 + 16 * images.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(images.length, 4)
  let at = head.length
  images.forEach(([size, png], i) => {
    const o = 6 + 16 * i
    head[o] = head[o + 1] = size % 256
    head.writeUInt16LE(1, o + 4)
    head.writeUInt16LE(32, o + 6)
    head.writeUInt32LE(png.length, o + 8)
    head.writeUInt32LE(at, o + 12)
    at += png.length
  })
  return Buffer.concat([head, ...images.map(([, png]) => png)])
}

const icns = (images) => {
  const parts = images.map(([type, png]) => {
    const head = Buffer.alloc(8)
    head.write(type, 'latin1')
    head.writeUInt32BE(png.length + 8, 4)
    return Buffer.concat([head, png])
  })
  const body = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.write('icns', 'latin1')
  head.writeUInt32BE(body.length + 8, 4)
  return Buffer.concat([head, body])
}

app.disableHardwareAcceleration()
// Electron is not ready until this file has run, so nothing may wait at the top level.
void app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false })
  await window.loadURL('data:text/html,<html></html>')
  const page = window.webContents
  const main = (size) => (size <= 32 ? draw(page, 'icon-small', size) : draw(page, 'icon', size, 1.18))

  const sizes = [16, 24, 32, 48, 64, 128, 256]
  writeFileSync(`${build}icon.ico`, ico(await Promise.all(sizes.map(async (s) => [s, await main(s)]))))
  // macOS leaves a margin around the shape, which the drawing already has.
  const mac = [['icp4', 16], ['ic11', 32], ['icp5', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]]
  writeFileSync(`${build}icon.icns`, icns(await Promise.all(mac.map(async ([t, s]) => [t, await draw(page, s <= 32 ? 'icon-small' : 'icon', s)]))))
  mkdirSync(`${build}icons`, { recursive: true })
  for (const s of [16, 32, 48, 64, 128, 256, 512]) writeFileSync(`${build}icons/${s}x${s}.png`, await main(s))
  writeFileSync(`${build}icon.png`, await main(1024))
  mkdirSync(`${build}tray`, { recursive: true })
  for (const [name, svg] of [['tray', 'icon-small'], ['template', 'tray-template'], ['recording', 'tray-recording']]) {
    // Menu bar pictures are 18 px high on macOS; Windows and Linux use 16 and 32.
    const small = name === 'template' ? 18 : 16
    writeFileSync(`${build}tray/${name}.png`, await draw(page, svg, small))
    writeFileSync(`${build}tray/${name}-2x.png`, await draw(page, svg, small * 2))
  }
  app.exit(0)
}).catch((error) => { console.error(error); app.exit(1) })
