// Listening to a note (voice/voiceovers.ts). Open to visitors: only library
// notes can be listened to, and those are public already.
import { Router } from 'express'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { visitorKey } from '../onboarding/tryTopic.js'
import { QUEUE_TAG, askForVoice, queueMark, voiceOf } from '../voice/voiceovers.js'
import { ipOf } from './try.js'

export const voiceRouter = Router()

const topic = (v: unknown) =>
  typeof v === 'string' && v.length < 400 && /^Automated Graph\/[^/]+\/Topics\/.+\.md$/.test(v) ? v : null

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
  res.json(await askForVoice(req.user?.id ?? visitorKey(ipOf(req)), path, topic(req.body?.next)))
}))
