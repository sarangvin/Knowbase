import type Razorpay from 'razorpay'
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Offer } from './catalog.js'

/** A Razorpay setting is missing on this server. Told apart from a Razorpay
 *  failure so the route can say payments are not set up. */
export class BillingNotConfiguredError extends Error {}

function requiredEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new BillingNotConfiguredError(`${name} is not set`)
  return v
}

// The SDK is imported on first use: the whole API is one function, so a
// top-level import would be paid for by every cold start, and almost none of
// them have anything to do with billing.
let client: Razorpay | null = null
async function razorpay(): Promise<Razorpay> {
  if (!client) {
    const { default: Sdk } = await import('razorpay')
    client = new Sdk({ key_id: requiredEnv('RAZORPAY_KEY_ID'), key_secret: requiredEnv('RAZORPAY_KEY_SECRET') })
  }
  return client
}

/** The parts of Razorpay's subscription this app reads. */
export interface RemoteSubscription {
  id: string
  status: string
  currentEnd: Date | null
  customerId: string | null
  /** The last charge has been made, so it ends with this period. */
  lastPeriod: boolean
}

export async function createSubscription(offer: Offer, userId: string): Promise<string> {
  const planId = requiredEnv(offer.env)
  const sub = await (await razorpay()).subscriptions.create({
    plan_id: planId,
    customer_notify: 1,
    total_count: offer.totalCount,
    // Only so a subscription in the Razorpay dashboard can be traced back to
    // an account; nothing here reads it.
    notes: { user_id: userId, plan: `${offer.tier}-${offer.interval}` },
  })
  return sub.id
}

export async function fetchSubscription(id: string): Promise<RemoteSubscription> {
  const sub = await (await razorpay()).subscriptions.fetch(id)
  return {
    id: sub.id,
    status: sub.status,
    currentEnd: sub.current_end ? new Date(sub.current_end * 1000) : null,
    customerId: sub.customer_id ?? null,
    lastPeriod: sub.status === 'active' && Number(sub.remaining_count) === 0,
  }
}

export async function cancelSubscription(id: string, atPeriodEnd: boolean): Promise<void> {
  await (await razorpay()).subscriptions.cancel(id, atPeriodEnd)
}

function hmacMatches(secret: string, data: string | Buffer, signature: string): boolean {
  const a = createHmac('sha256', secret).update(data).digest()
  const b = Buffer.from(signature, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Verifies X-Razorpay-Signature: HMAC-SHA256(rawBody, webhook secret), hex. */
export function verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
  return hmacMatches(requiredEnv('RAZORPAY_WEBHOOK_SECRET'), rawBody, signature)
}

/** Verifies what Checkout hands the browser after a payment. */
export function verifyCheckoutSignature(paymentId: string, subscriptionId: string, signature: string): boolean {
  return hmacMatches(requiredEnv('RAZORPAY_KEY_SECRET'), `${paymentId}|${subscriptionId}`, signature)
}
