// Owner-only visibility into every user's vault and usage, per the product
// requirement that "each user's vault and usage should be trackable" by the
// owner. Raw SQL for the list query — the aggregate joins (note counts,
// storage bytes, this-month LLM call counts) are more readable hand-written
// than fought through the query builder.
import { currentModel, chainStatus } from '../llm/models.js'
import { Router } from 'express'
import { sql, eq, desc } from 'drizzle-orm'
import { db } from '../db/client.js'
import { SINCE_QUOTA_RESET, secondsToQuotaReset } from '../usage/quotaWindow.js'
import { users, usageEvents, subscriptions, onboardingJobs } from '../db/schema.js'
import { waitUntil } from '@vercel/functions'
import { runOnboarding } from '../onboarding/run.js'
import { queueDepth, drainQueue, reconcileQueue } from '../onboarding/queue.js'
import { requireOwner } from '../auth/session.js'
import { getGlobalVaultId } from '../vault/spaces.js'
import { ANON_LIMITS, isPlanTier, PLAN_TIERS } from '../plans.js'
import { asyncHandler } from '../middleware/asyncHandler.js'

export const adminRouter = Router()
adminRouter.use(requireOwner)

const MAX_PAGE_SIZE = 100

// Sortable columns of the users list. Sorting happens here rather than in the
// browser because the list is paged: the browser only ever holds one page.
// The request picks a key from this map, so nothing it sends reaches the SQL.
const USER_SORTS = new Map([
  ['email', sql`lower(u.email)`],
  // By tier, not alphabetically.
  ['plan', sql`CASE u.plan_tier WHEN 'free' THEN 0 WHEN 'pro' THEN 1 WHEN 'max' THEN 2 END`],
  ['notes', sql`COALESCE(nc.note_count, 0)`],
  ['completed', sql`COALESCE(nc.reviewed_count, 0)`],
  ['storage', sql`COALESCE(nc.storage_bytes, 0)`],
  ['llm_calls', sql`COALESCE(lc.llm_calls, 0)`],
  ['joined', sql`u.created_at`],
  ['last_login', sql`u.last_login_at`],
])

adminRouter.get('/users', asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Number(req.query.pageSize) || 20))
  const offset = (page - 1) * pageSize
  const sortBy = USER_SORTS.get(String(req.query.sort)) ?? sql`u.created_at`
  const direction = req.query.dir === 'asc' ? sql`ASC` : sql`DESC`

  const result = await db.execute(sql`
    SELECT
      u.id, u.email, u.display_name, u.role, u.plan_tier, u.created_at, u.last_login_at,
      COALESCE(nc.note_count, 0)::int AS note_count,
      COALESCE(nc.topic_count, 0)::int AS topic_count,
      COALESCE(nc.reviewed_count, 0)::int AS reviewed_count,
      COALESCE(nc.storage_bytes, 0)::bigint AS storage_bytes,
      COALESCE(lc.llm_calls, 0)::int AS llm_calls_this_month
    FROM users u
    LEFT JOIN vaults v ON v.owner_user_id = u.id AND v.kind = 'personal'
    LEFT JOIN (
      SELECT vault_id,
             count(*) AS note_count,
             -- "Completed" is a topic note with a real review date. The same
             -- test the review control, the ranking, the quiz and the
             -- flashcard deck make, so the number here means what it means
             -- everywhere else. Topics only: dashboards and _config are not
             -- notes anybody completes, and counting them would make the
             -- column read higher than the app ever will.
             count(*) FILTER (WHERE path LIKE 'Automated Graph/%/Topics/%') AS topic_count,
             count(*) FILTER (
               WHERE path LIKE 'Automated Graph/%/Topics/%'
                 AND content ~ '(?n)^last_reviewed: *[0-9]'
             ) AS reviewed_count,
             sum(size_bytes) AS storage_bytes
      FROM notes GROUP BY vault_id
    ) nc ON nc.vault_id = v.id
    LEFT JOIN (
      SELECT user_id, count(*) AS llm_calls
      FROM usage_events
      WHERE event_type = 'llm_call' AND created_at >= date_trunc('month', now())
      GROUP BY user_id
    ) lc ON lc.user_id = u.id
    -- Most users tie on most columns, so the id makes the order total:
    -- without it a user could show on two pages, or on none.
    ORDER BY ${sortBy} ${direction} NULLS LAST, u.created_at DESC, u.id
    LIMIT ${pageSize} OFFSET ${offset}
  `)

  const [{ count }] = (await db.execute(sql`SELECT count(*)::int AS count FROM users`)).rows as { count: number }[]

  res.json({ users: result.rows, page, pageSize, total: count })
}))

