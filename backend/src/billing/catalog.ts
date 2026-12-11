// What can be bought, and for how much. The prices here are what
// createPlans.ts creates at Razorpay; after that Razorpay's copy of the plan
// is what gets charged, and a plan there can never be edited. To change a
// price: change it here and in src/features/settings/plans.ts, run
// createPlans.ts again, and put the new plan id in the environment. People
// already subscribed stay on the price they signed up at.
import type { PlanTier } from '../plans.js'

export type PaidTier = Exclude<PlanTier, 'free'>
export type Interval = 'monthly' | 'yearly'
export type Currency = 'INR' | 'USD' | 'EUR'

/** What Max costs next to Pro, and a year next to a month, is the same in
 *  every currency. The dollar price is ₹100 at purchasing power parity (World
 *  Bank PA.NUS.PPP, 2025: ₹20.09 to the dollar, so $4.98) rounded up, and the
 *  euro price is the same number by choice. */
const PRO_MONTHLY: Record<Currency, number> = { INR: 100_00, USD: 5_00, EUR: 5_00 }
export const CURRENCIES = Object.keys(PRO_MONTHLY) as Currency[]

export interface Offer {
  tier: PaidTier
  interval: Interval
  currency: Currency
  /** In paise or cents, as Razorpay counts. */
  amount: number
  /** The environment variable holding this plan's Razorpay id. Test mode and
   *  live mode have different ids for the same plan. */
  env: string
  /** Charges before the subscription completes: two years either way, the
   *  longest anyone is signed up for. After that they choose a plan again. */
  totalCount: number
}

export const OFFERS: readonly Offer[] = CURRENCIES.flatMap((currency) =>
  (['pro', 'max'] as const).flatMap((tier) =>
    (['monthly', 'yearly'] as const).map((interval) => ({
      tier,
      interval,
      currency,
      amount: PRO_MONTHLY[currency] * (tier === 'max' ? 5 : 1) * (interval === 'yearly' ? 10 : 1),
      // Rupees came first and keep the plain names.
      env: `RAZORPAY_PLAN_${tier}_${interval}${currency === 'INR' ? '' : `_${currency}`}`.toUpperCase(),
      totalCount: interval === 'yearly' ? 2 : 24,
    })),
  ),
)

export function findOffer(tier: unknown, interval: unknown, currency: Currency): Offer | undefined {
  return OFFERS.find((o) => o.tier === tier && o.interval === interval && o.currency === currency)
}

/** What someone there pays in: rupees in India, euros in Europe, dollars
 *  everywhere else. Where it is comes from Vercel's headers; Cyprus uses the
 *  euro but counts as Asia. With no headers this is a local run, so rupees.
 *
 *  A currency whose plans are not all in the environment is not for sale yet,
 *  and rupees stand in for it. */
export function currencyFor(country: string | undefined, continent: string | undefined): Currency {
  const local: Currency =
    country === 'IN' || (!country && !process.env.VERCEL) ? 'INR' : continent === 'EU' || country === 'CY' ? 'EUR' : 'USD'
  return OFFERS.every((o) => o.currency !== local || process.env[o.env]) ? local : 'INR'
}

const RANK: Record<string, number> = { free: 0, pro: 1, max: 2 }
export function tierRank(tier?: string | null): number {
  return RANK[tier ?? 'free'] ?? 0
}
