// Which requests are our own, so the funnel counters (pixel.ts) can skip them.
//
// The counters hold a name and a number, so our own visits cannot be taken
// out afterwards; they have to never go in. And most of what is worth
// counting happens signed out, where there is no account to recognise. So the
// browser is marked instead: the first request the owner makes while signed
// in sets a cookie that stays after signing out. An agent driving that same
// browser carries it too.
//
// Browsers the owner never signs in to are recognised by their user agent:
// the Claude app's built-in browser and headless Chrome. Other automated
// browsers set the cookie themselves (src/internal.ts).
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Request, Response, NextFunction } from 'express'
import { isProd } from '../auth/session.js'

/** Also read by src/internal.ts, which is why it is not httpOnly. It grants
 *  nothing: all it does is stop a browser from being counted. */
const INTERNAL_COOKIE = 'rh_internal'
/** As long as Chrome lets a cookie live; set again after that. */
const MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000

const AGENT_UA = /\bClaude\/|\bHeadlessChrome\//

const internal = new AsyncLocalStorage<boolean>()

/** True while handling one of our own requests, including the work it leaves
 *  running after the response. */
export function isInternal(): boolean {
  return internal.getStore() === true
}

/** After attachUser, which is what knows the owner. */
export function markInternal(req: Request, res: Response, next: NextFunction): void {
  const marked = req.cookies?.[INTERNAL_COOKIE] === '1'
  const ours = marked || req.user?.role === 'owner' || AGENT_UA.test(req.get('user-agent') ?? '')
  if (!ours) {
    next()
    return
  }
  if (!marked) {
    res.cookie(INTERNAL_COOKIE, '1', { secure: isProd(), sameSite: 'lax', maxAge: MAX_AGE_MS, path: '/' })
  }
  // Admin actions are done to other people: approving someone builds their
  // collection, and that one is theirs to be counted.
  internal.run(!req.path.startsWith('/api/admin'), next)
}