// Sign-in log: every account that has actually authenticated, with the
// email-verification claim Google made at that account's most recent login.
//
// `last_login_at IS NOT NULL` is the "has logged in" filter. Today it matches
// every row, because the OAuth callback is the only thing that creates users
// and it always stamps the column — but that's an implementation detail of
// one code path, not a schema guarantee, so the query states the requirement
// rather than assuming it.
//
// email_verified is three-valued and is rendered that way: true / false /
// null, where null means no verification claim has been observed for that
// account yet (a row predating the column, not yet re-authenticated). It is
// deliberately not collapsed into a boolean.
adminRouter.get('/signins', asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Number(req.query.pageSize) || 20))
  const offset = (page - 1) * pageSize

  const result = await db.execute(sql`
    SELECT
      u.id, u.email, u.email_verified, u.display_name, u.role,
      u.access_approved, u.access_approved_at, u.access_requested_at, u.requested_topic,
      u.created_at, u.last_login_at,
      COALESCE(lg.login_count, 0)::int AS login_count
    FROM users u
    LEFT JOIN (
      SELECT user_id, count(*) AS login_count
      FROM usage_events WHERE event_type = 'login' GROUP BY user_id
    ) lg ON lg.user_id = u.id
    WHERE u.last_login_at IS NOT NULL
    ORDER BY u.last_login_at DESC
    LIMIT ${pageSize} OFFSET ${offset}
  `)

  const [counts] = (await db.execute(sql`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE email_verified IS TRUE)::int  AS verified,
      count(*) FILTER (WHERE email_verified IS FALSE)::int AS unverified,
      count(*) FILTER (WHERE email_verified IS NULL)::int  AS unknown,
      count(*) FILTER (WHERE access_approved)::int         AS approved,
      count(*) FILTER (
        WHERE NOT access_approved AND access_requested_at IS NOT NULL
      )::int AS pending
    FROM users WHERE last_login_at IS NOT NULL
  `)).rows as {
    total: number; verified: number; unverified: number; unknown: number
    approved: number; pending: number
  }[]

  res.json({ signins: result.rows, page, pageSize, ...counts })
}))

// Grant or revoke early access. Body: { approved: boolean }.
//
// An owner's own row is refused rather than silently ignored: resolveSession
// forces accessApproved true for owners, so a "revoked" owner would still
// have full access and the admin table would show a state that isn't real.
// Vault concepts: what each user actually has in their vault, one row per
// space ("Automated Graph/<Space>/…"). A user with several spaces gets
// several rows; a signed-up user with an empty vault still gets one, because
// "signed up and never generated anything" is the single most useful thing
// this table can tell you.
//
// Two different notions of "first used", deliberately kept apart:
//   • vault_created  — exact. When their personal vault row was created.
//   • first_seen     — approximate. notes has only mtime, no created_at, so
//     this is the oldest surviving note timestamp for that space. Editing
//     every note in a space drags it forward. Labelled as such in the UI
//     rather than presented as a creation date it cannot be.
adminRouter.get('/spaces', asyncHandler(async (_req, res) => {
  const result = await db.execute(sql`
    SELECT
      u.id            AS user_id,
      u.email,
      u.role,
      u.access_approved,
      v.created_at    AS vault_created,
      sp.space,
      COALESCE(sp.n, 0)::int AS note_count,
      sp.first_seen,
      sp.last_updated
    FROM users u
    LEFT JOIN vaults v
      ON v.owner_user_id = u.id AND v.kind = 'personal'
    LEFT JOIN LATERAL (
      SELECT
        split_part(substring(n.path FROM char_length('Automated Graph/') + 1), '/', 1) AS space,
        count(*)                AS n,
        min(n.mtime)            AS first_seen,
        max(n.mtime)            AS last_updated
      FROM notes n
      -- Two slashes after the root: a file sitting directly under
      -- "Automated Graph/" is not a space, matching spaceOf().
      WHERE n.vault_id = v.id AND n.path LIKE 'Automated Graph/%/%'
      GROUP BY 1
    ) sp ON TRUE
    ORDER BY sp.last_updated DESC NULLS LAST, u.email
  `)

  // The corpus is not any one user's, so it is reported separately rather
  // than as a row that would imply somebody owns it.
  const [library] = (await db.execute(sql`
    SELECT
      count(DISTINCT split_part(substring(n.path FROM char_length('Automated Graph/') + 1), '/', 1))::int AS spaces,
      count(*)::int AS notes
    FROM notes n
    JOIN vaults v ON v.id = n.vault_id
    WHERE v.kind = 'global' AND n.path LIKE 'Automated Graph/%/%'
  `)).rows as { spaces: number; notes: number }[]

  // Demo traffic has no vault and no space, so it cannot be a row in the
  // table above — it is reported alongside it instead.
  const [demo] = (await db.execute(sql`
    SELECT
      COALESCE(count(e.id), 0)::int AS visits,
      max(e.created_at)             AS last_visit
    FROM users u
    LEFT JOIN usage_events e ON e.user_id = u.id AND e.event_type LIKE 'demo_%'
    WHERE u.email = 'demo@rabbithole.invalid'
  `)).rows as { visits: number; last_visit: string | null }[]

  res.json({ rows: result.rows, library, demo: demo ?? { visits: 0, last_visit: null } })
}))

