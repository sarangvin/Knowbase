// Plan state is only ever written by syncSubscription (billing/subscriptions.ts),
// which asks Razorpay. These routes start and stop subscriptions there, and
// say when it is worth asking.
import { Router, type Request, type Response, type NextFunction } from 'express'
import { eq } from 'drizzle-orm'
import { db } from '../db/client.js'
import { subscriptions } from '../db/schema.js'
import { requireAuth } from '../auth/session.js'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { currencyFor, findOffer, tierRank, type Currency } from '../billing/catalog.js'
import {
  BillingNotConfiguredError, cancelSubscription, createSubscription, verifyCheckoutSignature, verifyWebhookSignature,
} from '../billing/razorpay.js'
import { isLive, subscriptionsOf, syncSubscription, type SubscriptionRow } from '../billing/subscriptions.js'

export const billingRouter = Router()
billingRouter.use(requireAuth)

/** A checkout opened this recently is reused rather than started again. */
const REUSE_MS = 30 * 60_000

/** What this reader is shown and charged. Someone already paying stays in the
 *  currency they pay in, wherever they are today. */
function currencyOf(req: Request, current: SubscriptionRow | undefined): Currency {
  if (current && isLive(current)) return current.currency as Currency
  return currencyFor(req.get('x-vercel-ip-country'), req.get('x-vercel-ip-continent'))
}

billingRouter.get('/subscription', asyncHandler(async (req, res) => {
  let [current] = await subscriptionsOf(req.user!.id)
  // Past the end of what was paid for and no event has said so: ask, in case
  // the webhook was lost.
  if (current && isLive(current) && current.currentPeriodEnd && current.currentPeriodEnd.getTime() < Date.now()) {
    try {
      await syncSubscription(current.razorpaySubscriptionId!)
      ;[current] = await subscriptionsOf(req.user!.id)
    } catch (err) {
      console.error('Could not refresh subscription', err)
    }
  }
  const currency = currencyOf(req, current)
  res.json(
    current
      ? {
          currency,
          status: current.status,
          planTier: isLive(current) ? current.planTier : 'free',
          interval: current.interval,
          currentPeriodEnd: current.currentPeriodEnd,
          cancelAtPeriodEnd: current.cancelAtPeriodEnd,
        }
      : { currency, status: 'none', planTier: 'free', interval: null, currentPeriodEnd: null, cancelAtPeriodEnd: false },
  )
}))

billingRouter.post('/subscribe', asyncHandler(async (req, res) => {
  const user = req.user!

  // A checkout from a moment ago may have been paid without us hearing yet.
  // Ask before offering to charge again.
  const recent = (await subscriptionsOf(user.id)).filter(
    (r) =>
      r.razorpaySubscriptionId &&
      (r.status === 'created' || r.status === 'authenticated') &&
      r.createdAt.getTime() > Date.now() - 24 * 60 * 60_000,
  )
  for (const r of recent) await syncSubscription(r.razorpaySubscriptionId!)

  const rows = await subscriptionsOf(user.id)
  if (rows.some((r) => r.status === 'authenticated')) {
    res.status(409).json({ error: 'Your last payment is still being confirmed. Give it a minute.' })
    return
  }
  const current = rows.find(isLive)
  const currency = currencyOf(req, current)
  const offer = findOffer(req.body?.tier, req.body?.interval, currency)
  if (!offer) {
    res.status(400).json({ error: 'Choose Pro or Max, monthly or yearly.' })
    return
  }
  // The price on the page is the price charged: a page opened somewhere else
  // has to be loaded again. One from before currencies says nothing, and was
  // showing rupees.
  if ((req.body?.currency ?? 'INR') !== currency) {
    res.status(409).json({ error: 'Prices are different where you are now. Reload the page to see them.' })
    return
  }
  if (current) {
    // Moving up only: to a higher plan, or the same one by the year. Moving
    // down would end something already paid for, so that waits for its end.
    const up =
      tierRank(offer.tier) > tierRank(current.planTier) ||
      (offer.tier === current.planTier && offer.interval === 'yearly' && current.interval === 'monthly')
    if (!up) {
      const same = offer.tier === current.planTier && offer.interval === current.interval
      res.status(409).json({
        error: same
          ? 'You already have this plan.'
          : 'Cancel your current plan first. You can choose this one when it ends.',
      })
      return
    }
  } else if (tierRank(user.planTier) >= tierRank(offer.tier)) {
    // Granted from the admin panel, with nothing to pay for.
    res.status(409).json({ error: 'Your account already has this plan, free of charge.' })
    return
  }

  const open = rows.find(
    (r) =>
      r.status === 'created' && r.razorpaySubscriptionId &&
      r.planTier === offer.tier && r.interval === offer.interval && r.currency === offer.currency &&
      r.createdAt.getTime() > Date.now() - REUSE_MS,
  )
  let subscriptionId = open?.razorpaySubscriptionId
  if (!subscriptionId) {
    subscriptionId = await createSubscription(offer, user.id)
    await db.insert(subscriptions).values({
      userId: user.id,
      razorpaySubscriptionId: subscriptionId,
      planTier: offer.tier,
      interval: offer.interval,
      currency: offer.currency,
    })
  }
  res.json({ subscriptionId, keyId: process.env.RAZORPAY_KEY_ID })
}))

