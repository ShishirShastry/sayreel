import type { MarkKind } from './edit'

/** Same grid and line as the icons in ui/. Only these tools use them. */
const shapes: Record<MarkKind | 'move', string> = {
  move: 'M6 4.500l12.500 7-5.500 1.500-2.800 5.500z',
  arrow: 'M5.500 18.500l13-13M10 5.500h8.500V14',
  line: 'M5.500 18.500l13-13',
  box: 'M4.500 6h15v12h-15z',
  pen: 'M4 16c3-9 6-11 7-8s-3 9 0 9 3-5 5-5 1 4 4 3',
  text: 'M6 7.500V5.500h12v2M12 5.500v13M9.500 18.500h5',
  step: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM10.500 9.800 12.500 8.500v7',
  highlight: 'M8 14.500 15.500 5l4 3.200L12 17.500zM8 14.500 7 18.500l5-1M4.500 20.500h15',
  blur: 'M12 4c3.500 4 5.500 6.700 5.500 9.700a5.500 5.500 0 0 1-11 0C6.500 10.700 8.500 8 12 4zM9.500 14a2.600 2.600 0 0 0 2.500 2.500'
}
export const ToolIcon = ({ name }: { name: MarkKind | 'move' }) => (
  <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={shapes[name]} /></svg>
)