// Model usage against the provider's published limits.
//
// Google exposes no API for the figures on its own rate-limit dashboard, so
// this is OUR measured consumption, computed from usage_events — not a read
// of Google's counters. It tracks closely because this key has one caller,
// but it will undercount anything that bypassed the meter and it knows
// nothing about usage from outside this app.
//
// Limits are transcribed from the provider console for the free tier and are
// not discoverable at runtime either; they change when the tier changes, and
// a wrong number here is a wrong number on the dashboard.
const MODEL_LIMITS: Record<string, { rpm: number; tpm: number; rpd: number }> = {
  // Free tier, from AI Studio's rate-limit page for this project.
  'gemini-3.5-flash-lite': { rpm: 15, tpm: 250_000, rpd: 500 },
  'gemini-3.1-flash-lite': { rpm: 15, tpm: 250_000, rpd: 500 },
  'gemini-3.5-flash': { rpm: 5, tpm: 250_000, rpd: 20 },
  'gemini-3.6-flash': { rpm: 5, tpm: 250_000, rpd: 20 },
  'gemini-3.7-flash': { rpm: 5, tpm: 250_000, rpd: 20 },
  'gemini-3-flash-preview': { rpm: 5, tpm: 250_000, rpd: 20 },
  'gemma-4-26b-a4b-it': { rpm: 30, tpm: 16_000, rpd: 14_400 },
  'gemma-4-31b-it': { rpm: 30, tpm: 16_000, rpd: 14_400 },
}

adminRouter.get('/usage', asyncHandler(async (_req, res) => {
  // RPM is a rolling window; RPD is not.
  //
  // "Requests in the last minute" is what a per-minute limit constrains, and
  // a bucket that reset on the minute would read as zero right after a
  // burst. But the daily quota is not rolling at all — Gemini resets RPD at
  // midnight Pacific — so counting the last 24 hours reported spend the
  // provider had already forgiven, and the dashboard said the ceiling was
  // nearly gone while the real figure was two thirds of that. See
  // usage/quotaWindow.ts.
  const rows = (await db.execute(sql`
    SELECT
      COALESCE(model, 'unknown') AS model,
      count(*) FILTER (WHERE created_at > now() - interval '1 minute')::int  AS rpm,
      COALESCE(sum(COALESCE(input_tokens,0) + COALESCE(output_tokens,0))
        FILTER (WHERE created_at > now() - interval '1 minute'), 0)::int      AS tpm,
      count(*) FILTER (WHERE created_at >= ${SINCE_QUOTA_RESET})::int         AS rpd,
      count(*)::int                                                           AS total,
      max(created_at)                                                         AS last_call
    FROM usage_events
    WHERE event_type = 'llm_call'
    GROUP BY 1
    ORDER BY rpd DESC, total DESC
  `)).rows as { model: string; rpm: number; tpm: number; rpd: number; total: number; last_call: string | null }[]

  // What the calls were for, so a day that burns the quota can be explained
  // rather than just observed. Same window as RPD above, because the point
  // of this list is to account for that number.
  const bySource = (await db.execute(sql`
    SELECT COALESCE(metadata->>'source', 'direct') AS source, count(*)::int AS calls
    FROM usage_events
    WHERE event_type = 'llm_call' AND created_at >= ${SINCE_QUOTA_RESET}
    GROUP BY 1 ORDER BY calls DESC
  `)).rows as { source: string; calls: number }[]
  // Signed-out visitors' topics have no user to log a usage_event against,
  // so their calls are counted on anon_tries instead. Shown here so this
  // list still accounts for the key's day; they are not in the model rows.
  const visitorCalls = await anonCallsToday()
  if (visitorCalls > 0) {
    bySource.push({ source: 'visitor topics (signed out, not in rows above)', calls: visitorCalls })
    bySource.sort((a, b) => b.calls - a.calls)
  }

  // How often each model refused and was skipped today. Benching is per
  // instance and forgotten on a cold start; this is the record of it across
  // all of them, from the fellBackFrom the meter logs on each call.
  const skips = (await db.execute(sql`
    SELECT skipped AS model, count(*)::int AS n
    FROM usage_events, jsonb_array_elements_text(metadata->'fellBackFrom') AS skipped
    WHERE event_type = 'llm_call' AND created_at >= ${SINCE_QUOTA_RESET}
      AND jsonb_typeof(metadata->'fellBackFrom') = 'array'
    GROUP BY 1
  `)).rows as { model: string; n: number }[]
  const skippedToday = new Map(skips.map((r) => [r.model, r.n]))

  res.json({
    models: rows.map((r) => ({ ...r, limits: MODEL_LIMITS[r.model] ?? null })),
    bySource,
    // So the UI never has to guess which row is the one currently in use —
    // the first in the fallback chain that this instance has not benched.
    activeModel: currentModel(),
    // The whole chain in order: whether this instance has a model benched
    // and until when, its daily limit, and how often it was skipped today.
    modelChain: chainStatus().map((c) => ({
      ...c,
      limits: MODEL_LIMITS[c.model] ?? null,
      skippedToday: skippedToday.get(c.model) ?? 0,
    })),
    // So the RPD column can say what day it is counting, and how long is
    // left of it.
    quotaResetsInSeconds: await secondsToQuotaReset(),
    // Outstanding drafting work. A queue you cannot see the depth of is one
    // you find out about when a user reports a note that never filled in.
    queue: await queueDepth(),
  })
}))

