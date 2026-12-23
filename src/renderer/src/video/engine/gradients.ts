/** A soft light on top of the base gradient. All numbers are 0..1 of the picture. */
export interface Glow {
  x: number
  y: number
  rx: number
  ry: number
  color: [number, number, number]
  alpha: number
}
export interface Gradient {
  id: string
  name: string
  /** For swatches; looks the same as in the video */
  css: string
  stops: [number, string][]
  /** Degrees, as in CSS */
  angle: number
  glows: Glow[]
}

type GlowTuple = [x: number, y: number, rx: number, ry: number, hex: string, alpha: number]
const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]

function make(id: string, name: string, angle: number, stops: [number, string][], glowList: GlowTuple[]): Gradient {
  const glows = glowList.map(([x, y, rx, ry, hex, alpha]): Glow => ({ x, y, rx, ry, color: rgb(hex), alpha }))
  const pct = (n: number): string => `${Math.round(n * 1000) / 10}%`
  const layers = glows
    .map((g) => {
      const c = g.color.join(' ')
      return `radial-gradient(${pct(g.rx)} ${pct(g.ry)} at ${pct(g.x)} ${pct(g.y)}, rgb(${c} / ${g.alpha}), rgb(${c} / ${g.alpha * 0.45}) 45%, rgb(${c} / 0))`
    })
    .reverse()
  layers.push(`linear-gradient(${angle}deg, ${stops.map(([at, c]) => `${c} ${pct(at)}`).join(', ')})`)
  return { id, name, css: layers.join(', '), stops, angle, glows }
}

export const gradients: Gradient[] = [
  make('dusk', 'Dusk', 140, [[0, '#2b2a5e'], [0.5, '#6d4a94'], [1, '#e58a7b']], [[0.12, 0.1, 0.6, 0.7, '#3f5bd0', 0.7], [0.92, 0.95, 0.6, 0.6, '#ffc38f', 0.7]]),
  make('lagoon', 'Lagoon', 150, [[0, '#0c4a6e'], [0.55, '#1590a0'], [1, '#8fdcc0']], [[0.85, 0.1, 0.55, 0.6, '#4cc3f0', 0.55], [0.1, 0.95, 0.6, 0.6, '#0b5f8a', 0.6]]),
  make('peach', 'Peach', 135, [[0, '#ffd9b8'], [0.5, '#ffb199'], [1, '#f58ea8']], [[0.15, 0.15, 0.5, 0.6, '#fff0d8', 0.8], [0.9, 0.3, 0.45, 0.6, '#ff9fc4', 0.5]]),
  make('nightfall', 'Nightfall', 160, [[0, '#10131f'], [0.6, '#1c2340'], [1, '#2d3768']], [[0.8, 0.95, 0.6, 0.55, '#4f63c9', 0.55], [0.15, 0.05, 0.45, 0.5, '#25406b', 0.6]]),
  make('orchid', 'Orchid', 125, [[0, '#5b2a86'], [0.5, '#a044a8'], [1, '#f08fc0']], [[0.1, 0.85, 0.55, 0.6, '#4336b0', 0.65], [0.85, 0.12, 0.5, 0.55, '#ffb2c9', 0.6]]),
  make('meadow', 'Meadow', 145, [[0, '#17624f'], [0.5, '#4fa36b'], [1, '#d3e08a']], [[0.1, 0.1, 0.55, 0.6, '#0f7c80', 0.6], [0.95, 0.8, 0.5, 0.6, '#f4eda4', 0.55]]),
  make('glacier', 'Glacier', 160, [[0, '#dbeafb'], [0.55, '#b3cdf0'], [1, '#93a9e2']], [[0.2, 0.1, 0.55, 0.6, '#ffffff', 0.7], [0.9, 0.9, 0.55, 0.55, '#b9a5ee', 0.5]]),
  make('ember', 'Ember', 130, [[0, '#4a1530'], [0.5, '#b8383a'], [1, '#f7a04b']], [[0.08, 0.15, 0.5, 0.6, '#6b1d5c', 0.65], [0.9, 0.9, 0.5, 0.55, '#ffcf6e', 0.6]]),
  make('linen', 'Linen', 150, [[0, '#f6f1e9'], [0.6, '#e9dfd1'], [1, '#d8c8b6']], [[0.2, 0.1, 0.6, 0.6, '#ffffff', 0.7], [0.95, 0.85, 0.5, 0.5, '#e3c1a6', 0.45]]),
  make('tide', 'Tide', 135, [[0, '#1d3fbb'], [0.5, '#3f7df0'], [1, '#8fd0ff']], [[0.1, 0.9, 0.55, 0.6, '#4a2fc4', 0.65], [0.9, 0.1, 0.5, 0.55, '#b5efff', 0.6]]),
  make('rosewood', 'Rosewood', 155, [[0, '#2c1a24'], [0.55, '#5e3344'], [1, '#a8685f']], [[0.9, 0.1, 0.5, 0.55, '#7a3f63', 0.55], [0.15, 0.95, 0.55, 0.5, '#d3936f', 0.45]]),
  make('spring', 'Spring', 130, [[0, '#cbf3dd'], [0.5, '#a9e2ea'], [1, '#c7c5fa']], [[0.1, 0.1, 0.5, 0.6, '#f7fbd2', 0.7], [0.9, 0.9, 0.5, 0.55, '#f3c3ee', 0.6]]),
  make('graphite', 'Graphite', 145, [[0, '#1a1c20'], [0.55, '#33373e'], [1, '#5c626d']], [[0.85, 0.1, 0.55, 0.55, '#7b8494', 0.4], [0.1, 0.9, 0.5, 0.5, '#0e1013', 0.5]])
]
