// The homepage for someone who has not signed up.
//
// The old landing was a single card asking "What do you want to learn?" —
// fine for someone who already knew what Rabbithole was, and nothing for
// anyone arriving from a reel who did not. This walks a visitor through why,
// the way Duolingo's homepage does: the promise and a way in at the top, then
// how it works, then one reason at a time with a picture of the real thing,
// then the objections answered, then the way in again.
//
// Conversion choices, each deliberate:
//   - The way in is always one tap away: in the hero, in a sticky header,
//     in a bar pinned to the bottom of a phone once the hero scrolls away,
//     and at the end.
//   - "Read a note first" goes to a real library note with no account — the
//     cheapest possible first step for someone not yet convinced.
//   - The topic strip is the real library, and every chip opens that
//     collection's free preview: proof that the thing works, on subjects the
//     visitor can recognise.
//   - Numbers are real (the library's own counts, fetched live). No invented
//     user counts or testimonials.
//
// The sign-up mechanics (topic carried across Google sign-in, funnel pixels)
// stay in Onboarding.tsx and come in as props.
import { useEffect, useMemo, useRef, useState } from 'react'
import { pickShowcase, type Showcase } from './showcase'
import { HeroScene } from './HeroScene'
import { fetchLibrarySpaces, type LibrarySpace } from './onboardingApi'
import { pixel } from '../../pixel'
import { homePressed, homeWentOn, useHomeVisit } from './homeVisit'
import { ArrowRight, Check, Eye, Flame, Highlighter, RabbitSolid, RotateCw, Snowflake, Sparkles, X } from '../../ui/icons'
import './landing.css'

interface Props {
  topic: string
  setTopic: (t: string) => void
  examples: string
  busy: boolean
  error: string | null
  onStart: (topic?: string) => void
  onLogIn: () => void
}

/** A library collection's free preview: readable without an account. */
function previewHref(space: string): string {
  return `/?read=${encodeURIComponent(space)}&ref=home`
}

function openedPreview(from: 'landing_preview_click' | 'landing_chip_click') {
  pixel(from)
  homeWentOn()
}

/** Fade sections in as they arrive. Off for anyone who asked for less motion. */
function useReveal(root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current
    if (!el) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.querySelectorAll('.hp-reveal').forEach((i) => i.classList.add('is-in'))
      return
    }
    // Measured on scroll rather than with an IntersectionObserver: the items
    // start clipped by their mask, which the observer counts as off screen,
    // and it only ever sees the nodes present when it was set up. This looks
    // up whatever is on the page each time, so nothing can stay hidden.
    let frame = 0
    const check = () => {
      frame = 0
      const fold = el.clientHeight * 0.92
      const top = el.getBoundingClientRect().top
      el.querySelectorAll('.hp-reveal:not(.is-in)').forEach((i) => {
        if (i.getBoundingClientRect().top - top < fold) i.classList.add('is-in')
      })
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(check)
    }
    check()
    el.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      cancelAnimationFrame(frame)
    }
  }, [root])
}

/** "How it works", one step lit at a time as the page scrolls through it.
 *  Stacked (phones): the card nearest the middle of the screen. Side by side
 *  (wider screens): in order, by how far the section has scrolled past.
 *  Classes are set on the elements directly, not through React: a re-render
 *  would replace the class list and drop the reveal's is-in with it. */
function useActiveStep(root: React.RefObject<HTMLElement | null>, list: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current
    const ul = list.current
    if (!el || !ul) return
    let frame = 0
    const setActive = (n: number) => {
      ul.classList.toggle('is-live', n >= 0)
      ;[...ul.children].forEach((c, i) => c.classList.toggle('is-active', i === n))
    }
    const measure = () => {
      frame = 0
      const view = el.getBoundingClientRect()
      const mid = view.top + view.height * 0.5
      const cards = [...ul.children].map((c) => c.getBoundingClientRect())
      if (!cards.length) return
      const box = ul.getBoundingClientRect()
      // Nothing lit until the section is on screen, and again once it has gone.
      if (box.bottom < view.top + view.height * 0.15 || box.top > view.top + view.height * 0.85) {
        setActive(-1)
        return
      }
      const stacked = cards[cards.length - 1].top - cards[0].top > 8
      if (stacked) {
        let best = 0
        cards.forEach((r, i) => {
          if (Math.abs(r.top + r.height / 2 - mid) < Math.abs(cards[best].top + cards[best].height / 2 - mid)) best = i
        })
        setActive(best)
      } else {
        // From the row's top at 80% of the screen to its bottom at 35%.
        const start = view.top + view.height * 0.8
        const end = view.top + view.height * 0.35
        const p = (start - box.top) / (start - end + box.height)
        setActive(Math.min(cards.length - 1, Math.max(0, Math.floor(p * cards.length))))
      }
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measure()
    el.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      cancelAnimationFrame(frame)
    }
  }, [root, list])
}