/** The draft queue, row by row.
 *
 *  Model usage shows three numbers (waiting / in flight / given up on), which
 *  answers "is anything stuck" and nothing else. When something *is* stuck the
 *  next questions are always whose note it is, how many attempts it has burnt
 *  and what the last error said — and those only exist in the rows.
 *
 *  Done rows are kept to the last 20: the queue's recent history is how you
 *  tell "nothing is running because it is all finished" from "nothing is
 *  running because nothing has run in an hour".
 */
/** Every note finished in the last 24 hours, newest first.
 *
 *  Read from `usage_events`, not from the notes themselves: `last_reviewed`
 *  is a date, because the vault is also an Obsidian vault people read, so
 *  the note can say *that* a topic was finished today but never *when*. The
 *  event is the only record of the moment.
 *
 *  Twenty-four hours because that is the window that answers the question
 *  this is for — is anybody actually using it today — and because a log with
 *  no horizon becomes a table scan eventually. Older events are not deleted;
 *  they are simply not what this asks for.
 */
adminRouter.get('/completions', asyncHandler(async (_req, res) => {
  const rows = (await db.execute(sql`
    SELECT e.created_at, u.email, u.display_name,
           e.metadata->>'space'      AS space,
           e.metadata->>'title'      AS title,
           e.metadata->>'path'       AS path,
           e.metadata->>'confidence' AS confidence,
           e.metadata->>'interest'   AS interest
    FROM usage_events e
    JOIN users u ON u.id = e.user_id
    WHERE e.event_type = 'note_review'
      AND e.created_at > now() - interval '24 hours'
    ORDER BY e.created_at DESC
    LIMIT 500
  `)).rows

  // Counted over the same window, so the header and the list cannot
  // disagree about how many there were.
  const byUser = (await db.execute(sql`
    SELECT u.email, count(*)::int AS n
    FROM usage_events e
    JOIN users u ON u.id = e.user_id
    WHERE e.event_type = 'note_review'
      AND e.created_at > now() - interval '24 hours'
    GROUP BY 1
    ORDER BY 2 DESC
  `)).rows

  res.json({ rows, byUser })
}))

/** Who listens to notes (voice/log.ts): the last 7 days summed, and the last
 *  200 plays and requests. Our own are listed but left out of the sums. */
adminRouter.get('/listening', asyncHandler(async (_req, res) => {
  const [week] = (await db.execute(sql`
    SELECT count(*) FILTER (WHERE l.action = 'play')::int                          AS plays,
           count(DISTINCT coalesce(l.user_id::text, l.visitor)) FILTER (WHERE l.action = 'play')::int AS listeners,
           count(DISTINCT l.user_id) FILTER (WHERE l.action = 'play')::int         AS signed_in,
           count(*) FILTER (WHERE l.action = 'request')::int                       AS requests,
           coalesce(sum(l.seconds), 0)::int                                        AS seconds,
           round(100 * avg(l.seconds::numeric / nullif(v.seconds, 0)) FILTER (WHERE l.action = 'play'))::int AS heard_pct
    FROM voice_log l
    LEFT JOIN voiceovers v ON v.path = l.path
    WHERE NOT l.internal AND l.created_at > now() - interval '7 days'
  `)).rows
  const [recordings] = (await db.execute(sql`
    SELECT count(*) FILTER (WHERE status = 'ready')::int                    AS ready,
           count(*) FILTER (WHERE status IN ('queued', 'rendering'))::int   AS waiting,
           count(*) FILTER (WHERE status = 'failed')::int                   AS failed,
           coalesce(sum(bytes), 0)::float8                                  AS bytes
    FROM voiceovers
  `)).rows
  const rows = (await db.execute(sql`
    SELECT l.id, l.created_at, l.path, l.action, l.seconds, l.internal,
           u.email, left(l.visitor, 8) AS visitor, v.seconds AS total, v.status
    FROM voice_log l
    LEFT JOIN users u ON u.id = l.user_id
    LEFT JOIN voiceovers v ON v.path = l.path
    ORDER BY l.created_at DESC
    LIMIT 200
  `)).rows
  res.json({ week, recordings, rows })
}))

async function anonCallsToday(): Promise<number> {
  const r = (await db.execute(sql`
    SELECT coalesce(sum(model_calls), 0)::int AS n FROM anon_tries WHERE created_at >= ${SINCE_QUOTA_RESET}
  `)).rows as { n: number }[]
  return r[0]?.n ?? 0
}

