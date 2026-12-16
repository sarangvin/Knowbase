// `/?read=<Collection>`: a library collection, readable without an account.
//
// It is where a typed topic lands for somebody who has not signed in (the
// homepage writes it first, see tryApi.ts) and where reel links point. They
// read the first note, press "Next topic" to read on, and the first press asks
// them, once, to sign in so their progress is kept. Signing in copies this
// collection into their own vault with what they read marked as read
// (OnboardingBanner), and opens it on the next note.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { useVault } from '../../vault/vaultStore'
import { splitFrontmatter } from '../../vault/parse'
import { extractSection } from '../../vault/sections'
import { MarkdownView } from '../reader/MarkdownView'
import { ListenButton } from '../reader/ListenButton'
import type { Heat } from '../reader/remarkHeat'
import { DWELL_MS, holdPlace, unpictured } from '../reader/useNotePicture'
import { setPendingTopic } from './pendingTopic'
import { clearReadLink, markPreviewed, previewedTitles } from '../../deepLink'
import { pixel } from '../../pixel'
import { ArrowLeft, ArrowRight, Check, RabbitSolid, Star, X } from '../../ui/icons'
import '../automated-graph/dashboards.css'
import '../reader/noteview.css'
import './onboarding.css'

interface PathTopic {
  /** The library note, once written. Missing from answers cached before this
   *  was sent. */
  path?: string
  title: string
  needs: string[]
  brief: string | null
  /** Planned, still being written. */
  pending: boolean
}

interface Preview {
  space: string
  at: number
  /** Null when the note at `at` is still being written. */
  title: string | null
  content: string | null
  heat?: Heat[]
  topics: PathTopic[]
}

/** Shown once per browser: after that, "Next topic" just goes. */
const NUDGE_KEY = 'rabbithole.saveNudgeShown'
const POLL_MS = 4000

function nudgeShown(): boolean {
  try {
    return localStorage.getItem(NUDGE_KEY) === '1'
  } catch {
    return true
  }
}
function setNudgeShown(): void {
  try {
    localStorage.setItem(NUDGE_KEY, '1')
  } catch {
    // shown again next time; harmless
  }
}

/** Same sway as the Next Up path (Dashboards.tsx), so it reads as one route. */
function swayOf(i: number): number {
  return Math.round(Math.sin(i * 0.9) * 44)
}

