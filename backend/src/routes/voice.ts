// Listening to a note (voice/voiceovers.ts). Open to visitors: only library
// notes can be listened to, and those are public already.
import { timingSafeEqual } from 'node:crypto'
import express, { Router, type NextFunction, type Request, type Response } from 'express'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { visitorKey } from '../onboarding/tryTopic.js'
import { logPlay, logRequest, type Listener } from '../voice/log.js'
import { QUEUE_TAG, askForVoice, queueMark, voiceOf } from '../voice/voiceovers.js'
import { askAgainIn, claimJob, failJob, finishJob, releaseJob, renewClaim } from '../voice/work.js'
import { rateLimited } from './demo.js'
import { ipOf } from './try.js'

export const voiceRouter = Router()

const topic = (v: unknown) =>
  typeof v === 'string' && v.length < 400 && /^Automated Graph\/[^/]+\/Topics\/.+\.md$/.test(v) ? v : null

const listener = (req: Request): Listener => (req.user ? { userId: req.user.id } : { visitor: visitorKey(ipOf(req)) })

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** Polled by both laptops. Kept by Vercel until a press on play clears it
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

/** The HP laptop's way in (voice/hp/worker.py). Its key opens these four
 *  routes and nothing else, so losing that laptop does not lose the database.
 *  Without a key set they are closed. */
function hpOnly(req: Request, res: Response, next: NextFunction): void {
  const key = Buffer.from(process.env.VOICE_WORKER_KEY ?? '')
  const given = Buffer.from((req.get('authorization') ?? '').replace(/^Bearer /, ''))
  if (key.length < 32 || given.length !== key.length || !timingSafeEqual(given, key)) {
    res.status(401).json({ error: 'not a recorder' })
    return
  }
  next()
}

const claimOf = (req: Request) => (typeof req.query.claim === 'string' && UUID.test(req.query.claim) ? req.query.claim : null)

const work = Router()
work.use(hpOnly)

/** The next note to record, or how long to wait before asking again. */
work.post('/claim', asyncHandler(async (req, res) => {
  const job = await claimJob('hp', { only: req.query.only === 'first' ? 'first' : undefined })
  res.json({ job, again: job ? null : await askAgainIn() })
}))

work.post('/renew', asyncHandler(async (req, res) => {
  const claim = claimOf(req)
  res.json({ held: !!claim && (await renewClaim(claim, 'hp')) })
}))

/** The recording itself. Vercel takes up to 4.5 MB; the longest note so far
 *  is a quarter of that. */
work.post('/finish', express.raw({ type: 'audio/mp4', limit: '4mb' }), asyncHandler(async (req, res) => {
  const claim = claimOf(req)
  const seconds = Number(req.query.seconds)
  const take = req.query.take
  if (!claim || !(seconds > 0 && seconds < 3600) || (take !== 'fast' && take !== 'good') || !Buffer.isBuffer(req.body) || !req.body.length) {
    res.status(400).json({ error: 'claim, take, seconds and audio required' })
    return
  }
  res.json({ result: await finishJob(claim, take, req.body, Math.round(seconds)) })
}))

work.post('/fail', asyncHandler(async (req, res) => {
  const claim = claimOf(req)
  const error = typeof req.body?.error === 'string' ? req.body.error : ''
  if (claim) await (error ? failJob(claim, error) : releaseJob(claim))
  res.status(204).end()
}))

voiceRouter.use('/work', work)