/**
 * Topics typed on the homepage by somebody not signed in (onboarding/
 * tryTopic.ts): today's spend against ANON_LIMITS, and the last 100 rows.
 *
 * Refusals are not rows (nothing was written), so they are counted from the
 * try_refused_* pixels over the last 24 hours. Visitors are a keyed hash of
 * the address, shortened here: enough to see one person trying twice, not
 * enough to be anything else.
 */
adminRouter.get('/visitors', asyncHandler(async (_req, res) => {
  const [today] = (await db.execute(sql`
    SELECT count(*)::int                                            AS topics,
           count(*) FILTER (WHERE ready_at IS NOT NULL)::int        AS readable,
           count(*) FILTER (WHERE status = 'failed')::int           AS failed,
           count(DISTINCT visitor)::int                             AS visitors,
           coalesce(sum(model_calls), 0)::int                       AS calls,
           round(avg(extract(epoch FROM ready_at - created_at)))::int AS avg_ready_s,
           max(extract(epoch FROM ready_at - created_at))::int      AS max_ready_s
    FROM anon_tries
    WHERE created_at >= ${SINCE_QUOTA_RESET}
  `)).rows as {
    topics: number; readable: number; failed: number; visitors: number; calls: number
    avg_ready_s: number | null; max_ready_s: number | null
  }[]

  const keyCalls = (await db.execute(sql`
    SELECT count(*)::int AS n FROM usage_events
    WHERE event_type = 'llm_call' AND created_at >= ${SINCE_QUOTA_RESET}
  `)).rows as { n: number }[]

  const refusals = (await db.execute(sql`
    SELECT name, coalesce(sum(count), 0)::int AS n
    FROM pixels
    WHERE name LIKE 'try_refused_%' AND hour > date_trunc('hour', now()) - interval '24 hours'
    GROUP BY name
  `)).rows as { name: string; n: number }[]

  const rows = (await db.execute(sql`
    SELECT id, created_at, topic, space, status, model_calls, error,
           left(visitor, 8) AS visitor,
           coalesce(jsonb_array_length(titles), 0)::int            AS planned,
           extract(epoch FROM ready_at - created_at)::int          AS ready_s,
           extract(epoch FROM updated_at - created_at)::int        AS total_s
    FROM anon_tries
    ORDER BY created_at DESC
    LIMIT 100
  `)).rows

  // How many of each planned collection's notes made it into the library.
  const spaces = [...new Set(rows.map((r) => r.space).filter((s): s is string => typeof s === 'string'))]
  const written = new Map<string, number>()
  const globalVaultId = await getGlobalVaultId()
  if (spaces.length && globalVaultId) {
    const counts = (await db.execute(sql`
      SELECT split_part(n.path, '/', 2) AS space, count(*)::int AS n
      FROM notes n
      WHERE n.vault_id = ${globalVaultId}
        AND n.path LIKE '%/Topics/%'
        AND split_part(n.path, '/', 2) IN (${sql.join(spaces.map((s) => sql`${s}`), sql`, `)})
      GROUP BY 1
    `)).rows as { space: string; n: number }[]
    for (const c of counts) written.set(c.space, c.n)
  }

  res.json({
    limits: ANON_LIMITS,
    today: { ...today, keyCalls: keyCalls[0]?.n ?? 0 },
    quotaResetsInSeconds: await secondsToQuotaReset(),
    refusals: Object.fromEntries(refusals.map((r) => [r.name.replace('try_refused_', ''), r.n])),
    rows: rows.map((r) => ({ ...r, written: typeof r.space === 'string' ? written.get(r.space) ?? 0 : 0 })),
  })
}))

/**
 * Funnel checkpoints (usage/pixel.ts): anonymous per-hour counters, summed
 * over the last 24 hours, the 24 before them for comparison, and the last 7
 * days. Hours are whole buckets, so "last 24 hours" is the current hour plus
 * the 23 before it.
 */
adminRouter.get('/pixels', asyncHandler(async (_req, res) => {
  const rows = (await db.execute(sql`
    SELECT name,
           coalesce(sum(count) FILTER (WHERE hour >  date_trunc('hour', now()) - interval '24 hours'), 0)::int AS last_24h,
           coalesce(sum(count) FILTER (WHERE hour <= date_trunc('hour', now()) - interval '24 hours'
                                       AND hour >  date_trunc('hour', now()) - interval '48 hours'), 0)::int AS prev_24h,
           sum(count)::int AS last_7d
    FROM pixels
    WHERE hour > date_trunc('hour', now()) - interval '7 days'
    GROUP BY name
  `)).rows
  res.json({ rows })
}))

/**
 * Retention by signup week. A "visit day" is any day (IST) with a login, an
 * app load, a note opened or finished, a new collection, a quiz or a deck.
 * Owners are left out: their own use would swamp everyone else's.
 */
