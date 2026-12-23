import { useEffect } from 'react'
import { on } from '@/lib/api'
import { go, useRoute } from '@/lib/route'
import Dictation from '@/pages/dictation'
import Editor from '@/pages/editor'
import Home from '@/pages/home'
import Meetings from '@/pages/meetings'
import Recorder from '@/pages/recorder'
import Settings from '@/pages/settings'

const pages = { home: Home, dictation: Dictation, meetings: Meetings, recorder: Recorder, editor: Editor, settings: Settings }

export default function Main() {
  const { route } = useRoute()
  useEffect(() => on('app:navigate', go), [])
  const [page, id] = route.split('/')
  const Page = pages[page as keyof typeof pages] ?? Home
  return (
    <div className="shell">
      <nav className="sidebar">
        {(['home', 'meetings', 'dictation', 'recorder', 'settings'] as const).map((p) => (
          <button key={p} className={page === p ? 'nav active' : 'nav'} onClick={() => go(p)}>{p}</button>
        ))}
      </nav>
      <main className="page"><Page id={id} /></main>
    </div>
  )
}
