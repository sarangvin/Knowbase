// What an account has paid for, kept in step with Razorpay.
//
// One row per Razorpay subscription. The row says which plan was bought and
// the last state Razorpay reported; `users.plan_tier` is the answer worked
// out from the rows, and is what every limit reads.
//
// **Razorpay is asked, never assumed.** Webhooks arrive late, twice and out
// of order, so an event is only a hint that something changed: the state
// written here is always the one fetched from Razorpay at that moment. That
// makes a repeated or stale event harmless, and lets the page a person
// returns to after paying use the same path without waiting for the webhook.
import { desc, eq } from 'drizzle-orm'
import { db } from '../db/client.js'
import { subscriptions, users } from '../db/schema.js'
import { cancelSubscription, fetchSubscription } from './razorpay.js'
import { tierRank } from './catalog.js'

export type SubscriptionRow = typeof subscriptions.$inferSelect

/** States that carry the plan. 'pending' is a renewal that failed and is
 *  being retried: they keep the plan until Razorpay gives up and reports
 *  'halted'. 'authenticated' is not here — the mandate is approved but
 *  nothing has been charged yet. */
const LIVE = new Set(['active', 'pending'])

export function isLive(row: Pick<SubscriptionRow, 'status'>): boolean {
  return LIVE.has(row.status)
}

/** The account's subscriptions, the one that counts first: live before not,
 *  then the higher plan, then the newer. */
export async function subscriptionsOf(userId: string): Promise<SubscriptionRow[]> {
  const rows = await db.select().from(subscriptions).where(eq(subscriptions.userId, userId)).orderBy(desc(subscriptions.createdAt))
  return inOrder(rows)
}

function inOrder(rows: SubscriptionRow[]): SubscriptionRow[] {
  return [...rows].sort(
    (a, b) =>
      Number(isLive(b)) - Number(isLive(a)) ||
      (isLive(a) ? tierRank(b.planTier) - tierRank(a.planTier) : 0) ||
      b.createdAt.getTime() - a.createdAt.getTime(),
  )
}

/** Bring one subscription up to date with Razorpay, and the account's plan
 *  with it. Returns null for a subscription this app did not create. */
export async function syncSubscription(razorpaySubscriptionId: string): Promise<SubscriptionRow | null> {
  const [known] = await db
    .select({ userId: subscriptions.userId })
    .from(subscriptions)
    .where(eq(subscriptions.razorpaySubscriptionId, razorpaySubscriptionId))
    .limit(1)
  if (!known) return null

  const { row, replaced } = await db.transaction(async (tx) => {
    // Fetched while holding the account's row, so of two syncs at once (the
    // webhook and the returning browser) the later write is the later truth.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, known.userId)).for('update')
    const remote = await fetchSubscription(razorpaySubscriptionId)
    const before = await tx.select().from(subscriptions).where(eq(subscriptions.userId, known.userId))
    const wasLive = before.some((r) => r.razorpaySubscriptionId === razorpaySubscriptionId && isLive(r))
    await tx
      .update(subscriptions)
      .set({
        status: remote.status,
        currentPeriodEnd: remote.currentEnd,
        razorpayCustomerId: remote.customerId,
        ...(remote.lastPeriod ? { cancelAtPeriodEnd: true } : {}),
        updatedAt: new Date(),
      })
      .where(eq(subscriptions.razorpaySubscriptionId, razorpaySubscriptionId))

    const rows = inOrder(await tx.select().from(subscriptions).where(eq(subscriptions.userId, known.userId)))
    const live = rows.filter(isLive)
    const row = rows.find((r) => r.razorpaySubscriptionId === razorpaySubscriptionId)!
    // Only when this subscription carries the plan or has just stopped
    // carrying it. An abandoned checkout expiring must not take away a plan
    // granted from the admin panel.
    if (isLive(row) || wasLive) {
      await tx.update(users).set({ planTier: live[0]?.planTier ?? 'free' }).where(eq(users.id, known.userId))
    }
    return { row, replaced: live.slice(1) }
  })

  // An upgrade is a new subscription, and this is where the old one stops:
  // only once the new one is paid, so a checkout left half way costs nobody
  // the plan they had. A failure throws, so the webhook is retried.
  for (const old of replaced) {
    await cancelSubscription(old.razorpaySubscriptionId!, false)
    await db
      .update(subscriptions)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(eq(subscriptions.id, old.id))
  }
  return row
}