function StartForm({ p, where }: { p: Props; where: 'hero' | 'end' }) {
  // The button is never greyed out: a call to action that looks switched off
  // loses the people who would have tapped it. Tapped with nothing typed, it
  // puts the cursor in the box and says what to do.
  const [nudge, setNudge] = useState(false)
  return (
    <form
      className={'hp-start' + (nudge ? ' is-nudged' : '')}
      onSubmit={(e) => {
        e.preventDefault()
        if (!p.topic.trim()) {
          setNudge(true)
          homePressed('home_start_empty')
          document.getElementById(`hp-topic-${where}`)?.focus()
          return
        }
        if (where === 'end') pixel('landing_cta_end')
        // The button grows into the writing screen (Onboarding.start runs
        // the swap as a view transition; TryWriting's stage has this name).
        const btn = e.currentTarget.querySelector<HTMLElement>('.hp-btn-primary')
        if (btn) btn.style.viewTransitionName = 'try-start'
        p.onStart()
      }}
    >
      <label className="hp-visually-hidden" htmlFor={`hp-topic-${where}`}>
        What do you want to learn?
      </label>
      <input
        id={`hp-topic-${where}`}
        className="hp-input"
        placeholder={p.examples}
        value={p.topic}
        onChange={(e) => {
          p.setTopic(e.target.value)
          setNudge(false)
        }}
        disabled={p.busy}
        autoComplete="off"
        enterKeyHint="go"
      />
      <button className="hp-btn hp-btn-primary" type="submit" disabled={p.busy}>
        {p.busy ? <span className="spinner" /> : null} Start learning, free <ArrowRight />
      </button>
      {nudge && <p className="hp-nudge">Type anything you are curious about, like the examples in the box.</p>}
    </form>
  )
}

// ── the pictures: the real app's pieces, drawn small ───────────────────────

/** "Example" above each picture, so it reads as a sample of the app rather
 *  than as more text to read. */
function Example({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="hp-example">
      <span className="hp-example-tag"><Eye width={13} height={13} /> {label}</span>
      {children}
    </div>
  )
}

