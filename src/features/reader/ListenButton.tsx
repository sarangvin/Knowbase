// "Listen", beside a note's Description: the note read out in the owner's
// voice. A note with no recording is queued when this is pressed, with the
// note after it, and recorded on the owner's laptops (backend/src/voice/): a
// quick version first, replaced by a better one soon after.
//
// One player for the whole app, kept outside React: the button sits inside
// rendered markdown, which is rebuilt whenever the note changes (its picture
// arriving, say), and that must not stop the sound.
import { useEffect } from 'react'
import { create } from 'zustand'
import { Pause, Sound } from '../../ui/icons'

type Voice =
  | { status: 'unavailable' | 'none' | 'queued' | 'failed' | 'full' }
  | { status: 'rendering'; minutes: number }
  | { status: 'ready'; url: string; seconds: number }

interface Store {
  voices: Record<string, Voice>
  /** The note in the player. */
  path: string | null
  playing: boolean
  at: number
  /** The last press did not reach the server, or the sound did not load. */
  failed: string | null
}

const useListen = create<Store>(() => ({ voices: {}, path: null, playing: false, at: 0, failed: null }))
const { setState, getState } = useListen

/** Short, because a first version takes well under a minute to make. */
const POLL_MS = 6_000

/** The play being logged (backend/src/voice/log.ts): started when a note is
 *  put in the player, and reported again as it pauses, ends or is left. */
let play: { id: string; path: string; sent: number; ended?: boolean } | null = null
function report(): void {
  if (!play || !audio) return
  const seconds = audio.ended ? Math.ceil(audio.duration || 0) : Math.floor(audio.currentTime)
  if (seconds <= play.sent) return
  play.sent = seconds
  // A Blob, because a bare string is sent as text and the server reads JSON.
  const body = new Blob([JSON.stringify({ id: play.id, path: play.path, seconds })], { type: 'application/json' })
  navigator.sendBeacon('/api/voice/play', body)
}
window.addEventListener('pagehide', report)
// A phone may drop a page it has put in the background without a word.
document.addEventListener('visibilitychange', () => document.hidden && report())

let audio: HTMLAudioElement | null = null
function player(): HTMLAudioElement {
  if (audio) return audio
  const a = new Audio()
  a.preload = 'auto'
  a.addEventListener('play', () => {
    if (play?.ended) play = { id: crypto.randomUUID(), path: play.path, sent: -1 }
    // Now, not only when it stops: the recording is not replaced meanwhile.
    report()
    setState({ playing: true })
  })
  a.addEventListener('pause', () => {
    report()
    setState({ playing: false })
  })
  a.addEventListener('ended', () => {
    report()
    if (play) play.ended = true
    setState({ playing: false, at: 0 })
  })
  a.addEventListener('timeupdate', () => setState({ at: a.ended ? 0 : Math.floor(a.currentTime) }))
  a.addEventListener('error', () => {
    const { path } = getState()
    setState({ playing: false, failed: path })
    // On a page left open for days it may have been replaced and deleted.
    // Pressing again plays the new one.
    if (path) void load(path)
  })
  return (audio = a)
}

const setVoice = (path: string, v: Voice) => setState((s) => ({ voices: { ...s.voices, [path]: v } }))

async function load(path: string): Promise<void> {
  try {
    const res = await fetch(`/api/voice?path=${encodeURIComponent(path)}`)
    if (res.ok) setVoice(path, (await res.json()) as Voice)
  } catch {
    // No button until the next visit; the note reads fine without it.
  }
}

function toggle(path: string, url: string): void {
  const a = player()
  if (getState().path === path && getState().failed !== path) {
    if (a.paused) void a.play().catch(() => {})
    else a.pause()
    return
  }
  report()
  a.src = url
  play = { id: crypto.randomUUID(), path, sent: -1 }
  setState({ path, at: 0, failed: null })
  void a.play().catch(() => {})
}

async function ask(path: string, next: string | undefined): Promise<void> {
  setState({ failed: null })
  try {
    const res = await fetch('/api/voice', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, next }),
    })
    if (!res.ok) throw new Error(String(res.status))
    setVoice(path, (await res.json()) as Voice)
  } catch {
    setState({ failed: path })
  }
}

/** Playing this one: have the next ready too, once a visit. */
const ahead = new Set<string>()
function askAhead(path: string, next: string | undefined): void {
  if (!next || ahead.has(path)) return
  ahead.add(path)
  void fetch('/api/voice', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, next }),
  }).catch(() => ahead.delete(path))
}

/** How many buttons are on the page for each note. */
const mounted = new Map<string, number>()

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

const NOTES: Partial<Record<Voice['status'], string>> = {
  queued: 'In line to be recorded. Keep reading, or come back to it later.',
  failed: 'This one could not be recorded. Try again in a few hours.',
  full: 'No more recordings can be added right now. Try again later.',
}

export function ListenButton({ path, next }: { path: string; next: () => string | undefined }) {
  const voice = useListen((s) => s.voices[path])
  const playing = useListen((s) => s.path === path && s.playing)
  const at = useListen((s) => (s.path === path ? s.at : 0))
  const failed = useListen((s) => s.failed === path)
  const waiting = voice?.status === 'queued' || voice?.status === 'rendering'

  useEffect(() => {
    const v = getState().voices[path]
    // A finished recording stays; anything else may have changed since.
    if (v?.status !== 'ready') void load(path)
    // Leaving the note stops it. Looked at a moment later, because being
    // rebuilt in place (see the top) also unmounts this.
    mounted.set(path, (mounted.get(path) ?? 0) + 1)
    return () => {
      mounted.set(path, (mounted.get(path) ?? 1) - 1)
      setTimeout(() => {
        if (!mounted.get(path) && getState().path === path) {
          player().pause()
          setState({ path: null, at: 0 })
        }
      }, 100)
    }
  }, [path])

  useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(path)
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [waiting, path])

  if (!voice || voice.status === 'unavailable') return null
  const ready = voice.status === 'ready' ? voice : null
  const note = failed
    ? ready
      ? 'The recording did not load. Press to try again.'
      : 'That did not go through. Press to try again.'
    : voice.status === 'rendering'
      ? `Being recorded now, about ${voice.minutes} min left. Keep reading.`
      : NOTES[voice.status]
  // Asked for or not, pressing again is harmless and nudges the queue.
  const press = () => {
    if (!ready) return void ask(path, next())
    toggle(path, ready.url)
    askAhead(path, next())
  }
  const label = ready
    ? playing || at > 0
      ? `${clock(at)} / ${clock(ready.seconds)}`
      : `Listen · ${clock(ready.seconds)}`
    : voice.status === 'rendering'
      ? 'Recording'
      : voice.status === 'queued'
        ? 'Queued'
        : 'Listen'
  return (
    <span className="listen">
      <button
        type="button"
        className={'listen-btn' + (waiting ? ' is-waiting' : '')}
        onClick={press}
        aria-label={playing ? 'Pause' : 'Listen to this note'}
      >
        {playing ? <Pause width={17} height={17} /> : <Sound width={17} height={17} />}
        {label}
      </button>
      <span className="listen-note" role="status">
        {note}
      </span>
    </span>
  )
}
