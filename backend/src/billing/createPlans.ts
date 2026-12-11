// Create the plans in catalog.ts at Razorpay, once per mode, and print the
// environment variables for them:
//
//   npm run billing:plans --workspace backend
//
// Uses whichever keys are in the environment — test keys make test plans,
// live keys live ones. Safe to run again: a plan that already matches on
// name, period, amount and currency is reused. Plans can't be deleted at Razorpay.
import Razorpay from 'razorpay'
import { OFFERS } from './catalog.js'

const key_id = process.env.RAZORPAY_KEY_ID
const key_secret = process.env.RAZORPAY_KEY_SECRET
if (!key_id || !key_secret) throw new Error('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be set')

const razorpay = new Razorpay({ key_id, key_secret })
const { items } = await razorpay.plans.all({ count: 100 })

console.log(`# Razorpay ${key_id.startsWith('rzp_live_') ? 'LIVE' : 'test'} mode`)
for (const o of OFFERS) {
  const name = `Rabbithole ${o.tier === 'max' ? 'Max' : 'Pro'} (${o.interval})`
  const found = items.find(
    (p) => p.item.name === name && p.period === o.interval && p.interval === 1 &&
      Number(p.item.amount) === o.amount && p.item.currency === o.currency,
  )
  const plan = found ?? (await razorpay.plans.create({
    period: o.interval,
    interval: 1,
    item: { name, amount: o.amount, currency: o.currency },
  }))
  console.log(`${o.env}=${plan.id}`)
}