function RecallMock({ s }: { s: Showcase }) {
  const [flipped, setFlipped] = useState(false)
  const [picked, setPicked] = useState<number | null>(null)
  useEffect(() => {
    setFlipped(false)
    setPicked(null)
  }, [s])
  const answered = picked !== null
  return (
    <div className="hp-recall">
      <button
        type="button"
        className={`hp-flip ${flipped ? 'is-flipped' : ''}`}
        onClick={() => {
          setFlipped((f) => !f)
          homePressed('home_try_cards')
        }}
        aria-label={flipped ? `Answer: ${s.card.back}. Tap to flip back.` : `Flashcard: ${s.card.front}. Tap to flip.`}
      >
        <span className="hp-flip-inner">
          <span className="hp-card hp-flip-face">
            <span className="hp-flip-tag">Flashcard</span>
            <strong>{s.card.front}</strong>
            <span className="hp-flip-hint">Tap to flip</span>
          </span>
          <span className="hp-card hp-flip-face hp-flip-back">
            <span className="hp-flip-tag">Answer</span>
            {s.card.back}
            <span className="hp-flip-hint">Tap to flip back</span>
          </span>
        </span>
      </button>
      <div className="hp-card hp-quiz">
        <div className="hp-quiz-q">{s.quiz.q}</div>
        {s.quiz.options.map((o, i) => {
          const state = !answered ? '' : i === s.quiz.right ? 'is-right' : i === picked ? 'is-wrong' : 'is-dim'
          return (
            <button key={o} type="button" className={`hp-quiz-opt ${state}`} disabled={answered} onClick={() => {
              setPicked(i)
              homePressed('home_try_cards')
            }}>
              {o}
              {answered && i === s.quiz.right && <Check width={14} height={14} />}
              {answered && i === picked && i !== s.quiz.right && <X width={14} height={14} />}
            </button>
          )
        })}
        <div className="hp-quiz-foot" aria-live="polite">
          {!answered ? (
            <span className="hp-muted">Pick an answer</span>
          ) : (
            <>
              <span className={picked === s.quiz.right ? 'hp-good' : 'hp-bad'}>
                {picked === s.quiz.right ? 'Correct!' : `Not quite: it’s “${s.quiz.options[s.quiz.right]}”.`}
              </span>
              <button type="button" className="hp-textbtn" onClick={() => setPicked(null)}>
                <RotateCw width={13} height={13} /> Try again
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function StreakMock() {
  const days = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
  const state = ['done', 'done', 'done', 'frozen', 'done', 'done', 'today']
  return (
    <div className="hp-card hp-streak" aria-hidden="true">
      <div className="hp-streak-flame">
        <Flame width={44} height={44} />
      </div>
      <div className="hp-streak-num">17</div>
      <div className="hp-streak-label">day streak</div>
      <div className="hp-week">
        {days.map((d, i) => (
          <div key={i} className="hp-day">
            <span>{d}</span>
            <span className={`hp-dot is-${state[i]}`}>
              {state[i] === 'done' || state[i] === 'today' ? <Check width={12} height={12} /> : <Snowflake width={12} height={12} />}
            </span>
          </div>
        ))}
      </div>
      <div className="hp-streak-note">
        <Snowflake width={13} height={13} /> A freeze covered Thursday
      </div>
    </div>
  )
}

function DigMock({ s }: { s: Showcase }) {
  // idle: the word waits to be highlighted; writing: the note is being made; done.
  const [step, setStep] = useState<'idle' | 'writing' | 'done'>('idle')
  const wordRef = useRef<HTMLSpanElement>(null)
  useEffect(() => setStep('idle'), [s])
  useEffect(() => {
    if (step !== 'writing') return
    homePressed('home_try_highlight')
    const t = window.setTimeout(() => setStep('done'), 1300)
    return () => clearTimeout(t)
  }, [step])

  // "Highlight a word" invites people to drag across it like real text, not
  // only to tap it. A selection that touches the phrase counts as the
  // highlight; the browser's own selection is then cleared so it does not sit
  // on top of ours.
  useEffect(() => {
    let timer = 0
    const onChange = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        const sel = window.getSelection()
        const word = wordRef.current
        if (!sel || sel.isCollapsed || !word || sel.rangeCount === 0) return
        if (!sel.getRangeAt(0).intersectsNode(word)) return
        sel.removeAllRanges()
        // Already lit (a double-click selects it after the first click lit
        // it): only clear the selection.
        if (step === 'idle') setStep('writing')
      }, step === 'idle' ? 350 : 0)
    }
    document.addEventListener('selectionchange', onChange)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', onChange)
    }
  }, [step])

  const start = () => {
    if (step !== 'idle') return
    window.getSelection()?.removeAllRanges()
    setStep('writing')
  }
  const lit = step !== 'idle'
  return (
    <div className="hp-dig">
      <div className="hp-card hp-note hp-note-sm">
        <p>
          {s.dig.before}
          <span
            ref={wordRef}
            role="button"
            tabIndex={lit ? -1 : 0}
            aria-disabled={lit}
            className={`hp-dig-word ${lit ? 'is-lit' : ''}`}
            onClick={start}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), start())}
          >
            {s.dig.mark}
          </span>
          {s.dig.after}
        </p>
        <span className={`hp-dig-tool ${lit ? 'is-on' : ''}`} aria-hidden="true">
          <Highlighter width={15} height={15} />
        </span>
      </div>
      {step === 'idle' ? (
        <div className="hp-dig-hint">Tap or select “{s.dig.mark}” to highlight it</div>
      ) : (
        <div className="hp-dig-arrow" aria-hidden="true"><ArrowRight /></div>
      )}
      <div className={`hp-card hp-dig-new ${step === 'idle' ? 'is-empty' : ''}`} aria-live="polite">
        {step === 'idle' && <span className="hp-dig-sub">Your new note appears here</span>}
        {step === 'writing' && (
          <>
            <span className="hp-flip-tag"><Sparkles width={12} height={12} /> Writing a note…</span>
            <span className="hp-shimmer title" />
            <span className="hp-shimmer" />
            <span className="hp-shimmer short" />
          </>
        )}
        {step === 'done' && (
          <>
            <span className="hp-flip-tag"><Sparkles width={12} height={12} /> New note</span>
            <strong>{s.dig.newNote}</strong>
            <p className="hp-dig-blurb">{s.dig.blurb}</p>
            <button type="button" className="hp-textbtn hp-dig-again" onClick={() => setStep('idle')}>
              <RotateCw width={13} height={13} /> Try again
            </button>
          </>
        )}
      </div>
    </div>
  )
}

