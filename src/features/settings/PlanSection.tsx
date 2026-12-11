// The plan in Settings: what you are on, and what you can buy.
import { useEffect, useRef, useState } from 'react'
import { useVault } from '../../vault/vaultStore'
import type { RemoteUser } from '../../vault/remoteSource'
import { Check } from '../../ui/icons'
import { cancelSubscription, checkout, getSubscriptionStatus, verifyPayment, type SubscriptionStatus } from './billing'
import { OFFERS, PAYMENTS_ENABLED, atLeastPro, planLabel, money, type Interval, type PaidTier } from './plans'

const RANK = { free: 0, pro: 1, max: 2 } as const

function day(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
}

/** One line on where the plan stands. Null when there is nothing to add. */
function standing(sub: SubscriptionStatus | null): string | null {
  if (!sub || sub.planTier === 'free') {
    return sub?.status === 'halted' ? 'Your last plan ended because its renewal could not be charged.' : null
  }
  if (sub.status === 'pending') return 'The last renewal did not go through. Razorpay is trying again; check your card or UPI app.'
  if (!sub.currentPeriodEnd) return null
  return sub.cancelAtPeriodEnd
    ? `Yours until ${day(sub.currentPeriodEnd)}. It won’t renew.`
    : `Renews on ${day(sub.currentPeriodEnd)}.`
}

