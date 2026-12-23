import { lazy, Suspense, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import './ui/theme'
import './ui/theme.css'

// Each window is a file in ./windows with a default export; ?window=<name> chooses it.
const windows = import.meta.glob<{ default: ComponentType }>('./windows/*.tsx')
const name = new URLSearchParams(location.search).get('window') ?? 'main'
document.documentElement.dataset.window = name
const Window = lazy(windows[`./windows/${name}.tsx`] ?? windows['./windows/main.tsx'])

createRoot(document.getElementById('root')!).render(
  <Suspense>
    <Window />
  </Suspense>
)
