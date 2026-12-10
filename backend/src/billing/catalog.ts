// What can be bought, and for how much. The prices here are what
// createPlans.ts creates at Razorpay; after that Razorpay's copy of the plan
// is what gets charged, and a plan there can never be edited. To change a
// price: change it here and in src/features/settings/plans.ts, run
// createPlans.ts again, and put the new plan id in the environment. People
// already subscribed stay on the price they signed up at.
import type { PlanTier } from '../plans.js'

export type PaidTier = Exclude<PlanTier, 'free'>
export type Interval = 'monthly' | 'yearly'

export interface Offer {
  tier: PaidTier
  interval: Interval
  /** In paise, as Razorpay counts. */
  amount: number
  /** The environment variable holding this plan's Razorpay id. Test mode and
   *  live mode have different ids for the same plan. */
  env: string
  /** Charges before the subscription completes: two years either way, the
   *  longest anyone is signed up for. After that they choose a plan again. */
  totalCount: number
}

export const OFFERS: readonly Offer[] = [
  { tier: 'pro', interval: 'monthly', amount: 100_00, env: 'RAZORPAY_PLAN_PRO_MONTHLY', totalCount: 24 },
  { tier: 'pro', interval: 'yearly', amount: 1_000_00, env: 'RAZORPAY_PLAN_PRO_YEARLY', totalCount: 2 },
  { tier: 'max', interval: 'monthly', amount: 500_00, env: 'RAZORPAY_PLAN_MAX_MONTHLY', totalCount: 24 },
  { tier: 'max', interval: 'yearly', amount: 5_000_00, env: 'RAZORPAY_PLAN_MAX_YEARLY', totalCount: 2 },
]

export function findOffer(tier: unknown, interval: unknown): Offer | undefined {
  return OFFERS.find((o) => o.tier === tier && o.interval === interval)
}

const RANK: Record<string, number> = { free: 0, pro: 1, max: 2 }
export function tierRank(tier?: string | null): number {
  return RANK[tier ?? 'free'] ?? 0
}
