// Which Gemini model to call, and which to fall back to.
//
// One model meant one point of failure, and Google's catalogue moves under
// us in three different ways — all of them seen from this key:
//
//   - A model is listed and refuses anyway: gemini-2.5-flash and -flash-lite
//     answer 404, closed to new projects; gemma-4-31b-it answered 500 to
//     every call for weeks.
//   - A model is fine and then is not: on one probe, gemini-3.7-flash,
//     gemini-flash-latest and gemini-3-flash-preview all answered 503
//     UNAVAILABLE at once.
//   - A model runs out: AI Studio's free tier counts requests per model per
//     day, so the primary hitting its quota used to stop all generation
//     until midnight Pacific while every other model had its whole quota
//     unused.
//
// So calls walk an ordered chain and skip what is currently failing. "Based
// on availability" means two checks: the model is in Google's own listing
// for this key (refreshed hourly, so a retired model drops out by itself),
// and it has not failed recently — a failure benches it for as long as that
// kind of failure lasts.
//
// Order is set by quality: the Flash models newest first, then Flash-Lite,
// then Gemma. AI Studio's free tier (KnowBase project, rate-limit page):
//   Flash models         5 requests/min    20 requests/day each
//   Flash-Lite models   15 requests/min   500 requests/day each
// So the Flash models answer the first ~80 calls of a day and Flash-Lite
// carries the rest. Two things keep that from costing a reader time:
//
//   - A model that hits its daily cap is remembered in the usage log, not
//     only in memory, so no other instance asks it again before the reset.
//   - All Flash models together get one slice of a call's deadline
//     (isBestEffort, meter.ts). They think before answering and are often
//     overloaded: on a five-subtopic plan prompt 3.6-flash took 8-37s and
//     3.5-flash up to 26s, with 503s from 3.7 and 3.5, while the Flash-Lites
//     took 3-6s. Without the shared slice, two slow Flash models would use up
//     a 25s call before Flash-Lite was ever asked.
//
// gemma-4-26b-a4b-it stays the last resort, by speed (27s).
// Left out on purpose: gemma-4-31b-it (80s), gemini-3.8-flash (did not return
// valid JSON), gemini-flash-lite-latest (an alias, so most likely the same
// model and the same quota as the primary), and the 2.5 models (404).
//
// The per-minute limits matter as much as the daily ones: onboarding fires a
// plan and five drafts at once, which is already a 429 on the primary. That
// benches it for a minute, and the overflow goes to the next model rather
// than failing.
//
// GEMINI_MODEL, if set, is tried first. GEMINI_MODELS (comma-separated)
// replaces the chain. Both need a redeploy, like any env change.
//
// Most benching is per server instance, in memory: each instance learns
// within one failed call, and a 503 or a per-minute 429 is over quickly.
// Timeouts and daily caps are the exceptions, read from the usage log.
import { sql } from 'drizzle-orm'
import { db } from '../db/client.js'
import { QUOTA_TZ, SINCE_QUOTA_RESET } from '../usage/quotaWindow.js'

export const DEFAULT_MODEL_CHAIN = [
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemma-4-26b-a4b-it',
]

/** The Flash models: better answers, but slow and scarce, so they share one
 *  slice of a call's deadline instead of getting one each (meter.ts). */
export function isBestEffort(model: string): boolean {
  return /^gemini-.*flash/.test(model) && !model.includes('lite')
}

/** Failures that say "this model, right now" rather than "this request". A
 *  400 is the request — the next model would refuse it too — so it is not
 *  here, and neither is a timeout: the call's time is already spent. */
const FALLBACK_STATUSES = new Set([404, 429, 500, 502, 503, 504])