// ── the page ───────────────────────────────────────────────────────────────

const STEPS = [
  {
    n: '1',
    title: 'Name a topic',
    body: 'Anything at all: Norse mythology, bread baking, game theory, how planes fly. Or start one of the ready-made collections.',
  },
  {
    n: '2',
    title: 'Get a path, not a pile',
    body: 'Rabbithole maps it into short notes in the order you would want to learn them, and writes more as you go.',
  },
  {
    n: '3',
    title: 'Five minutes a day',
    body: 'Read the next note, flip a few flashcards, answer a quick quiz. Small enough to keep doing.',
  },
]

const COMPARE = [
  { what: 'Video rabbit holes', good: 'Fun to watch', bad: 'Gone from your head by Friday' },
  { what: 'Asking a chatbot', good: 'Answers what you ask', bad: 'No path, nothing to review' },
  { what: 'Textbooks and courses', good: 'Thorough', bad: 'Hours a week, easy to quit' },
]

const FAQ = [
  {
    q: 'Is it really free?',
    a: 'Yes. Starting collections, reading notes, flashcards, quizzes and streaks are all free, with generous daily limits. A Pro plan with extras is on its way.',
  },
  {
    q: 'How are the notes made?',
    a: 'Rabbithole builds a learning plan for your topic, then writes each note to the same shape: a clear explanation, the key points, and questions to check yourself. Pro adds sources: real pages, quoted, that back up what you read.',
  },
  {
    q: 'How much time does it take?',
    a: 'About five minutes a day. One note is a 3 to 5 minute read, and the daily flashcards and quiz take a minute or two each.',
  },
  {
    q: 'Do I need to install an app?',
    a: 'No. It runs in the browser on any phone or laptop. On a phone you can add it to your home screen and it opens like an app, with a daily reminder if you want one.',
  },
  {
    q: 'Can I learn more than one thing?',
    a: 'Yes. Keep several collections going at once, and your streak counts any of them.',
  },
]