/** The browser is back from a payment. Its signature proves Razorpay issued
 *  the payment id; what it bought is then asked of Razorpay, as always. */
billingRouter.post('/verify', asyncHandler(async (req, res) => {
  const { paymentId, subscriptionId, signature } = req.body ?? {}
  if (typeof paymentId !== 'string' || typeof subscriptionId !== 'string' || typeof signature !== 'string') {
    res.status(400).json({ error: 'paymentId, subscriptionId and signature required' })
    return
  }
  const mine = (await subscriptionsOf(req.user!.id)).some((r) => r.razorpaySubscriptionId === subscriptionId)
  if (!mine || !verifyCheckoutSignature(paymentId, subscriptionId, signature)) {
    res.status(400).json({ error: 'That payment could not be verified.' })
    return
  }
  const row = await syncSubscription(subscriptionId)
  res.json({ active: row != null && isLive(row) })
}))

billingRouter.post('/cancel', asyncHandler(async (req, res) => {
  const current = (await subscriptionsOf(req.user!.id)).find(isLive)
  if (!current?.razorpaySubscriptionId) {
    res.status(400).json({ error: 'No active subscription to cancel' })
    return
  }
  if (current.cancelAtPeriodEnd) {
    res.json({ ok: true })
    return
  }
  // What was paid for stays until it runs out. A subscription whose renewal
  // is failing has no paid period left, and waiting would let Razorpay go on
  // trying to charge someone who has said stop.
  const atPeriodEnd = current.status === 'active'
  await cancelSubscription(current.razorpaySubscriptionId, atPeriodEnd)
  if (atPeriodEnd) {
    await db
      .update(subscriptions)
      .set({ cancelAtPeriodEnd: true, updatedAt: new Date() })
      .where(eq(subscriptions.id, current.id))
  }
  await syncSubscription(current.razorpaySubscriptionId)
  res.json({ ok: true })
}))

// Razorpay's errors are plain objects, not Errors, and would otherwise reach
// the reader as "Internal server error".
billingRouter.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof BillingNotConfiguredError) {
    console.error('Billing is not configured:', err.message)
    res.status(503).json({ error: 'Payments are not available yet.' })
    return
  }
  const remote = err as { statusCode?: number; error?: { code?: string; description?: string } } | null
  if (remote?.error?.code || (remote?.statusCode && !(err instanceof Error))) {
    console.error('Razorpay refused', remote.statusCode, remote.error?.code, remote.error?.description)
    res.status(502).json({ error: 'Razorpay could not do that just now. Nothing was changed; try again in a minute.' })
    return
  }
  next(err)
})

// ── Webhook: mounted separately in app.ts with express.raw(), BEFORE the
// global express.json() body parser, since signature verification needs the
// exact raw bytes Razorpay signed. ────────────────────────────────────────
interface RazorpayWebhookPayload {
  event?: string
  payload?: { subscription?: { entity?: { id?: string } } }
}

export async function billingWebhookHandler(req: Request, res: Response): Promise<void> {
  const signature = req.headers['x-razorpay-signature']
  if (typeof signature !== 'string' || !Buffer.isBuffer(req.body)) {
    res.status(400).send('bad request')
    return
  }
  if (!verifyWebhookSignature(req.body, signature)) {
    res.status(401).send('invalid signature')
    return
  }

  let body: RazorpayWebhookPayload
  try {
    body = JSON.parse(req.body.toString('utf8'))
  } catch {
    res.status(400).send('invalid json')
    return
  }

  const id = body.payload?.subscription?.entity?.id
  if (!id) {
    res.status(200).send('ignored: no subscription entity')
    return
  }
  // Anything thrown becomes a 500 in app.ts, and Razorpay sends it again.
  const row = await syncSubscription(id)
  res.status(200).send(row ? 'ok' : 'ignored: unknown subscription')
}
