/** The app's own mark, same drawing as build/icon.svg: a recording disc whose slots are a voice */
export const Mark = ({ size = 24 }: { size?: number }) => (
  <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" style={{ flex: 'none' }}>
    <rect width="32" height="32" rx="7.500" fill="#c8371f" />
    <circle cx="16" cy="16" r="11" fill="#fff9f2" />
    <g fill="#c8371f"><rect x="9.600" y="13" width="2.900" height="6" rx="1.450" /><rect x="14.550" y="9.600" width="2.900" height="12.800" rx="1.450" /><rect x="19.500" y="13" width="2.900" height="6" rx="1.450" /></g>
  </svg>
)
