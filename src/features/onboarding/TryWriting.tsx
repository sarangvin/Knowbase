// While a typed topic is written for a visitor who has not signed in: a plan
// and a first note, usually 10-30 seconds. A topic the library already has
// skips this almost at once. Opens the reader when the first note is ready.
import { useEffect, useState } from 'react'
import { RabbitSolid } from '../../ui/icons'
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
        <div className="ob-logo">
          <RabbitSolid width={36} height={36} />
        </div>
        <h1 className="ob-title">{topic}</h1>
        <p className="ob-sub">
          {elapsed > 40_000
            ? 'Taking a little longer than usual. Still writing…'
            : 'Your first note will open here in about 20 seconds. No account needed.'}
        </p>
        <ul className="try-steps">
          {STEPS.map((s) => (
            <li key={s.label} className={elapsed >= s.at ? 'is-on' : ''}>
              <span className="try-dot" />
              {s.label}
            </li>
          ))}
        </ul>
        <div className="spinner" style={{ margin: '28px auto 0' }} />
      </div>
    </div>
  )
}
