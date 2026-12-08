// A topic for somebody who has not signed in.
//
// The homepage used to send a typed topic through Google before anything was
// written. Now it is written first, into the shared library, and the visitor
// reads it straight away; signing in copies the same collection into their
// own vault (onboarding/run.ts adopts from the library), with what they read
// marked as read.
//
// Writing into the library rather than into a vault of their own means there
// is nothing to own and nothing to clean up: the collection is the library's,
// the next person to type the same topic reads it for free, and an account
// made later simply adopts it.
//
// It spends the shared model key with nobody signed in, so it is bounded
// three ways (ANON_LIMITS in plans.ts): per visitor, per minute for everyone,
// and a daily share of the key, with a ceiling on the key as a whole so
// signed-in readers always keep the end of the day.
import { createHmac } from 'node:crypto'
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm'
import { db } from '../db/client.js'
import { anonTries } from '../db/schema.js'
import { primaryModel } from '../llm/models.js'
import { generateLearningPlan } from './plan.js'
import { draftOne } from './draftNote.js'
import { buildTopicNote, buildNextUpNote, dedupeSegments } from './notePlan.js'
import { SPACE_ROOT, contributeToLibrary, findLibrarySpaceFor, normalizeTopic } from '../vault/spaces.js'
import { saveIcon } from '../vault/topicIcons.js'
import { ANON_LIMITS } from '../plans.js'
import { SINCE_QUOTA_RESET, callsSinceQuotaReset } from '../usage/quotaWindow.js'
import { firePixel } from '../usage/pixel.js'

export const MAX_TRY_TOPIC_LEN = 80

/** A row with no progress for this long is an invocation that is not coming
 *  back (the work runs under waitUntil, which a deploy can cut off). */
const STALE_MS = 3 * 60_000

/** A keyed hash of the visitor's address. Keyed so the stored value cannot
 *  be turned back into an address by hashing every IPv4 address; truncated
 *  because it is only ever compared with itself. */
export function visitorKey(ip: string): string {
  const key = process.env.GOOGLE_CLIENT_SECRET || process.env.CRON_SECRET || 'rabbithole-visitor'
  return createHmac('sha256', key).update(ip).digest('hex').slice(0, 32)
}

export type TryView =
  | { status: 'ready'; space: string }
  | { status: 'running' }
  | { status: 'failed'; error: string }

const FAILED = "We couldn't write this one. Try naming it a little differently, or pick one of the collections below."

function isStale(row: typeof anonTries.$inferSelect): boolean {
  return row.status === 'running' && Date.now() - row.updatedAt.getTime() > STALE_MS
}

/** What the visitor should see for a topic someone has already asked for. */
function viewOf(row: typeof anonTries.$inferSelect): TryView | null {
  if (row.space && row.status !== 'running' && row.status !== 'failed') return { status: 'ready', space: row.space }
  if (row.status === 'running' && !isStale(row)) return { status: 'running' }
  return null
}

/** The newest row for this topic, from anyone: a topic being written for one
 *  visitor is not written a second time for the next. */
async function latestFor(topicKey: string) {
  const [row] = await db
    .select()
    .from(anonTries)
    .where(eq(anonTries.topicKey, topicKey))
    .orderBy(desc(anonTries.createdAt))
    .limit(1)
  return row ?? null
}

/** Why this visitor may not have a new topic written now, or null if they may.
 *  Written to be read by the person who hit it. */
export type RefusalReason = 'visitor' | 'minute' | 'budget'