export function PlanSection({ user }: { user: RemoteUser }) {
  const checkAuth = useVault((s) => s.checkAuth)
  const [sub, setSub] = useState<SubscriptionStatus | null>(null)
  const [interval, setInterval] = useState<Interval>('monthly')
  // Which card a phone shows, where there is only room for one. Until picked,
  // the plan they are on, or Pro.
  const [picked, setPicked] = useState<PaidTier | null>(null)
  const [busy, setBusy] = useState<PaidTier | 'cancel' | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const gone = useRef(false)

  const refresh = async () => {
    const s = await getSubscriptionStatus()
    if (!gone.current) setSub(s)
    return s
  }
  useEffect(() => {
    gone.current = false
    refresh()
      .then((s) => { if (!gone.current && s.planTier !== 'free' && s.interval) setInterval(s.interval) })
      .catch((e) => { if (!gone.current) setError(e instanceof Error ? e.message : String(e)) })
    return () => { gone.current = true }
  }, [user.id])

  // The user row as well as the subscription: the admin panel grants a plan
  // by setting it there, with no subscription behind it.
  const paying = sub != null && sub.planTier !== 'free'
  const tier = paying ? sub.planTier : atLeastPro(user.planTier) ? (user.planTier as PaidTier) : 'free'

  const act = async (what: PaidTier | 'cancel', fn: () => Promise<void>) => {
    if (busy) return
    setBusy(what)
    setError(null)
    setMessage(null)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const buy = (to: PaidTier) => {
    if (!sub) return
    if (paying) {
      const ok = confirm(
        to === tier
          ? `Yearly ${planLabel(to)} starts today and replaces your monthly plan. What is left of this month is not refunded.`
          : `${planLabel(to)} starts today and replaces ${planLabel(tier)}. What is left of your current period is not refunded.`,
      )
      if (!ok) return
    }
    void act(to, async () => {
      const paid = await checkout(to, interval, sub.currency, { name: user.displayName, email: user.email }, `${planLabel(to)}, ${interval}`)
      if (!paid) return
      setMessage('Payment received. Turning your plan on…')
      let active = await verifyPayment(paid)
      for (let i = 0; !active && i < 10 && !gone.current; i++) {
        await new Promise((r) => setTimeout(r, 3000))
        active = await verifyPayment(paid)
      }
      await Promise.all([refresh(), checkAuth()])
      setMessage(
        active
          ? `You’re on ${planLabel(to)}. Thank you!`
          : 'Your bank is still confirming the payment. Your plan turns on by itself when it does.',
      )
    })
  }

  const cancel = () => {
    const until = sub?.status === 'active' && sub.currentPeriodEnd ? ` You keep it until ${day(sub.currentPeriodEnd)}.` : ''
    if (!confirm(`Cancel ${planLabel(tier)}?${until} You won’t be charged again.`)) return
    void act('cancel', async () => {
      await cancelSubscription()
      await Promise.all([refresh(), checkAuth()])
    })
  }

  if (!PAYMENTS_ENABLED && tier === 'free') return null

  const line = standing(sub)
  const shown = picked ?? (tier === 'free' ? 'pro' : tier)
  return (
    <div className="settings-section">
      <div className="settings-label">Plan</div>
      <div className="plan-now">
        <span className="plan-now-name">
          {planLabel(tier)}
          {paying && sub.interval ? `, ${sub.interval}` : ''}
        </span>
        {paying && !sub.cancelAtPeriodEnd && (
          <button className="ask-btn" disabled={busy != null} onClick={cancel}>
            {busy === 'cancel' ? 'Cancelling…' : 'Cancel plan'}
          </button>
        )}
      </div>
      {line && <p className="settings-dim">{line}</p>}

      {PAYMENTS_ENABLED && (
        <>
          <div className="plan-toggles">
            <div className="text-size" role="radiogroup" aria-label="Billing period">
              {(['monthly', 'yearly'] as const).map((i) => (
                <button
                  key={i}
                  role="radio"
                  aria-checked={interval === i}
                  className={'text-size-opt theme-opt' + (interval === i ? ' is-on' : '')}
                  onClick={() => setInterval(i)}
                >
                  {i === 'monthly' ? 'Monthly' : <>Yearly<span className="plan-wide">, 2 months free</span></>}
                </button>
              ))}
            </div>
            <div className="text-size plan-narrow" role="radiogroup" aria-label="Plan to show">
              {OFFERS.map((o) => (
                <button
                  key={o.tier}
                  role="radio"
                  aria-checked={shown === o.tier}
                  className={'text-size-opt theme-opt' + (shown === o.tier ? ' is-on' : '')}
                  onClick={() => setPicked(o.tier)}
                >
                  {planLabel(o.tier)}
                </button>
              ))}
            </div>
          </div>
          <div className="plan-cards">
            {OFFERS.map((o) => {
              const current = o.tier === tier && (!paying || sub.interval === interval)
              const up =
                RANK[o.tier] > RANK[tier] ||
                (paying && o.tier === tier && interval === 'yearly' && sub.interval === 'monthly')
              return (
                <div key={o.tier} className={'plan-card' + (o.tier === tier ? ' is-current' : '') + (o.tier === shown ? '' : ' is-unpicked')}>
                  <div className="plan-card-name">{planLabel(o.tier)}</div>
                  <div className="plan-card-price">
                    {/* Held back until the server says which currency, rather than
                        showing one price and then another. */}
                    {sub ? money(o.price[sub.currency][interval], sub.currency) : '…'}
                    <span>
                      {interval === 'monthly' ? ' a month' : ' a year'}
                      {interval === 'yearly' && <span className="plan-narrow">, 2 months free</span>}
                    </span>
                  </div>
                  <ul>
                    {o.points.map((p) => (
                      <li key={p}><Check width={13} height={13} /> {p}</li>
                    ))}
                  </ul>
                  {current ? (
                    <div className="plan-card-note">Your plan</div>
                  ) : up ? (
                    <button className="ask-btn primary" disabled={busy != null || sub == null} onClick={() => buy(o.tier)}>
                      {busy === o.tier ? 'Opening checkout…' : o.tier === tier ? 'Switch to yearly' : `Get ${planLabel(o.tier)}`}
                    </button>
                  ) : null}
                </div>
              )
            })}
          </div>
        </>
      )}
      {message && <p className="settings-dim" role="status">{message}</p>}
      {error && <div className="ask-error">{error}</div>}
    </div>
  )
}
