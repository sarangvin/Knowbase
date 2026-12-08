// Starting a topic without an account (backend/src/routes/try.ts).
export type TryResult = { status: 'ready'; space: string } | { status: 'failed'; error: string }

const POLL_MS = 2500
/** A plan and a first note take 10-30s; well past that, something is stuck. */
const GIVE_UP_MS = 150_000

/** Ask for a topic and wait until its first note can be read. */
export async function tryTopic(topic: string, signal?: AbortSignal): Promise<TryResult> {
  const started = Date.now()
  let res = await fetch('/api/try', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic }),
    signal,
  })
  for (;;) {
    const body = (await res.json().catch(() => null)) as { status?: string; space?: string; error?: string } | null
    if (body?.status === 'ready' && body.space) return { status: 'ready', space: body.space }
    if (body?.status !== 'running') {
      return { status: 'failed', error: body?.error || 'Something went wrong. Try again in a moment.' }
    }
    if (Date.now() - started > GIVE_UP_MS) {
      return { status: 'failed', error: 'This is taking much longer than usual. Try again in a few minutes.' }
    }
    await new Promise((r) => setTimeout(r, POLL_MS))
    if (signal?.aborted) return { status: 'failed', error: '' }
    res = await fetch(`/api/try?topic=${encodeURIComponent(topic)}`, { signal })
  }
}

/** Show a library collection's reader: `/?read=<space>`, as its own history
 *  entry so Back returns to the homepage. App.tsx listens for popstate. */
export function openReader(space: string, ref = 'try'): void {
  history.pushState(history.state, '', `/?read=${encodeURIComponent(space)}&ref=${ref}`)
  window.dispatchEvent(new PopStateEvent('popstate'))
}