export async function anonRefusal(visitor: string): Promise<{ reason: RefusalReason; message: string } | null> {
  const [mine, lastMinute, shared, key] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(anonTries)
      .where(and(eq(anonTries.visitor, visitor), gt(anonTries.createdAt, sql`now() - interval '24 hours'`)))
      .then((r) => r[0]?.n ?? 0),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(anonTries)
      .where(gt(anonTries.createdAt, sql`now() - interval '1 minute'`))
      .then((r) => r[0]?.n ?? 0),
    db
      .select({ n: sql<number>`coalesce(sum(${anonTries.modelCalls}), 0)::int` })
      .from(anonTries)
      .where(sql`${anonTries.createdAt} >= ${SINCE_QUOTA_RESET}`)
      .then((r) => r[0]?.n ?? 0),
    callsSinceQuotaReset(),
  ])
  if (mine >= ANON_LIMITS.perVisitorPerDay) {
    return {
      reason: 'visitor',
      message: `You've had ${mine} new topics written today without an account. Sign in with Google to keep going — it's free — or read one of the collections below.`,
    }
  }
  if (lastMinute >= ANON_LIMITS.perMinute) {
    return {
      reason: 'minute',
      message: 'Lots of people are starting topics right now. Try again in a minute, or read one of the collections below.',
    }
  }
  // Calls made for visitors are not in usage_events (there is no user to log
  // them against), so they are added to the key's own count here.
  if (shared >= ANON_LIMITS.dailyModelCalls || key + shared >= ANON_LIMITS.keyCeiling) {
    return {
      reason: 'budget',
      message: "We've written all the new topics we can for visitors today. Sign in with Google to start yours, or read one of the collections below.",
    }
  }
  return null
}

/** Ask for a topic. A topic the library holds is answered at once and costs
 *  nothing; one being written is reported as running; otherwise, within the
 *  limits, a row is made and `start` is returned for the caller to run under
 *  waitUntil. */
export async function requestTopic(
  topic: string,
  visitor: string,
): Promise<{ view: TryView; start?: () => Promise<void>; refused?: string }> {
  const topicKey = normalizeTopic(topic)
  const inLibrary = await findLibrarySpaceFor(topic)
  if (inLibrary) {
    firePixel('try_library_hit')
    return { view: { status: 'ready', space: inLibrary } }
  }

  const existing = await latestFor(topicKey)
  const seen = existing && viewOf(existing)
  if (seen) return { view: seen }

  const refusal = await anonRefusal(visitor)
  if (refusal) {
    // Which limit, so the admin Funnel can tell a busy minute from a spent day.
    firePixel(`try_refused_${refusal.reason}`)
    console.warn('[try] refused', refusal.reason, JSON.stringify(topic))
    return { view: { status: 'failed', error: refusal.message }, refused: refusal.message }
  }

  const [row] = await db.insert(anonTries).values({ visitor, topicKey, topic }).returning({ id: anonTries.id })
  // Two requests for one topic can both get this far (a double tap, two
  // visitors at once). The oldest live row wins; any other steps aside, so
  // the topic is written once.
  const [oldest] = await db
    .select({ id: anonTries.id })
    .from(anonTries)
    .where(and(eq(anonTries.topicKey, topicKey), eq(anonTries.status, 'running'), gt(anonTries.updatedAt, new Date(Date.now() - STALE_MS))))
    .orderBy(anonTries.createdAt, anonTries.id)
    .limit(1)
  if (oldest && oldest.id !== row.id) {
    await db.delete(anonTries).where(eq(anonTries.id, row.id))
    return { view: { status: 'running' } }
  }
  firePixel('try_start')
  return { view: { status: 'running' }, start: () => writeTopic(row.id, topic) }
}

/** Poll for a topic asked for earlier. */
export async function topicStatus(topic: string): Promise<TryView> {
  const inLibrary = await findLibrarySpaceFor(topic)
  if (inLibrary) return { status: 'ready', space: inLibrary }
  const row = await latestFor(normalizeTopic(topic))
  if (!row) return { status: 'failed', error: FAILED }
  return viewOf(row) ?? { status: 'failed', error: FAILED }
}

async function patch(id: string, values: Partial<typeof anonTries.$inferInsert>): Promise<void> {
  await db.update(anonTries).set({ ...values, updatedAt: new Date() }).where(eq(anonTries.id, id))
}

async function addCalls(id: string, n: number): Promise<void> {
  await db
    .update(anonTries)
    .set({ modelCalls: sql`${anonTries.modelCalls} + ${n}`, updatedAt: new Date() })
    .where(eq(anonTries.id, id))
}

