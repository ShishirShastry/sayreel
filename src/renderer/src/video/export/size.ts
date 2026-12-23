import type { VideoProject } from '@shared/types'
import { outputSize } from '@/video/engine'
import { fitSize } from './encoders'
import type { ExportOptions } from './index'

/**
 * Width, height and frames per second of the finished file. The chosen size (1080 and so on) is the short side, so a
 * tall "1080p" video is 1080 × 1920. GIFs grow quickly and are kept smaller.
 */
export function exportShape(project: VideoProject, { format, height: short, fps, quality }: ExportOptions): { width: number; height: number; fps: number } {
  let size = outputSize(project, short)
  if (size.width < size.height) {
    const { width, height } = outputSize(project, 1e5) // large, so that rounding does not bend the shape
    size = { width: short, height: Math.round((short * height) / width / 2) * 2 }
  }
  if (format !== 'gif') return { ...fitSize(size, fps), fps }
  const scale = Math.min(1, { small: 640, good: 960, best: 1280 }[quality] / Math.max(size.width, size.height))
  return { width: Math.round(size.width * scale), height: Math.round(size.height * scale), fps: fps > 15 ? 24 : 15 }
}
