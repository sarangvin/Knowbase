// Starting a topic without an account. Public, so it is bounded in
// onboarding/tryTopic.ts (ANON_LIMITS in plans.ts) rather than by a session.
import { Router } from 'express'
import { waitUntil } from '@vercel/functions'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { MAX_TRY_TOPIC_LEN, requestTopic, topicStatus, visitorKey } from '../onboarding/tryTopic.js'

export const tryRouter = Router()

function topicOf(v: unknown): string | null {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  // At least one letter: "???" is not a topic, and is not worth a plan call.
  return t.length >= 2 && t.length <= MAX_TRY_TOPIC_LEN && /\p{L}/u.test(t) ? t : null
}

/** The visitor's address as Vercel reports it. */
export function ipOf(req: { headers: Record<string, string | string[] | undefined>; ip?: string }): string {
  const fwd = req.headers['x-forwarded-for']
  return (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim() || req.ip || 'unknown'
}

/** Ask for a topic: { status: 'ready', space } when it can be read now,
 *  'running' while it is written (poll GET), 'failed' with a reason (429 when
 *  it was a limit). */
tryRouter.post('/', asyncHandler(async (req, res) => {
  const topic = topicOf(req.body?.topic)
  if (!topic) {
    res.status(400).json({ status: 'failed', error: `Name a topic in a few words (up to ${MAX_TRY_TOPIC_LEN} characters).` })
    return
  }
  const { view, start, refused } = await requestTopic(topic, visitorKey(ipOf(req)))
  res.status(refused ? 429 : view.status === 'running' ? 202 : 200).json(view)
  if (start) waitUntil(start())
}))

tryRouter.get('/', asyncHandler(async (req, res) => {
  const topic = topicOf(req.query.topic)
  if (!topic) {
    res.status(400).json({ status: 'failed', error: 'topic required' })
    return
  }
  res.set('Cache-Control', 'no-store')
  res.json(await topicStatus(topic))
}))
