// Client for /api/billing/*. The server decides what a payment bought by
// asking Razorpay (backend/src/billing/subscriptions.ts); nothing here grants
// a plan.
import type { Currency, Interval, PaidTier } from './plans'

export interface SubscriptionStatus {
  /** Razorpay's word for it, or 'none'. */
  status: string
  planTier: 'free' | PaidTier
  /** What they pay in, or would: the server goes by where they are. */
  currency: Currency
  interval: Interval | null
  currentPeriodEnd: string | null
  /** Stops at currentPeriodEnd: cancelled, or at its full length. */
  cancelAtPeriodEnd: boolean
}

async function post<T>(path: string, body: unknown, failed: string): Promise<T> {
  const res = await fetch(`/api/billing/${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `${failed} (${res.status})`)
  return data
}

export async function getSubscriptionStatus(): Promise<SubscriptionStatus> {
  const res = await fetch('/api/billing/subscription', { credentials: 'include' })
  if (!res.ok) throw new Error(`Could not load your plan (${res.status})`)
  return res.json()
}

export function cancelSubscription(): Promise<{ ok: true }> {
  return post('cancel', {}, 'Could not cancel')
}

const CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js'

let checkoutScript: Promise<void> | null = null
function loadCheckoutScript(): Promise<void> {
  checkoutScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = CHECKOUT_SRC
    script.onload = () => resolve()
    script.onerror = () => {
      // Forget the failure, so pressing the button again tries again.
      checkoutScript = null
      script.remove()
      reject(new Error('Could not load Razorpay. Check your connection, or an ad blocker.'))
    }
    document.head.appendChild(script)
  })
  return checkoutScript
}

interface CheckoutResult {
  razorpay_payment_id: string
  razorpay_subscription_id: string
  razorpay_signature: string
}
interface RazorpayCheckoutOptions {
  key: string
  subscription_id: string
  name: string
  description: string
  prefill?: { name?: string; email?: string }
  theme?: { color?: string }
  handler: (result: CheckoutResult) => void
  modal?: { ondismiss?: () => void }
}
declare global {
  interface Window {
    Razorpay: new (opts: RazorpayCheckoutOptions) => { open(): void }
  }
}

/** Buy a plan. Opens Razorpay's checkout and resolves to what was paid, or
 *  null when they closed it without paying. */
export async function checkout(
  tier: PaidTier,
  interval: Interval,
  currency: Currency,
  who: { name: string | null; email: string },
  description: string,
): Promise<CheckoutResult | null> {
  const [{ subscriptionId, keyId }] = await Promise.all([
    post<{ subscriptionId: string; keyId: string }>('subscribe', { tier, interval, currency }, 'Could not start checkout'),
    loadCheckoutScript(),
  ])
  return new Promise((resolve) => {
    new window.Razorpay({
      key: keyId,
      subscription_id: subscriptionId,
      name: 'Rabbithole',
      description,
      prefill: { name: who.name ?? undefined, email: who.email },
      theme: { color: '#f47c45' },
      handler: resolve,
      modal: { ondismiss: () => resolve(null) },
    }).open()
  })
}

/** Have the server check a payment. False while Razorpay is still settling
 *  it, which UPI can take a minute over. */
export async function verifyPayment(r: CheckoutResult): Promise<boolean> {
  const { active } = await post<{ active: boolean }>(
    'verify',
    { paymentId: r.razorpay_payment_id, subscriptionId: r.razorpay_subscription_id, signature: r.razorpay_signature },
    'Could not confirm the payment',
  )
  return active
}
