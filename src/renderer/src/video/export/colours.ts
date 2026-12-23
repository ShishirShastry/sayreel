import { VideoSample } from 'mediabunny'

const videoColours: VideoColorSpaceInit = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false }

/**
 * Turns a canvas into ordinary video colours (BT.709, 16 to 235). The software encoders of Chromium would keep the full
 * range of the canvas, which several players show with crushed blacks. Hardware encoders do this step themselves.
 */
export class VideoColours {
  private rgba: Uint8Array
  private before: Uint8Array
  private first = true
  private readonly yuv: Uint8Array

  constructor(private readonly width: number, private readonly height: number) {
    this.rgba = new Uint8Array(width * height * 4)
    this.before = new Uint8Array(width * height * 4)
    this.yuv = new Uint8Array((width * height * 3) / 2)
  }

  async sample(canvas: OffscreenCanvas, timestamp: number, duration: number): Promise<VideoSample> {
    const { width, height } = this
    const frame = new VideoFrame(canvas, { timestamp: 0 })
    try {
      await frame.copyTo(this.rgba, { format: 'RGBA', layout: [{ offset: 0, stride: width * 4 }] })
    } finally {
      frame.close()
    }
    toVideo(this.rgba, width, height, this.yuv, this.first ? undefined : this.before)
    this.first = false
    ;[this.rgba, this.before] = [this.before, this.rgba]
    return new VideoSample(this.yuv, { format: 'I420', codedWidth: width, codedHeight: height, timestamp, duration, colorSpace: videoColours })
  }
}

/**
 * RGBA to I420, BT.709 limited range, in whole numbers. Width and height must be even. With `before`, the picture that
 * `out` still holds, lines that did not change are left as they are: on a screen that is most of them.
 */
export function toVideo(rgba: Uint8Array, width: number, height: number, out: Uint8Array, before?: Uint8Array): void {
  const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, width * height) // little-endian on every supported computer
  const old = before && new Uint32Array(before.buffer, before.byteOffset, width * height)
  let u = width * height
  let v = u + u / 4
  for (let y = 0; y < height; y += 2) {
    let a = y * width
    let b = a + width
    if (old) {
      const end = b + width
      let i = a
      while (i < end && pixels[i] === old[i]) i++
      if (i === end) {
        u += width / 2
        v += width / 2
        continue
      }
    }
    for (let x = 0; x < width; x += 2, a += 2, b += 2) {
      const p = pixels[a]
      const q = pixels[a + 1]
      const r = pixels[b]
      const s = pixels[b + 1]
      if (p === q && p === r && p === s) {
        // Flat areas, which is most of a screen
        const red = p & 255
        const green = (p >> 8) & 255
        const blue = (p >> 16) & 255
        const light = (11966 * red + 40254 * green + 4064 * blue + 1081344) >> 16
        out[a] = out[a + 1] = out[b] = out[b + 1] = light
        out[u++] = (-6596 * red - 22189 * green + 28784 * blue + 8421376) >> 16
        out[v++] = (28784 * red - 26145 * green - 2639 * blue + 8421376) >> 16
        continue
      }
      out[a] = (11966 * (p & 255) + 40254 * ((p >> 8) & 255) + 4064 * ((p >> 16) & 255) + 1081344) >> 16
      out[a + 1] = (11966 * (q & 255) + 40254 * ((q >> 8) & 255) + 4064 * ((q >> 16) & 255) + 1081344) >> 16
      out[b] = (11966 * (r & 255) + 40254 * ((r >> 8) & 255) + 4064 * ((r >> 16) & 255) + 1081344) >> 16
      out[b + 1] = (11966 * (s & 255) + 40254 * ((s >> 8) & 255) + 4064 * ((s >> 16) & 255) + 1081344) >> 16
      const red = (p & 255) + (q & 255) + (r & 255) + (s & 255)
      const green = ((p >> 8) & 255) + ((q >> 8) & 255) + ((r >> 8) & 255) + ((s >> 8) & 255)
      const blue = ((p >> 16) & 255) + ((q >> 16) & 255) + ((r >> 16) & 255) + ((s >> 16) & 255)
      out[u++] = (-6596 * red - 22189 * green + 28784 * blue + 33685504) >> 18
      out[v++] = (28784 * red - 26145 * green - 2639 * blue + 33685504) >> 18
    }
  }
}