adminRouter.get('/retention', asyncHandler(async (_req, res) => {
  const presence = sql`
    SELECT user_id, created_at FROM usage_events
      WHERE event_type IN ('login', 'note_review', 'note_skip', 'note_open')
         OR (event_type = 'vault_sync' AND metadata IS NULL)
    UNION ALL SELECT user_id, created_at FROM collection_starts
    UNION ALL SELECT user_id, created_at FROM quizzes
    UNION ALL SELECT user_id, created_at FROM flashcard_decks
    UNION ALL SELECT id, last_seen_at FROM users WHERE last_seen_at IS NOT NULL`
  const perUser = sql`
    WITH p AS (${presence}),
    ud AS (
      SELECT DISTINCT p.user_id, (p.created_at AT TIME ZONE 'Asia/Kolkata')::date AS d,
             (u.created_at AT TIME ZONE 'Asia/Kolkata')::date AS sd
      FROM p JOIN users u ON u.id = p.user_id WHERE u.role <> 'owner'
    )
    SELECT u.id, (u.created_at AT TIME ZONE 'Asia/Kolkata')::date AS sd, u.signup_ref,
           u.email_opted_out_at IS NOT NULL AS unsub,
           u.email_ready_sent_at IS NOT NULL AS ready_sent,
           u.email_next_sent_at IS NOT NULL AS next_sent,
           (SELECT count(DISTINCT d) FROM ud WHERE ud.user_id = u.id) AS days,
           (SELECT min(d) FROM ud WHERE ud.user_id = u.id AND d > ud.sd) AS second_d,
           EXISTS (SELECT 1 FROM usage_events e WHERE e.user_id = u.id AND e.event_type = 'note_open') AS opened,
           EXISTS (SELECT 1 FROM usage_events e WHERE e.user_id = u.id AND e.event_type = 'note_review') AS finished
    FROM users u WHERE u.role <> 'owner'`

  const cohorts = (await db.execute(sql`
    WITH x AS (${perUser})
    SELECT to_char(date_trunc('week', sd), 'YYYY-MM-DD') AS week,
           count(*)::int AS users,
           count(*) FILTER (WHERE second_d = sd + 1)::int AS d1,
           count(*) FILTER (WHERE second_d <= sd + 7)::int AS w1,
           count(*) FILTER (WHERE second_d IS NOT NULL)::int AS returned,
           count(*) FILTER (WHERE days >= 3)::int AS three_days,
           count(*) FILTER (WHERE opened)::int AS opened,
           count(*) FILTER (WHERE finished)::int AS finished,
           count(*) FILTER (WHERE ready_sent)::int AS ready_sent,
           count(*) FILTER (WHERE next_sent)::int AS next_sent,
           count(*) FILTER (WHERE unsub)::int AS unsubscribed
    FROM x GROUP BY 1 ORDER BY 1 DESC
  `)).rows
  const sources = (await db.execute(sql`
    WITH x AS (${perUser})
    SELECT coalesce(signup_ref, '(none)') AS ref, count(*)::int AS users,
           count(*) FILTER (WHERE second_d IS NOT NULL)::int AS returned,
           count(*) FILTER (WHERE finished)::int AS finished
    FROM x GROUP BY 1 ORDER BY 2 DESC
  `)).rows
  res.json({ cohorts, sources })
}))

/**
 * Cold starts: one row per API function instance (usage/instances.ts).
 *
 * Boot CPU is what a cold start costs; total CPU is everything that instance
 * did, boot included. Their ratio is the answer to "how much of the Vercel
 * Active CPU allowance goes on starting up rather than on work".
 */
adminRouter.get('/instances', asyncHandler(async (_req, res) => {
  const summary = async (interval: string) =>
    (await db.execute(sql`
      SELECT count(*)::int AS cold_starts,
             coalesce(sum(boot_cpu_ms), 0)::int AS boot_cpu_ms,
             coalesce(round(avg(boot_cpu_ms)), 0)::int AS avg_boot_cpu_ms,
             coalesce(round(avg(boot_wall_ms)), 0)::int AS avg_boot_wall_ms,
             coalesce(sum(cpu_ms), 0)::int AS cpu_ms,
             coalesce(sum(requests), 0)::int AS requests
      FROM function_instances
      WHERE started_at > now() - ${sql.raw(`interval '${interval}'`)}
    `)).rows[0]

  const byDay = (await db.execute(sql`
    SELECT to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
           count(*)::int AS cold_starts,
           sum(boot_cpu_ms)::int AS boot_cpu_ms,
           sum(cpu_ms)::int AS cpu_ms,
           sum(requests)::int AS requests
    FROM function_instances
    WHERE started_at > now() - interval '14 days'
    GROUP BY 1
    ORDER BY 1 DESC
  `)).rows

  // What wakes the function up — useful when one caller dominates.
  const byFirstPath = (await db.execute(sql`
    SELECT first_path, count(*)::int AS cold_starts
    FROM function_instances
    WHERE started_at > now() - interval '7 days'
    GROUP BY 1
    ORDER BY 2 DESC
    LIMIT 10
  `)).rows

  // Before and after a change: one row per deploy, so a fix lands as a new
  // row directly above the numbers it is meant to move. A burst start is an
  // instance that began within 10 s of another one of the same deploy —
  // Vercel booting extra instances because requests arrived together while
  // nothing was warm, which is what one opening of the vault used to do
  // with a GET per note.
  const byDeployment = (await db.execute(sql`
    WITH t AS (
      SELECT deployment_id, started_at, boot_cpu_ms, cpu_ms, requests,
             started_at - lag(started_at) OVER (PARTITION BY deployment_id ORDER BY started_at) < interval '10 seconds' AS burst
      FROM function_instances
      WHERE started_at > now() - interval '30 days'
    )
    SELECT deployment_id,
           min(started_at) AS first_seen,
           count(*)::int AS cold_starts,
           count(*) FILTER (WHERE burst)::int AS burst_starts,
           round(avg(boot_cpu_ms))::int AS avg_boot_cpu_ms,
           sum(boot_cpu_ms)::int AS boot_cpu_ms,
           sum(cpu_ms)::int AS cpu_ms,
           sum(requests)::int AS requests
    FROM t
    GROUP BY 1
    ORDER BY 2 DESC
    LIMIT 10
  `)).rows

  const recent = (await db.execute(sql`
    SELECT id, started_at, last_request_at, boot_cpu_ms, boot_wall_ms, cpu_ms,
           requests, first_path, region, deployment_id
    FROM function_instances
    ORDER BY started_at DESC
    LIMIT 50
  `)).rows

  res.json({ last24h: await summary('24 hours'), last7d: await summary('7 days'), byDay, byFirstPath, byDeployment, recent })
}))