/**
 * Plan the topic, write the note the plan starts with, put it in the library
 * (the visitor can read from here on), then write the rest one at a time.
 * Never throws: it runs under waitUntil.
 *
 * Every call is counted on the row as it is made, failed ones too: the
 * provider counts a refused request against the quota just the same.
 */
async function writeTopic(id: string, topic: string): Promise<void> {
  try {
    const apiKey = process.env.GEMINI_API_KEY
    if (!apiKey) throw new Error('GEMINI_API_KEY is not set')

    await addCalls(id, 1)
    const plan = await generateLearningPlan(topic, undefined)

    // The plan names the collection, and the library may hold it under that
    // name even though the typed words did not match.
    const named = await findLibrarySpaceFor(plan.space)
    if (named) {
      await patch(id, { space: named, status: 'done' })
      return
    }
    const space = plan.space
    await saveIcon(space, plan.icon ?? null).catch(() => {})
    const titles = plan.subtopics.map((s) => s.title)
    const segments = dedupeSegments(titles)
    const pathOf = (i: number) => `${SPACE_ROOT}${space}/Topics/${segments[i]}.md`
    const firstIdx = Math.max(0, plan.subtopics.findIndex((s) => s.prerequisites.length === 0))
    await patch(id, { space, titles })

    const draft = async (i: number): Promise<string | null> => {
      const s = plan.subtopics[i]
      await addCalls(id, 1)
      return draftOne(
        apiKey,
        primaryModel(),
        space,
        { path: pathOf(i), title: s.title, summary: s.summary, placeholder: buildTopicNote(s.title, s, null, { pending: true }) },
        titles,
        undefined,
        'try-draft',
      )
    }

    // The first note, with Next Up beside it so a copy adopted at sign-in
    // has its home. Without the first note there is nothing to read, so a
    // failure here fails the request.
    const first = await draft(firstIdx)
    if (!first) throw new Error('first draft failed')
    await contributeToLibrary([
      { path: pathOf(firstIdx), content: first },
      { path: `${SPACE_ROOT}${space}/Next Up.md`, content: buildNextUpNote(space) },
    ])
    await patch(id, { status: 'readable', readyAt: new Date() })
    firePixel('try_ready')

    // The rest, one at a time: each is in the library the moment it is
    // written, so "Next topic" finds it, and one at a time keeps a visitor
    // from firing five drafts at a 15-a-minute model limit everybody shares.
    for (let i = 0; i < plan.subtopics.length; i++) {
      if (i === firstIdx) continue
      const body = await draft(i).catch(() => null)
      if (body) await contributeToLibrary([{ path: pathOf(i), content: body }])
    }
    await patch(id, { status: 'done' })
  } catch (err) {
    console.error('[try] topic failed', err instanceof Error ? err.message : err)
    // Readable already: the first note is there, so it is not a failure to
    // the visitor; the rest simply was not written.
    const [row] = await db.select({ status: anonTries.status }).from(anonTries).where(eq(anonTries.id, id))
    const readable = row?.status === 'readable'
    if (!readable) firePixel('try_failed')
    // The reason is kept on the row for the admin Visitors tab.
    await patch(id, {
      status: readable ? 'done' : 'failed',
      error: (err instanceof Error ? err.message : String(err)).slice(0, 300),
    }).catch(() => {})
  }
}

/** The plan's titles for a library collection a visitor's topic is still
 *  filling in, so the preview can show the whole path before every note is
 *  written. Null once nothing is pending. */
export async function pendingTitlesFor(space: string): Promise<string[] | null> {
  const [row] = await db
    .select({ titles: anonTries.titles, status: anonTries.status, updatedAt: anonTries.updatedAt })
    .from(anonTries)
    .where(and(eq(anonTries.space, space), inArray(anonTries.status, ['running', 'readable'])))
    .orderBy(desc(anonTries.createdAt))
    .limit(1)
  if (!row?.titles || Date.now() - row.updatedAt.getTime() > STALE_MS) return null
  return row.titles
}