export function Landing(p: Props) {
  const rootRef = useRef<HTMLDivElement>(null)
  const heroCtaRef = useRef<HTMLDivElement>(null)
  const [library, setLibrary] = useState<LibrarySpace[]>([])
  const [showBar, setShowBar] = useState(false)
  const stepsRef = useRef<HTMLDivElement>(null)
  useActiveStep(rootRef, stepsRef)
  // One example topic per visit, shared by every picture (showcase.ts).
  const [show] = useState(pickShowcase)
  useReveal(rootRef)
  useHomeVisit(rootRef)

  useEffect(() => {
    let cancelled = false
    void fetchLibrarySpaces().then((l) => !cancelled && setLibrary(l))
    return () => {
      cancelled = true
    }
  }, [])

  // The bottom bar on phones: only once the hero's own button has scrolled away.
  useEffect(() => {
    const el = heroCtaRef.current
    const root = rootRef.current
    if (!el || !root || !('IntersectionObserver' in window)) return
    const io = new IntersectionObserver(([e]) => setShowBar(!e.isIntersecting), { root, threshold: 0 })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  // The strip: the fullest collections first, so a chip opens something substantial.
  const chips = useMemo(
    () => [...library].filter((s) => s.topicCount >= 5).sort((a, b) => b.topicCount - a.topicCount).slice(0, 28),
    [library],
  )
  const topics = library.reduce((n, s) => n + s.topicCount, 0)
  const sample = chips[0]?.name

  const scrollToTop = () => {
    rootRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    window.setTimeout(() => document.getElementById('hp-topic-hero')?.focus(), 450)
  }

  return (
    <div className="landing" ref={rootRef}>
      <header className="hp-header">
        <div className="hp-wrap hp-header-row">
          <a className="hp-brand" href="/" aria-label="Rabbithole home">
            <span className="hp-logo">
              <RabbitSolid width={20} height={20} />
            </span>
            Rabbithole
          </a>
          <nav className="hp-header-actions">
            <button className="hp-btn hp-btn-ghost" onClick={p.onLogIn}>
              Log in
            </button>
          </nav>
        </div>
      </header>

      <main>
        {/* ── hero ── */}
        <section className="hp-hero" data-home="hero">
          <HeroScene s={show} scroller={rootRef} />
          <div className="hp-wrap hp-hero-grid">
            <div className="hp-hero-copy">
              <h1 className="hp-h1">
                Fall down the <span className="hp-accent">right</span> rabbit holes.
              </h1>
              <p className="hp-lede">
                Name anything you are curious about. Rabbithole writes it into a path of five-minute notes, then makes it
                stick with flashcards, quizzes and a streak.
              </p>
              {p.error && <div className="hp-error">{p.error}</div>}
              <div ref={heroCtaRef}>
                <StartForm p={p} where="hero" />
              </div>
              <div className="hp-hero-links">
                {sample && (
                  <a className="hp-link" href={previewHref(sample)} onClick={() => openedPreview('landing_preview_click')}>
                    Or read a free note first <ArrowRight />
                  </a>
                )}
              </div>
              {/* ── the library, live: right under the way in ── */}
              {chips.length > 0 && (
                <div className="hp-strip" aria-label="Ready-made collections" role="region">
                  <p className="hp-strip-title">
                    {library.length} collections ready to start · {topics.toLocaleString()} topics written
                  </p>
                  <div className="hp-marquee">
                    <div className="hp-marquee-track">
                      {[...chips, ...chips].map((s, i) => (
                        <a
                          key={`${s.key}-${i}`}
                          className="hp-topic-chip"
                          href={previewHref(s.name)}
                          tabIndex={i >= chips.length ? -1 : 0}
                          aria-hidden={i >= chips.length}
                          onClick={() => openedPreview('landing_chip_click')}
                        >
                          {s.name}
                          <span>{s.topicCount}</span>
                        </a>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* ── how it works ── */}
        <section className="hp-section" data-home="how">
          <div className="hp-wrap">
            <h2 className="hp-h2 hp-center hp-reveal">How it works</h2>
            <div className="hp-steps" ref={stepsRef}>
              {STEPS.map((s) => (
                <div key={s.n} className="hp-step hp-reveal">
                  <span className="hp-step-n">{s.n}</span>
                  <h3>{s.title}</h3>
                  <p>{s.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── reasons, one at a time ── */}
        <section className="hp-section hp-feature" data-home="recall">
          <div className="hp-wrap hp-feature-grid">
            <div className="hp-feature-copy hp-reveal">
              <span className="hp-kicker">Made to stick</span>
              <h2 className="hp-h2">Reading is not remembering. This is.</h2>
              <p>
                Every note comes with its own flashcards and quiz questions. Each day you get a short deck and a
                quick quiz from what you have read, so it is still there next month.
              </p>
            </div>
            <div className="hp-feature-art hp-reveal">
              <Example label="Try it: flashcard and quiz">
                <RecallMock s={show} />
              </Example>
            </div>
          </div>
        </section>

        <section className="hp-section hp-feature hp-feature-flip" data-home="streak">
          <div className="hp-wrap hp-feature-grid">
            <div className="hp-feature-copy hp-reveal">
              <span className="hp-kicker">A habit, not homework</span>
              <h2 className="hp-h2">A streak that forgives a busy day.</h2>
              <p>
                Read a note, finish your flashcards or take the quiz, and the day counts. Miss one and a streak
                freeze covers it, so one bad Tuesday does not undo three weeks.
              </p>
            </div>
            <div className="hp-feature-art hp-reveal">
              <Example label="Example streak">
                <StreakMock />
              </Example>
            </div>
          </div>
        </section>

        <section className="hp-section hp-feature" data-home="dig">
          <div className="hp-wrap hp-feature-grid">
            <div className="hp-feature-copy hp-reveal">
              <span className="hp-kicker">Follow your curiosity</span>
              <h2 className="hp-h2">Highlight a word. Get a whole new note on it.</h2>
              <p>
                Hit something you want to know more about? Highlight it, and Rabbithole writes a new note on it,
                linked to the one you were reading. That is the rabbit hole, on purpose.
              </p>
            </div>
            <div className="hp-feature-art hp-reveal">
              <Example label="Try it: highlight a word">
                <DigMock s={show} />
              </Example>
            </div>
          </div>
        </section>

        {/* ── why not just... ── */}
        <section className="hp-section" data-home="compare">
          <div className="hp-wrap">
            <h2 className="hp-h2 hp-center hp-reveal">Why not just…</h2>
            <div className="hp-compare">
              {COMPARE.map((c) => (
                <div key={c.what} className="hp-compare-row hp-reveal">
                  <div className="hp-compare-what">{c.what}</div>
                  <div className="hp-compare-good">
                    <Check width={14} height={14} /> {c.good}
                  </div>
                  <div className="hp-compare-bad">{c.bad}</div>
                </div>
              ))}
              <div className="hp-compare-row hp-compare-us hp-reveal">
                <div className="hp-compare-what">
                  <RabbitSolid width={16} height={16} /> Rabbithole
                </div>
                <div className="hp-compare-good">
                  <Check width={14} height={14} /> A path through the topic
                </div>
                <div className="hp-compare-good">
                  <Check width={14} height={14} /> Five minutes a day, and you keep it
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── questions ── */}
        <section className="hp-section" data-home="faq">
          <div className="hp-wrap hp-faq-wrap">
            <h2 className="hp-h2 hp-center hp-reveal">Questions</h2>
            <div className="hp-faq">
              {FAQ.map((f) => (
                <details
                  key={f.q}
                  className="hp-faq-item hp-reveal"
                  onToggle={(e) => e.currentTarget.open && homePressed('home_faq_open')}
                >
                  <summary>{f.q}</summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ── the way in, again ── */}
        <section className="hp-section hp-final" data-home="end">
          <div className="hp-wrap hp-final-inner hp-reveal">
            <div className="hp-logo hp-logo-lg">
              <RabbitSolid width={34} height={34} />
            </div>
            <h2 className="hp-h2">Your next rabbit hole is one topic away.</h2>
            <StartForm p={p} where="end" />
            {sample && (
              <a className="hp-link" href={previewHref(sample)} onClick={() => openedPreview('landing_preview_click')}>
                Or read a free note first <ArrowRight />
              </a>
            )}
          </div>
        </section>
      </main>

      <footer className="hp-footer">
        <div className="hp-wrap hp-footer-row">
          <span className="hp-brand hp-brand-sm">
            <span className="hp-logo">
              <RabbitSolid width={16} height={16} />
            </span>
            Rabbithole
          </span>
          <nav>
            <button className="hp-link-plain" onClick={p.onLogIn}>
              Log in
            </button>
            <a className="hp-link-plain" href="https://www.instagram.com/rabbitholelearn/" target="_blank" rel="noopener">
              Instagram
            </a>
            <a className="hp-link-plain" href="/privacy" target="_blank" rel="noopener">
              Privacy
            </a>
            <a className="hp-link-plain" href="/terms" target="_blank" rel="noopener">
              Terms
            </a>
          </nav>
        </div>
      </footer>

      {/* Phones: the way in stays in reach once the hero's button has gone. */}
      <div className={`hp-bottom-bar${showBar ? ' is-on' : ''}`}>
        <button
          className="hp-btn hp-btn-primary hp-btn-block"
          onClick={() => {
            pixel('landing_cta_bar')
            scrollToTop()
          }}
        >
          Start learning, free <ArrowRight />
        </button>
      </div>
    </div>
  )
}
