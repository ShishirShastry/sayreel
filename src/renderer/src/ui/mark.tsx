/** The app's own mark, same drawing as build/icon.svg without the frame */
export const Mark = ({ size = 24 }: { size?: number }) => (
  <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" style={{ flex: 'none' }}>
    <rect x="1" y="1" width="30" height="30" rx="7.500" fill="#c8371f" />
    <g fill="#fff7ef">
      <rect x="5.200" y="13" width="2.800" height="6" rx="1.400" /><rect x="10" y="8.500" width="2.800" height="15" rx="1.400" />
      <circle cx="16" cy="16" r="2.200" />
      <rect x="19.200" y="8.500" width="2.800" height="15" rx="1.400" /><rect x="24" y="13" width="2.800" height="6" rx="1.400" />
    </g>
  </svg>
)
