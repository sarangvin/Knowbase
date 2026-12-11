// Plan facts the client needs in more than one place.

/** Whether plans are for sale in this build: VITE_PAYMENTS_ENABLED=1, read
 *  when the site is built. Off unless set, so the checkout can ship before
 *  live Razorpay keys exist. While off, nobody is offered a way to pay; an
 *  account given Pro or Max from the admin panel still sees it in Settings. */
export const PAYMENTS_ENABLED = import.meta.env.VITE_PAYMENTS_ENABLED === '1'

/** Pro and everything above it. Where a feature is "Pro", Max has it too.
 *  Mirrors atLeastPro in backend/src/plans.ts. */
export function atLeastPro(planTier?: string | null): boolean {
  return planTier === 'pro' || planTier === 'max'
}

export function planLabel(planTier?: string | null): string {
  return planTier === 'max' ? 'Max' : planTier === 'pro' ? 'Pro' : 'Free'
}

export type PaidTier = 'pro' | 'max'
export type Interval = 'monthly' | 'yearly'
export type Currency = 'INR' | 'USD' | 'EUR'

/** What is for sale, as shown. Prices mirror
 *  backend/src/billing/catalog.ts, which says how to change one; the lines
 *  mirror the limits in backend/src/plans.ts. */
export const OFFERS: { tier: PaidTier; price: Record<Currency, Record<Interval, number>>; points: string[] }[] = [
  {
    tier: 'pro',
    price: {
      INR: { monthly: 100, yearly: 1000 },
      USD: { monthly: 5, yearly: 50 },
      EUR: { monthly: 5, yearly: 50 },
    },
    points: [
      'No limit on active collections (Free has 5)',
      'No limit on new notes a day (Free has 20)',
      'Flashcard sets and your own quiz questions without a daily limit',
      'Pictures for 40 notes a day (Free has 2)',
      '10 highlight links a day (Free has 1)',
      'Find sources that back up a note, 30 a day',
    ],
  },
  {
    tier: 'max',
    price: {
      INR: { monthly: 500, yearly: 5000 },
      USD: { monthly: 25, yearly: 250 },
      EUR: { monthly: 25, yearly: 250 },
    },
    points: [
      'Everything in Pro',
      'Pictures for 100 notes a day',
      '20 highlight links a day',
      'Find sources on 100 notes a day',
      'Check a note’s sources again, up to once a day each',
    ],
  },
]

export function money(n: number, currency: Currency): string {
  return { INR: '₹', USD: '$', EUR: '€' }[currency] + n.toLocaleString('en-IN')
}
