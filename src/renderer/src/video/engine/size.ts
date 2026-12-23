import type { VideoProject } from '@shared/types'

const ratios = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:3': 4 / 3, '4:5': 4 / 5 }
const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)

/** Width / height of the part of the recording that is used */
export function sourceAspect(project: VideoProject): number {
  const { screen, crop } = project
  const a = (screen.width * crop.width) / (screen.height * crop.height)
  return Number.isFinite(a) && a > 0 ? a : 16 / 9
}

/** Size of the finished video for a height such as 1080; even numbers */
export function outputSize(project: VideoProject, height: number): { width: number; height: number } {
  const { aspect } = project.style
  const h = even(height)
  return { width: even(h * (aspect === 'source' ? sourceAspect(project) : ratios[aspect])), height: h }
}
