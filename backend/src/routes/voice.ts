// Listening to a note (voice/voiceovers.ts). Open to visitors: only library
// notes can be listened to, and those are public already.
import { Router, type Request } from 'express'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { visitorKey } from '../onboarding/tryTopic.js'
import { logPlay, logRequest, type Listener } from '../voice/log.js'
import { QUEUE_TAG, askForVoice, queueMark, voiceOf } from '../voice/voiceovers.js'
import { rateLimited } from './demo.js'
import { ipOf } from './try.js'

export const voiceRouter = Router()

const topic = (v: unknown) =>
  typeof v === 'string' && v.length < 400 && /^Automated Graph\/[^/]+\/Topics\/.+\.md$/.test(v) ? v : null

const listener = (req: Request): Listener => (req.user ? { userId: req.user.id } : { visitor: visitorKey(ipOf(req)) })

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** Polled by the laptop. Kept by Vercel until a press on play clears it
 *  (askForVoice); the six hours are only a limit on how wrong it could be. */
voiceRouter.get('/queue', asyncHandler(async (_req, res) => {
  const mark = await queueMark()
  res.set('Cache-Control', 'no-store')
  res.set('Vercel-CDN-Cache-Control', 'public, max-age=21600')
  res.set('Vercel-Cache-Tag', QUEUE_TAG)
  res.json({ mark })
}))

voiceRouter.get('/', asyncHandler(async (req, res) => {
  const path = topic(req.query.path)
  res.set('Cache-Control', 'no-store')
  res.json(path ? await voiceOf(path) : { status: 'unavailable' })
}))

voiceRouter.post('/', asyncHandler(async (req, res) => {
  const path = topic(req.body?.path)
  if (!path) {
    res.status(400).json({ error: 'path of a topic note required' })
    return
  }
  const who = listener(req)
  const voice = await askForVoice('userId' in who ? who.userId : who.visitor, path, topic(req.body?.next))
  // Also sent when a recorded note is played, to line up the next one.
  if (voice.status !== 'ready' && voice.status !== 'unavailable') await logRequest(who, path)
  res.json(voice)
}))

/** A play, and how far it got (voice/log.ts). Sent with sendBeacon, so it
 *  arrives even as the page closes. Pausing sends one, so the limit is per
 *  listener and generous rather than tight. */
voiceRouter.post('/play', asyncHandler(async (req, res) => {
  const path = topic(req.body?.path)
  const { id, seconds } = (req.body ?? {}) as { id?: unknown; seconds?: unknown }
  if (path && typeof id === 'string' && UUID.test(id) && typeof seconds === 'number' && seconds >= 0 && seconds < 36_000 && !rateLimited(`voice:${ipOf(req)}`)) {
    await logPlay(listener(req), id, path, Math.round(seconds))
  }
  res.status(204).end()
}))
