import { memo, useEffect, useMemo, useRef, type PointerEvent } from 'react'
import { mediaUrl } from '@shared/api'
import type { Meeting } from '@shared/types'
import { Button, Switch, time } from '@/ui'
import { edits, markAt, segmentAt, silences, speakerKeys, type Draft } from './logic'
import { Icon, typing } from './parts'
import { player, rates, say, usePlayer } from './state'
import { inkOf } from './transcript'

/** Who spoke when: one row for each person, drawn as a single path each. */
const Lanes = memo(function Lanes({ meeting, duration }: { meeting: Meeting; duration: number }) {
  const keys = speakerKeys(meeting).filter((k) => meeting.transcript.segments.some((s) => s.speaker === k))
  const h = 24 / Math.max(1, keys.length)
  return (
    <svg viewBox="0 0 1000 24" preserveAspectRatio="none" aria-hidden="true">
      {keys.map((k, i) => (
        <path key={k} style={{ fill: inkOf(k, keys) }} d={meeting.transcript.segments.filter((s) => s.speaker === k)
          .map((s) => `M${((s.start / duration) * 1000).toFixed(1)} ${i * h + h * 0.15}h${Math.max(1.2, ((s.end - s.start) / duration) * 1000).toFixed(1)}v${h * 0.7}H${((s.start / duration) * 1000).toFixed(1)}Z`).join('')} />
      ))}
    </svg>
  )
})

function Timeline({ meeting, duration }: { meeting: Meeting; duration: number }) {
  const t = usePlayer((s) => Math.round(s.t * 5) / 5)
  const drag = (e: PointerEvent<HTMLDivElement>): void => {
    if (!(e.buttons & 1)) return
    const box = e.currentTarget.getBoundingClientRect()
    player.seek(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * duration, true)
  }
  const at = `${Math.min(100, (t / duration) * 100)}%`
  return (
    <div
      className="mt-timeline" role="slider" tabIndex={0} aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(t)} aria-valuetext={`${time(t)} of ${time(duration)}`}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag(e) }} onPointerMove={drag}
      onKeyDown={(e) => { if (e.key === 'Home' || e.key === 'End') player.seek(e.key === 'Home' ? 0 : duration, true) }}
    >
      <Lanes meeting={meeting} duration={duration} />
      {meeting.highlights.filter((h) => h.start < duration).map((h) => <b key={h.id} style={{ left: `${(h.start / duration) * 100}%`, width: `${((Math.min(h.end, duration) - h.start) / duration) * 100}%` }} />)}
      <i style={{ left: at }} />
    </div>
  )
}

const Clock = ({ duration }: { duration: number }) => {
  const t = usePlayer((s) => Math.floor(s.t))
  return <span className="mt-clock">{time(t)} <small>/ {time(duration)}</small></span>
}

export function PlayerBar({ draft, meeting }: { draft: Draft; meeting: Meeting }) {
  const media = useRef<HTMLAudioElement>(null)
  const { playing, rate, skip, available } = usePlayerControls()
  const file = meeting.audioFile ?? meeting.videoFile
  const { segments } = meeting.transcript
  const duration = Math.max(meeting.duration, segments.at(-1)?.end ?? 0, 1)
  const latest = useRef(segments)
  latest.current = segments
  const gaps = useMemo(() => silences(segments, duration), [segments, duration])
  useEffect(() => player.silences(gaps), [gaps])
  useEffect(() => {
    player.attach(media.current)
    return () => player.attach(null)
  }, [])
  useEffect(() => {
    if (!playing) return
    let frame = requestAnimationFrame(function loop() {
      player.tick()
      frame = requestAnimationFrame(loop)
    })
    return () => cancelAnimationFrame(frame)
  }, [playing])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return
      const onButton = e.target instanceof Element && e.target.matches('button, [type=checkbox], [popover] *, dialog *')
      const { t } = usePlayer.getState()
      if (e.key === ' ' && !onButton) player.toggle()
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (e.target instanceof Element && e.target.closest('[role=tablist]')) return
        const d = e.key === 'ArrowLeft' ? -1 : 1
        if (!e.shiftKey) player.by(5 * d)
        else {
          const list = latest.current
          const i = segmentAt(list, t + 0.01)
          // Back goes to the start of this sentence first, then to the one before.
          const to = d > 0 ? list[i + 1] : t - (list[i]?.start ?? 0) > 1.5 ? list[i] : list[i - 1]
          if (to) player.seek(to.start, true)
        }
      } else if (e.key === '[') player.faster(-1)
      else if (e.key === ']') player.faster(1)
      else if (e.key.toLowerCase() === 'm' && !e.repeat && usePlayer.getState().available) {
        const mark = markAt(t)
        edits.highlight(draft, mark)
        say({ text: `Marked ${time(t)}.`, action: { label: 'Undo', run: () => edits.removeHighlight(draft, mark.id) } })
      } else return
      e.preventDefault()
    }
    // After a click with the mouse a button lets go of the keyboard, so that space plays instead of pressing it again.
    const release = (e: MouseEvent): void => {
      const button = e.detail > 0 && e.target instanceof Element ? e.target.closest('.mt-detail button:not([role=tab], [aria-haspopup])') : null
      if (button && button === document.activeElement) (button as HTMLElement).blur()
    }
    window.addEventListener('keydown', key)
    window.addEventListener('click', release)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('click', release)
    }
  }, [draft])

  return (
    <footer className="mt-player" aria-label="Player">
      <audio
        ref={media} preload="metadata" src={file && mediaUrl('meetings', meeting.id, file)}
        onLoadedMetadata={() => {
          usePlayer.setState({ available: true })
          const { t } = usePlayer.getState()
          if (t && media.current) media.current.currentTime = t
        }}
        onError={() => usePlayer.setState({ available: false, playing: false })}
        onPlay={() => usePlayer.setState({ playing: true })}
        onPause={() => usePlayer.setState({ playing: false, clip: null })}
        onSeeked={() => player.tick()}
      />
      <Button kind="primary" icon className="mt-play" disabled={!available} aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause (space)' : 'Play (space)'} onClick={player.toggle}><Icon name={playing ? 'pause' : 'play'} solid={!playing} /></Button>
      <Button kind="quiet" icon disabled={!available} aria-label="Back 5 seconds" title="Back 5 seconds (left arrow)" onClick={() => player.by(-5)}><Icon name="back5" /></Button>
      <Button kind="quiet" icon disabled={!available} aria-label="Forward 5 seconds" title="Forward 5 seconds (right arrow)" onClick={() => player.by(5)}><Icon name="on5" /></Button>
      <Clock duration={duration} />
      <Timeline meeting={meeting} duration={duration} />
      {file ? (
        <>
          <select className="mt-select" aria-label="Speed" title="Speed ( [ and ] )" value={rate} onChange={(e) => player.rate(Number(e.target.value))}>
            {rates.map((r) => <option key={r} value={r}>{r}x</option>)}
          </select>
          <label className="mt-skip"><Switch checked={skip} label="Skip silence" onChange={(v) => usePlayer.setState({ skip: v })} />Skip silence</label>
        </>
      ) : <span className="hint">The audio was not kept.</span>}
    </footer>
  )
}

function usePlayerControls(): { playing: boolean; rate: number; skip: boolean; available: boolean } {
  return {
    playing: usePlayer((s) => s.playing),
    rate: usePlayer((s) => s.rate),
    skip: usePlayer((s) => s.skip),
    available: usePlayer((s) => s.available)
  }
}
