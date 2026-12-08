// While a typed topic is written for a visitor who has not signed in: a plan
// and a first note, usually 10-30 seconds. A topic the library already has
// skips this almost at once. Opens the reader when the first note is ready.
import { useEffect, useState } from 'react'
import { openReader, tryTopic } from './tryApi'

/** Rough times for each step, from measured runs: the plan is a few
 *  seconds, the first note the rest. Only ever moves the dots forward. */
const STEPS = [
  { label: 'Finding the best way into it', at: 0 },
  { label: 'Planning your path through it', at: 2500 },
  { label: 'Writing your first note', at: 7000 },
]

export function TryWriting({ topic, onFailed }: { topic: string; onFailed: (message: string) => void }) {
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    const ac = new AbortController()
    const began = Date.now()
    const tick = window.setInterval(() => setElapsed(Date.now() - began), 500)
    void tryTopic(topic, ac.signal)
      .then((r) => {
        if (ac.signal.aborted) return
        if (r.status === 'ready') openReader(r.space)
        else onFailed(r.error)
      })
      .catch(() => {
        if (!ac.signal.aborted) onFailed('Something went wrong. Try again in a moment.')
      })
    return () => {
      ac.abort()
      window.clearInterval(tick)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topic])

  return (
    <div className="onboarding">
      <div className="try-writing" role="status" aria-live="polite">
        <RabbitDive />
        <h1 className="ob-title">{topic}</h1>
        <p className="ob-sub">
          {elapsed > 40_000
            ? 'Taking a little longer than usual. Still writing…'
            : 'Your first note will open here in about 20 seconds.'}
        </p>
        <ul className="try-steps">
          {STEPS.map((s) => (
            <li key={s.label} className={elapsed >= s.at ? 'is-on' : ''}>
              <span className="try-dot" />
              {s.label}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** The wait, drawn: the rabbit from the homepage hops to its hole, looks
 *  round, and dives in; a moment later it does it again. Same night, same
 *  moonlight from the right. The Start button grows into this stage. */
function RabbitDive() {
  return (
    <div className="try-stage">
      <svg viewBox="0 0 320 170" aria-hidden="true">
        <circle cx="262" cy="38" r="15" fill="var(--moon)" />
        <path d="M0 128 C 70 112 150 108 220 116 C 260 120 290 118 320 122 L320 170 L0 170 Z" fill="var(--leaf-deep)" />
        <path d="M160 116 C 200 118 260 114 320 122" fill="none" stroke="var(--leaf)" strokeOpacity="0.5" strokeWidth="1.5" />
        <ellipse cx="150" cy="132" rx="44" ry="11" fill="#0c0907" />
        <path d="M108 133 C 120 122 180 122 194 133" fill="none" stroke="#5b4a3f" strokeWidth="2.5" strokeLinecap="round" />
        <g clipPath="url(#try-above)">
          <g className="try-rabbit">
            <ellipse cx="-14" cy="1" rx="24" ry="4" fill="#000" opacity="0.4" className="try-rabbit-shadow" />
            <ellipse cx="0" cy="-15" rx="17" ry="15" fill="#463c3a" />
            <ellipse cx="12" cy="-33" rx="10" ry="9" fill="#463c3a" />
            <ellipse cx="-16" cy="-8" rx="5" ry="5" fill="#463c3a" />
            <ellipse cx="10" cy="-52" rx="3.2" ry="13" fill="#463c3a" transform="rotate(-8 10 -40)" />
            <ellipse cx="16" cy="-51" rx="3.2" ry="12.5" fill="#463c3a" transform="rotate(14 16 -40)" />
            <path d="M13 -22 C 19 -16 19 -6 13 0" fill="none" stroke="var(--moon)" strokeOpacity="0.85" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="17" cy="-35" r="1.3" fill="var(--moon)" />
          </g>
        </g>
        <defs>
          {/* Everything below the hole's far lip is hidden, so the dive goes in. */}
          <clipPath id="try-above">
            <path d="M0 0 H320 V128 H194 C 180 140 120 140 106 128 H0 Z" />
          </clipPath>
        </defs>
      </svg>
    </div>
  )
}