export function isFallbackStatus(status: number): boolean {
  return FALLBACK_STATUSES.has(status)
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** Model -> benched until (epoch ms). */
const benched = new Map<string, number>()

let listing: { at: number; names: Set<string> } | null = null
const LISTING_TTL = HOUR

/** Models to avoid that *any* instance found out about, from the usage log:
 *  those that timed out recently, and those out of requests until the reset.
 *
 *  Benching in memory is per instance, and a retry — which is what a reader
 *  does when a deck fails to build — often lands on a different one. That
 *  happened: two flashcard builds 28 seconds apart both went to the slow
 *  primary and both waited out 25 seconds. And with four models capped at 20
 *  requests a day at the front of the chain, every cold instance would ask
 *  all four again before reaching one that answers. meter.ts logs both, so
 *  the log is the shared memory. Cached briefly so this is one cheap query
 *  per ten seconds, not one per call.
 *
 *  Other refusals are not shared: they pass within a minute or two, and are
 *  fast enough to cost the next call almost nothing to rediscover. */
const SLOW_WINDOW_SECONDS = 120
/** Longer for the Flash models, whose slow spells last, and which have a
 *  fast model to hand over to. */
const BEST_EFFORT_SLOW_SECONDS = 600
interface SharedState { at: number; slow: Set<string>; capped: Set<string> }
let shared: SharedState = { at: 0, slow: new Set(), capped: new Set() }
async function sharedState(): Promise<SharedState> {
  if (Date.now() - shared.at < 10_000) return shared
  try {
    const r = await db.execute(sql`
      SELECT model, 'slow' AS why, extract(epoch FROM now() - max(created_at))::int AS age
      FROM usage_events
      WHERE event_type = 'llm_call' AND metadata->>'timedOut' = 'true'
        AND created_at > now() - ${BEST_EFFORT_SLOW_SECONDS} * interval '1 second'
        AND model IS NOT NULL
      GROUP BY model
      UNION ALL
      SELECT DISTINCT capped, 'capped', 0
      FROM usage_events, jsonb_array_elements_text(metadata->'dailyCapped') AS capped
      WHERE event_type = 'llm_call' AND created_at >= ${SINCE_QUOTA_RESET}
        AND jsonb_typeof(metadata->'dailyCapped') = 'array'
    `)
    const rows = r.rows as { model: string; why: string; age: number }[]
    shared = {
      at: Date.now(),
      slow: new Set(rows
        .filter((x) => x.why === 'slow' && x.age < (isBestEffort(x.model) ? BEST_EFFORT_SLOW_SECONDS : SLOW_WINDOW_SECONDS))
        .map((x) => x.model)),
      capped: new Set(rows.filter((x) => x.why === 'capped').map((x) => x.model)),
    }
  } catch {
    // The log being unreachable must not stop a model call.
    shared = { ...shared, at: Date.now() }
  }
  return shared
}

function dedupe(xs: string[]): string[] {
  return [...new Set(xs)]
}

/** The configured order: GEMINI_MODEL first if set, then GEMINI_MODELS or
 *  the default chain. Empty strings are ignored — `GEMINI_MODEL=` with no
 *  value is a real thing to find in an .env file, and read as a model name
 *  it sends a request for a model called "". */
export function configuredChain(): string[] {
  const fromEnv = (process.env.GEMINI_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const primary = (process.env.GEMINI_MODEL ?? '').trim()
  return dedupe([primary, ...(fromEnv.length ? fromEnv : DEFAULT_MODEL_CHAIN)].filter(Boolean))
}

/** The model a call starts with when nothing is benched. */
export function primaryModel(): string {
  return configuredChain()[0]
}

/** Models Google lists for this key as supporting generateContent, or null
 *  if that cannot be found out right now — in which case nothing is filtered
 *  on it, since a failed listing says nothing about the models. */
async function listedModels(apiKey: string): Promise<Set<string> | null> {
  if (listing && Date.now() - listing.at < LISTING_TTL) return listing.names
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${apiKey}`,
      { signal: AbortSignal.timeout(5000) },
    )
    if (!res.ok) return listing?.names ?? null
    const data = (await res.json()) as {
      models?: { name?: string; supportedGenerationMethods?: string[] }[]
    }
    const names = new Set(
      (data.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => (m.name ?? '').replace(/^models\//, ''))
        .filter(Boolean),
    )
    listing = { at: Date.now(), names }
    return names
  } catch {
    return listing?.names ?? null
  }
}

/**
 * The models to try, in order, for one call.
 *
 * `preferred` goes first when given — a caller that names a model is saying
 * "this one if you can", not "only this one"; a fixed model was exactly what
 * made a single outage total.
 *
 * Never empty. If every model is benched, all listed ones are returned
 * anyway: a bench that has outlived its outage is cheaper to find out about
 * than a call that fails without trying.
 */
export async function modelChain(apiKey: string, preferred?: string): Promise<string[]> {
  const chain = dedupe([preferred?.trim() ?? '', ...configuredChain()].filter(Boolean))
  const names = await listedModels(apiKey)
  const listed = names ? chain.filter((m) => names.has(m)) : chain
  // Nothing in the chain is listed at all: the listing is wrong or the chain
  // is, and either way trying is the only way to find out.
  const candidates = listed.length ? listed : chain
  const now = Date.now()
  const { slow, capped } = await sharedState()
  const ready = candidates.filter((m) => (benched.get(m) ?? 0) <= now && !slow.has(m) && !capped.has(m))
  // Models that timed out recently go last rather than away: if everything
  // is slow, the order they were tried in is as good as any.
  const rest = candidates.filter((m) => !ready.includes(m))
  return ready.length ? [...ready, ...rest] : candidates
}

/** Milliseconds until the next midnight in the provider's quota zone, where
 *  AI Studio's per-day counts reset. */
function msToQuotaReset(now = Date.now()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: QUOTA_TZ,
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(now))
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0)
  const elapsed = (get('hour') % 24) * 3600 + get('minute') * 60 + get('second')
  return Math.max(MINUTE, (24 * 3600 - elapsed) * 1000)
}

/** A refusal because the model's requests for the day are used up. Google
 *  names the quota in the body; a per-minute 429 does not mention a day. */
export function isDailyCap(failure: { status: number; body?: string }): boolean {
  return failure.status === 429 && /per\s*day|perday/i.test(failure.body ?? '')
}

/** Bench a model for as long as this kind of failure tends to last. */
export function reportModelFailure(model: string, failure: { status: number; body?: string } | 'timeout'): void {
  let ms: number
  if (failure === 'timeout') {
    ms = isBestEffort(model) ? BEST_EFFORT_SLOW_SECONDS * 1000 : 2 * MINUTE
  } else if (failure.status === 404) {
    // Not available to this key at all. The hourly listing usually catches
    // this first; a model that is listed and still 404s stays out longer.
    ms = 6 * HOUR
  } else if (failure.status === 429) {
    // A per-day quota is out until the reset; anything else is a per-minute
    // rate and comes back in a minute. Google names which in the body.
    ms = isDailyCap(failure) ? msToQuotaReset() : MINUTE
  } else if (failure.status >= 500) {
    ms = 2 * MINUTE
  } else {
    return
  }
  benched.set(model, Date.now() + ms)
}

/** A model that answered is a model that works; any bench it was on is over. */
export function reportModelSuccess(model: string): void {
  benched.delete(model)
}

/** The model a call would start with right now: the first in the chain not
 *  benched on this instance. For display — calls go through modelChain. */
export function currentModel(): string {
  const now = Date.now()
  const chain = configuredChain()
  return chain.find((m) => (benched.get(m) ?? 0) <= now) ?? chain[0]
}

/** For the admin panel: the configured chain with each model's state. */
export function chainStatus(): { model: string; benchedUntil: string | null }[] {
  const now = Date.now()
  return configuredChain().map((model) => {
    const until = benched.get(model) ?? 0
    return { model, benchedUntil: until > now ? new Date(until).toISOString() : null }
  })
}
