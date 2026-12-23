import { useEffect, useState } from 'react'
import { Button, Row } from '@/ui'
import { Mark } from '@/ui/mark'
import { go } from '@/lib/route'
import { useApp } from './state'

interface Part { name: string; version?: string; license: string; text: number }

export function About() {
  const info = useApp((s) => s.info)
  const [data, setData] = useState<{ parts: Part[]; texts: string[] }>()
  // Large, so it is read only here
  useEffect(() => void import('./licences.json').then((m) => setData(m.default)), [])
  return (
    <>
      <div className="card about">
        <Mark size={56} />
        <div>
          <h2>Sayreel {info?.version}</h2>
          <p className="hint">Free, and made to run on your own computer. Your recordings, notes and videos stay here. The only thing it fetches from the internet is the models you choose to download.</p>
        </div>
      </div>
      <div className="card"><Row title="First steps" hint="Go through permissions and models again."><Button onClick={() => go('setup')}>Start</Button></Row></div>
      <section>
        <h2>Parts made by others</h2>
        <p className="hint">Sayreel is built from these free parts. Thank you to the people who make them.</p>
        <div className="card licences">
          {data?.parts.map((p) => (
            <details key={`${p.name} ${p.version}`}>
              <summary><span>{p.name}</span><span className="hint">{p.version}</span><span className="hint">{p.license}</span></summary>
              <pre className="selectable">{data.texts[p.text] || 'No separate licence text comes with this part.'}</pre>
            </details>
          ))}
        </div>
      </section>
    </>
  )
}
