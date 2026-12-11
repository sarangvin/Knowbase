// Rule checks for the streak and the tier limits. Pure: no database, no
// network. Run by scripts/validate-deploy.sh, or on its own:
//   DATABASE_URL=postgres://x@localhost/none npx tsx scripts/streak-rules.mts
import { computeStreak } from '../backend/src/usage/streak.ts'
import { limitsFor, tierOf, NEW_ACCOUNTS_DAILY_MODEL_CALLS } from '../backend/src/plans.ts'
import { DEFAULT_MODEL_CHAIN, configuredChain, isBestEffort, isDailyCap } from '../backend/src/llm/models.ts'

let failed = 0
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`)
}

const T = '2026-10-06'
const d = (n: number) => {
  const x = new Date(`${T}T00:00:00Z`)
  x.setUTCDate(x.getUTCDate() - n)
  return x.toISOString().slice(0, 10)
}
const streak = (ago: number[]) => computeStreak(new Set(ago.map(d)), T)

// [name, days-ago the goal was met, expected]
const cases: [string, number[], { days: number; todayDone: boolean; freezes: number; frozen: number }][] = [
  ['no activity', [], { days: 0, todayDone: false, freezes: 2, frozen: 0 }],
  ['today only', [0], { days: 1, todayDone: true, freezes: 2, frozen: 0 }],
  ['yesterday only: today pending is not a miss', [1], { days: 1, todayDone: false, freezes: 2, frozen: 0 }],
  ['three straight days', [0, 1, 2], { days: 3, todayDone: true, freezes: 2, frozen: 0 }],
  ['one missed day is frozen, not counted', [0, 1, 3, 4], { days: 4, todayDone: true, freezes: 1, frozen: 1 }],
  ['two missed days spend both freezes', [0, 3, 4], { days: 3, todayDone: true, freezes: 0, frozen: 2 }],
  ['three missed days in a row end it', [0, 4, 5], { days: 1, todayDone: true, freezes: 0, frozen: 0 }],
  ['third separate miss with no refill ends it', [0, 2, 4, 6, 7], { days: 1, todayDone: true, freezes: 0, frozen: 0 }],
  ['seven kept days earn one freeze back', [0, 1, 2, 3, 4, 5, 6, 8, 10, 11], { days: 10, todayDone: true, freezes: 1, frozen: 2 }],
  ['gap up to yesterday, today pending, still alive', [3, 4, 5], { days: 3, todayDone: false, freezes: 0, frozen: 2 }],
]
for (const [name, ago, want] of cases) {
  const got = streak(ago)
  const have = { days: got.days, todayDone: got.todayDone, freezes: got.freezes, frozen: got.frozen.length }
  check(`streak: ${name}`, JSON.stringify(have) === JSON.stringify(want), `got ${JSON.stringify(have)} want ${JSON.stringify(want)}`)
}
check('streak: never holds more than 2 freezes', streak(Array.from({ length: 30 }, (_, i) => i)).freezes === 2)

// Bonus freezes count inside the cap of two, from the day they were granted.
const withBonus = (ago: number[], start: number, fromAgo: number) =>
  computeStreak(new Set(ago.map(d)), T, { count: 1, from: d(fromAgo), start })
const fb = (s: ReturnType<typeof computeStreak>) => `${s.freezes}/${s.maxFreezes}`
check('bonus: new account (starts with 0) shows 1/2', fb(withBonus([0], 0, 0)) === '1/2', fb(withBonus([0], 0, 0)))
check('bonus: holding 2 already stays 2/2, never 3', fb(withBonus([0, 1, 2], 2, 2)) === '2/2', fb(withBonus([0, 1, 2], 2, 2)))
check('bonus: 30 straight days with a bonus still caps at 2', withBonus(Array.from({ length: 30 }, (_, i) => i), 2, 20).freezes === 2)
{
  // Started with none, bonus on day 3-ago, missed 2-ago: the bonus covers it.
  const s = withBonus([0, 1, 3], 0, 3)
  check('bonus: covers a miss after the grant', s.days === 3 && s.frozen.length === 1 && s.freezes === 0, JSON.stringify(s))
}
{
  // Missed 2-ago, bonus granted 1-ago: too late for that miss.
  const s = withBonus([0, 1, 3], 0, 1)
  check('bonus: does not cover a miss before the grant', s.days === 2 && s.frozen.length === 0, JSON.stringify(s))
}

// Tier limits: collections/day, grown notes/day, Ask AI/day.
const lim = (t: string) => {
  const l = limitsFor(t)
  return [l.newCollectionsPerDay, l.newNotesPerDay, l.askAiPerDay].join('/')
}
check('limits: new = 2/6/5', lim('new') === '2/6/5', lim('new'))
check('limits: free = 5/20/10', lim('free') === '5/20/10', lim('free'))
check('limits: pro is unlimited', !Number.isFinite(limitsFor('pro').newNotesPerDay))
check('limits: shared new-account pool = 300', NEW_ACCOUNTS_DAILY_MODEL_CALLS === 300)
check('tier: unapproved is new', tierOf({ accessApproved: false, planTier: 'free' }) === 'new')
check('tier: approved is its plan', tierOf({ accessApproved: true, planTier: 'pro' }) === 'pro')
check('tier: pro wins even unapproved (admin grant)', tierOf({ accessApproved: false, planTier: 'pro' }) === 'pro')
check('tier: max wins even unapproved (admin grant)', tierOf({ accessApproved: false, planTier: 'max' }) === 'max')
check('sources: free and new cannot, pro can once, max can again',
  limitsFor('free').sourcesPerDay === 0 && limitsFor('new').sourcesPerDay === 0 &&
  limitsFor('pro').sourcesPerDay > 0 && !limitsFor('pro').recheckSources &&
  limitsFor('max').sourcesPerDay > 0 && limitsFor('max').recheckSources)

// Model fallback chain.
delete process.env.GEMINI_MODEL
delete process.env.GEMINI_MODELS
const tiers = configuredChain().map((m) => (isBestEffort(m) ? 0 : m.startsWith('gemini-') ? 1 : 2))
check('models: Flash first, then Flash-Lite, then Gemma', tiers.every((t, i) => i === 0 || t >= tiers[i - 1]) && new Set(tiers).size === 3, configuredChain().join(' '))
check('models: a per-day 429 is a daily cap, a per-minute one is not',
  isDailyCap({ status: 429, body: '"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"' }) &&
  !isDailyCap({ status: 429, body: '"quotaId": "GenerateRequestsPerMinutePerProjectPerModel-FreeTier"' }))
check('models: chain has no duplicates', new Set(DEFAULT_MODEL_CHAIN).size === DEFAULT_MODEL_CHAIN.length)
process.env.GEMINI_MODEL = ''
check('models: empty GEMINI_MODEL is ignored, not sent as ""', !configuredChain().includes(''))
process.env.GEMINI_MODEL = 'x-model'
check('models: GEMINI_MODEL goes first', configuredChain()[0] === 'x-model')

console.log(failed ? `\n${failed} FAILED` : '\nall rule checks passed')
process.exit(failed ? 1 : 0)