export function LibraryPreview({ space, onLeave }: { space: string; onLeave: () => void }) {
  const loginWithGoogle = useVault((s) => s.loginWithGoogle)
  // Back where they left off: the notes read on an earlier visit are behind them.
  const [at, setAt] = useState(() => previewedTitles(space).length)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [failed, setFailed] = useState(false)
  const [overlay, setOverlay] = useState<'save' | 'end' | null>(null)
  // The note just finished, so its tick on the path can pulse once.
  const [justDone, setJustDone] = useState<string | null>(null)
  const read = useRef<string[]>(previewedTitles(space))
  // Notes already fetched, by position, so "Next topic" answers at once
  // (well under the ~400ms where a wait starts to feel like one).
  const cache = useRef(new Map<number, Promise<Preview>>())
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    const get = (n: number): Promise<Preview> => {
      const hit = cache.current.get(n)
      if (hit) return hit
      const req = fetch(`/api/vaults/library/preview?space=${encodeURIComponent(space)}&at=${n}`).then((r) => {
        if (!r.ok) throw new Error(String(r.status))
        return r.json() as Promise<Preview>
      })
      cache.current.set(n, req)
      req.catch(() => cache.current.delete(n))
      return req
    }
    const load = async () => {
      try {
        const p = await get(at)
        if (cancelled) return
        // A note still being written is not worth keeping: ask again next time.
        if (!p.title) cache.current.delete(at)
        // Resumed past the end (the collection was read to the end earlier):
        // start on its last note rather than on nothing.
        if (!p.title && at > 0 && at >= p.topics.length) {
          setAt(p.topics.length - 1)
          return
        }
        setPreview(p)
        if (at === 0) pixel('preview_view')
        // The next note, fetched while this one is read.
        if (p.title && at + 1 < p.topics.length && !p.topics[at + 1].pending) void get(at + 1).catch(() => {})
        // Still being written: look again shortly.
        if (!p.title) timer = window.setTimeout(() => void load(), POLL_MS)
      } catch {
        if (!cancelled) setFailed(true)
      }
    }
    void load()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [space, at])

  // A note nobody has had a picture looked for on yet: ask, once it has been
  // open a moment (backend/src/notes/picture.ts). The library keeps it. Then
  // the same for the next note, so its picture is there when they get to it.
  const asked = useRef(new Set<string>())
  useEffect(() => {
    if (!preview?.title) return
    let left = false
    const ask = async (note: Preview, ahead: boolean) => {
      const { title, content } = note
      if (!title || !content || asked.current.has(title) || !unpictured(content, splitFrontmatter(content).frontmatter)) return
      asked.current.add(title)
      const res = await fetch('/api/vaults/library/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ space, title }),
      })
      const found = ((await res.json()) as { content?: string | null }).content
      if (!found) {
        // Worth one more try when they do open it.
        if (ahead) asked.current.delete(title)
        return
      }
      const restore = scroller.current && holdPlace(scroller.current)
      // Whichever note is open by now, only the one it was asked for changes.
      setPreview((p) => (p?.title === title ? { ...p, content: found } : p))
      cache.current.forEach((req, n) =>
        cache.current.set(n, req.then((p) => (p.title === title ? { ...p, content: found } : p))),
      )
      if (restore) requestAnimationFrame(restore)
    }
    const timer = window.setTimeout(async () => {
      try {
        await ask(preview, false)
        // Already fetched for "Next topic", unless it is still being written.
        const next = left ? undefined : await cache.current.get(preview.at + 1)
        if (next && !left) await ask(next, true)
      } catch {
        // The notes are whole without them.
      }
    }, DWELL_MS)
    return () => {
      left = true
      window.clearTimeout(timer)
    }
  }, [preview, space])

  // Nothing to show (renamed collection, typo in a link): the normal landing.
  useEffect(() => {
    if (failed) {
      clearReadLink()
      onLeave()
    }
  }, [failed, onLeave])

  const remember = useCallback(() => {
    const title = preview?.title
    if (title && !read.current.includes(title)) read.current = [...read.current, title]
    markPreviewed(space, read.current)
  }, [preview, space])

  const signUp = () => {
    pixel('preview_signup_click')
    remember()
    setPendingTopic(space)
    clearReadLink()
    loginWithGoogle()
  }

  const advance = () => {
    setOverlay(null)
    setAt((n) => n + 1)
    scroller.current?.scrollTo({ top: 0 })
  }

  /** Back to a note already read, or ahead to one already written. */
  const goTo = (i: number, from: 'prev' | 'path') => {
    if (i === at || i < 0) return
    pixel(from === 'prev' ? 'preview_prev_click' : 'preview_path_click')
    setOverlay(null)
    setAt(i)
    scroller.current?.scrollTo({ top: 0 })
  }

  const nextTopic = () => {
    if (!preview?.title) return
    pixel('preview_next_click')
    remember()
    setJustDone(preview.title)
    if (at + 1 >= preview.topics.length) {
      pixel('preview_end_view')
      setOverlay('end')
      return
    }
    if (!nudgeShown()) {
      setNudgeShown()
      pixel('save_overlay_view')
      setOverlay('save')
      return
    }
    advance()
  }

  if (!preview) {
    return (
      <div className="onboarding">
        <div className="spinner" />
      </div>
    )
  }

  const topics = preview.topics
  const next = topics[at + 1]
  // The prose only: the reader's own sections (My Notes, Questions) are for
  // after they have a copy.
  const notes = preview.content
    ? (extractSection(preview.content, 'AI Notes')?.text ?? splitFrontmatter(preview.content).body)
    : null
  // Read by title, not by place: going back to note 1 leaves note 2 read.
  const isRead = (t: PathTopic, i: number) => i !== at && (i < at || read.current.includes(t.title))
  const steps = topics.map((t, i) => ({
    title: t.title,
    state: isRead(t, i) ? ('done' as const) : i === at ? ('current' as const) : ('locked' as const),
    open: i !== at && !t.pending,
    meta:
      isRead(t, i)
        ? 'Read'
        : i === at
          ? 'Reading now'
          : t.pending
            ? 'Being written'
            : (t.brief ?? (t.needs.length ? `After ${t.needs.join(', ')}` : 'Up next')),
  }))

  return (
    <div className="preview-page">
      <header className="preview-top">
        <RabbitSolid width={22} height={22} />
        <span className="preview-top-name">Rabbithole · {preview.space}</span>
        <span className="preview-top-count">
          {Math.min(at + 1, topics.length)} of {topics.length}
        </span>
        <button className="preview-top-signin" onClick={signUp}>
          Sign in
        </button>
      </header>
      <div className="note-scroll preview-scroll" ref={scroller}>
        <div className="note-container">
          {preview.title && notes != null ? (
            <div className="preview-note" key={at}>
              <h1 className="note-title preview-note-title">{preview.title}</h1>
              {topics[at]?.path && (
                <div className="preview-listen">
                  <ListenButton path={topics[at].path} next={() => next?.path} />
                </div>
              )}
              <MarkdownView content={notes} heat={preview.heat} />
              <div className="preview-next">
                <div className="preview-next-row">
                  {at > 0 && (
                    <button className="ob-btn preview-prev-btn" onClick={() => goTo(at - 1, 'prev')} aria-label="Previous topic">
                      <ArrowLeft /> Previous
                    </button>
                  )}
                  <button className="ob-btn primary preview-next-btn" onClick={nextTopic}>
                    Next topic{' '}
                    <span className="xf" aria-hidden="true">
                      <ArrowRight className="xf-a" />
                      <ArrowRight className="xf-b" />
                    </span>
                  </button>
                </div>
                {next && <span className="preview-next-title">Up next: {next.title}</span>}
              </div>
            </div>
          ) : (
            <div className="preview-writing">
              <div className="spinner" />
              <h1 className="note-title">{topics[at]?.title ?? 'Your next note'}</h1>
              <p>This note is still being written. It will open here on its own in a moment.</p>
              {at > 0 && (
                <button className="ob-btn preview-prev-btn" onClick={() => goTo(at - 1, 'prev')}>
                  <ArrowLeft /> Previous
                </button>
              )}
            </div>
          )}

          <div className="dv preview-path">
            <ol className="lp">
              {steps.map((st, i) => (
                <li
                  key={st.title}
                  className={`lp-step is-${st.state}${st.open ? ' is-open' : ''}${st.state === 'done' && st.title === justDone ? ' is-just-done' : ''}`}
                  style={{ '--sway': `${swayOf(i)}px`, '--i': i } as CSSProperties}
                  {...(st.open && {
                    role: 'button',
                    tabIndex: 0,
                    onClick: () => goTo(i, 'path'),
                    onKeyDown: (e: KeyboardEvent) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        goTo(i, 'path')
                      }
                    },
                  })}
                >
                  <div className="lp-node-wrap">
                    {st.state === 'current' && <span className="lp-bubble">Now</span>}
                    <span className="lp-node" aria-label={`${st.title} (${st.meta})`}>
                      {st.state === 'done' ? (
                        <Check width={26} height={26} strokeWidth={3} />
                      ) : st.state === 'current' ? (
                        <Star width={30} height={30} fill="currentColor" strokeWidth={1.5} />
                      ) : (
                        <span className="preview-node-n">{i + 1}</span>
                      )}
                    </span>
                  </div>
                  <div className="lp-label">
                    <span className="lp-title">{st.title}</span>
                    <div className="lp-meta">{st.meta}</div>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <div className="preview-cta">
            <p className="preview-cta-line">
              Sign in to save your progress, keep a daily streak and get flashcards on what you read.
            </p>
            <button className="ob-btn primary" onClick={signUp}>
              <ArrowRight /> Sign in with Google
            </button>
            <button
              className="ob-linklike"
              onClick={() => {
                clearReadLink()
                onLeave()
              }}
            >
              or pick your own topic
            </button>
          </div>
        </div>
      </div>

      {overlay && (
        <div className="save-overlay" role="dialog" aria-modal="true" aria-labelledby="save-overlay-title">
          <div className="save-card">
            {overlay === 'save' && (
              <button className="save-close" aria-label="Keep reading without saving" onClick={() => {
                pixel('save_overlay_dismiss')
                advance()
              }}>
                <X width={18} height={18} />
              </button>
            )}
            <div className="save-badge">
              <Check width={22} height={22} strokeWidth={3} />
            </div>
            <h2 id="save-overlay-title" className="save-title">
              {overlay === 'save' ? 'Save your progress' : `Want to read more on ${preview.space}?`}
            </h2>
            <p className="save-text">
              {overlay === 'save'
                ? `You've finished ${read.current.length === 1 ? 'your first topic' : `${read.current.length} topics`}. Sign in with Google to keep your place, start a daily streak and get flashcards on what you read.`
                : 'Sign up with Google, free, and Rabbithole will write your next topics, built on what you have read so far.'}
            </p>
            <button
              className="ob-btn primary save-signin"
              onClick={() => {
                pixel('save_overlay_signin')
                signUp()
              }}
              autoFocus
            >
              <ArrowRight /> {overlay === 'end' ? 'Sign up with Google' : 'Sign in with Google'}
            </button>
            {overlay === 'save' ? (
              <button className="ob-linklike" onClick={() => {
                pixel('save_overlay_dismiss')
                advance()
              }}>
                Keep reading without saving
              </button>
            ) : (
              <button className="ob-linklike" onClick={() => setOverlay(null)}>
                Not now
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