adminRouter.get('/queue', asyncHandler(async (_req, res) => {
  const rows = (await db.execute(sql`
    SELECT q.id, q.status, q.attempts, q.total_attempts, q.last_error, q.source, q.space, q.title, q.path,
           q.created_at, q.started_at, q.updated_at,
           u.email,
           -- The claim query refuses to start a job while another has been
           -- running for under IN_FLIGHT_SECONDS. Deriving the same predicate
           -- here is what makes "in flight" on the dashboard mean the thing
           -- that is actually blocking the queue, rather than any row left in
           -- 'running' by a killed invocation.
           (q.status = 'running' AND q.started_at > now() - interval '30 seconds') AS in_flight
    FROM draft_queue q
    JOIN users u ON u.id = q.user_id
    WHERE q.status <> 'done'
    ORDER BY
      CASE q.status WHEN 'running' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
      q.created_at
  `)).rows

  const recent = (await db.execute(sql`
    SELECT q.id, q.status, q.attempts, q.total_attempts, q.last_error, q.source, q.space, q.title, q.path,
           q.created_at, q.started_at, q.updated_at, u.email, false AS in_flight
    FROM draft_queue q
    JOIN users u ON u.id = q.user_id
    WHERE q.status = 'done'
    ORDER BY q.updated_at DESC
    LIMIT 20
  `)).rows

  // How long drafts are actually taking, from the meter rather than from the
  // queue — the budget that decides whether a second job fits in one
  // invocation is set against these numbers, so they belong next to them.
  const timing = (await db.execute(sql`
    SELECT count(*)::int AS calls,
           round(avg(latency_ms))::int AS avg_ms,
           max(latency_ms)::int AS max_ms
    FROM usage_events
    WHERE event_type = 'llm_call'
      AND metadata->>'source' = 'queue-draft'
      AND created_at > now() - interval '24 hours'
  `)).rows[0] as { calls: number; avg_ms: number | null; max_ms: number | null }

  res.json({ depth: await queueDepth(), rows, recent, timing })
}))

/** Drain one job now.
 *
 *  Drafting is driven by the status poll, so an empty queue with nobody in the
 *  app stays empty until someone opens it. This is the nudge — the same
 *  drainQueue the poll calls, with no special path of its own to drift. */
adminRouter.post('/queue/drain', asyncHandler(async (_req, res) => {
  const reconciled = await reconcileQueue()
  const drained = await drainQueue()
  res.json({ reconciled, drained, depth: await queueDepth() })
}))

/** Put every given-up-on job back in line, attempts reset to zero.
 *
 *  A 'failed' row is terminal by design — three attempts and the queue stops
 *  spending model calls on it. But the usual reason is a bug or an outage that
 *  has since been fixed, and without this the only way back is SQL. */
adminRouter.post('/queue/retry', asyncHandler(async (_req, res) => {
  const rows = await db.execute(sql`
    UPDATE draft_queue
       SET status = 'pending', attempts = 0, last_error = NULL,
           started_at = NULL, updated_at = now()
     WHERE status = 'failed'
    RETURNING id
  `)
  waitUntil(drainQueue())
  res.json({ requeued: rows.rows.length, depth: await queueDepth() })
}))

/** Set a user's plan by hand.
 *
 *  `users.plan_tier` is normally worked out from the account's subscriptions
 *  (billing/subscriptions.ts). This writes it directly, which is the right
 *  tool for an owner account and a comped one, and the wrong tool for a real
 *  paying customer: their next subscription event overwrites this. The
 *  subscriptions rows are left alone
 *  deliberately — inventing a fake one to make the override stick would put
 *  a lie in the table billing reads. */
adminRouter.post('/users/:id/plan', asyncHandler(async (req, res) => {
  const planTier = req.body?.planTier
  if (!isPlanTier(planTier)) {
    res.status(400).json({ error: `body.planTier must be one of: ${PLAN_TIERS.join(', ')}` })
    return
  }
  const [updated] = await db
    .update(users)
    .set({ planTier })
    .where(eq(users.id, req.params.id))
    .returning({ id: users.id, email: users.email, planTier: users.planTier })
  if (!updated) {
    res.status(404).json({ error: 'user not found' })
    return
  }
  res.json(updated)
}))

adminRouter.post('/users/:id/approve', asyncHandler(async (req, res) => {
  const approved = req.body?.approved
  if (typeof approved !== 'boolean') {
    res.status(400).json({ error: 'body.approved (boolean) required' })
    return
  }

  const target = await db
    .select({ id: users.id, role: users.role, requestedTopic: users.requestedTopic })
    .from(users)
    .where(eq(users.id, req.params.id))
    .limit(1)
  if (!target[0]) {
    res.status(404).json({ error: 'user not found' })
    return
  }
  if (target[0].role === 'owner') {
    res.status(400).json({ error: 'owners always have access; their approval cannot be changed' })
    return
  }

  const [row] = await db
    .update(users)
    // Clearing the timestamp on revoke keeps "approved_at" meaning "when the
    // access they currently hold was granted", not "when they were last
    // approved at some point in the past".
    //
    // Revoking also records that it happened, so the streak does not quietly
    // approve them again (usage/streak.ts); approving clears it.
    .set(
      approved
        ? { accessApproved: true, accessApprovedAt: new Date(), accessApprovedBy: 'owner', accessRevokedAt: null }
        : { accessApproved: false, accessApprovedAt: null, accessApprovedBy: null, accessRevokedAt: new Date() },
    )
    .where(eq(users.id, req.params.id))
    .returning({ accessApproved: users.accessApproved, accessApprovedAt: users.accessApprovedAt })

  // Being let in is the moment their space can finally be built, and they
  // already told us what they wanted before they knew they had to wait. Not
  // starting here would mean their next visit is the same empty box asking
  // the same question for a third time.
  //
  // Guarded on there being no job yet, so re-approving someone never
  // regenerates a space they have already been using.
  let started: string | null = null
  if (approved && target[0].requestedTopic) {
    const existing = await db
      .select({ status: onboardingJobs.status })
      .from(onboardingJobs)
      .where(eq(onboardingJobs.userId, target[0].id))
      .limit(1)
    if (!existing[0]) {
      started = target[0].requestedTopic
      waitUntil(runOnboarding(target[0].id, started))
    }
  }

  // snake_case to match GET /signins, which is raw SQL and therefore returns
  // column names. Two casings for the same two fields across one resource is
  // exactly the kind of mismatch that reads fine in curl and silently yields
  // `undefined` in the client.
  res.json({ access_approved: row.accessApproved, access_approved_at: row.accessApprovedAt, started })
}))

adminRouter.get('/users/:id', asyncHandler(async (req, res) => {
  const userRows = await db.select().from(users).where(eq(users.id, req.params.id)).limit(1)
  if (!userRows[0]) {
    res.status(404).json({ error: 'user not found' })
    return
  }
  const subRows = await db
    .select({ status: subscriptions.status, planTier: subscriptions.planTier, currentPeriodEnd: subscriptions.currentPeriodEnd })
    .from(subscriptions)
    .where(eq(subscriptions.userId, req.params.id))
    .orderBy(desc(subscriptions.createdAt))
    .limit(1)
  // Named as the admin client reads them (UsageEventRow, snake_case like the
  // other admin endpoints' raw SQL). A bare select() returns drizzle's
  // camelCase keys, and the activity table showed only the two columns
  // whose names are one word either way: provider and model.
  const recentEvents = await db
    .select({
      id: usageEvents.id,
      event_type: usageEvents.eventType,
      provider: usageEvents.provider,
      model: usageEvents.model,
      input_tokens: usageEvents.inputTokens,
      output_tokens: usageEvents.outputTokens,
      latency_ms: usageEvents.latencyMs,
      metadata: usageEvents.metadata,
      created_at: usageEvents.createdAt,
    })
    .from(usageEvents)
    .where(eq(usageEvents.userId, req.params.id))
    .orderBy(desc(usageEvents.createdAt))
    .limit(50)

  const { id, email, displayName, avatarUrl, role, planTier, createdAt, lastLoginAt } = userRows[0]
  res.json({
    user: { id, email, displayName, avatarUrl, role, planTier, createdAt, lastLoginAt },
    subscription: subRows[0] ?? null,
    recentEvents,
  })
}))
