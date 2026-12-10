// "Make this person a space", start to finish, on the server.
//
// This is the whole of what TopicOnboarding.tsx used to do in the browser
// while the user watched a spinner: check the corpus, generate a plan, write
// the space, and draft every note in it. Every step of it is now behind the response, so the user is in the
// app — browsing the demo space — for all of it.
//
// Why it moved rather than being made faster: the old flow's floor was one
// model call the user had to sit through, and there is no version of "generate
// a curriculum" that is fast enough to wait for. The wait was never the
// problem to optimise; it was the problem to remove.
//
// Progress is written to onboarding_jobs as it goes, because once nobody is
// watching a spinner the only way to tell someone their space is ready is to
// have recorded that it is.
import { and, eq, like } from 'drizzle-orm'
import { db } from '../db/client.js'
import { notes, onboardingJobs } from '../db/schema.js'
import { primaryModel } from '../llm/models.js'
import { generateLearningPlan } from './plan.js'
import { draftOne } from './draftNote.js'
import { imageOptions } from '../notes/image.js'
import { buildTopicNote, buildNextUpNote, dedupeSegments } from './notePlan.js'
import {
  SPACE_ROOT,
  getOrCreatePersonalVaultId,
  listUserSpaces,
  findLibrarySpaceFor,
  adoptSpaceInto,
  contributeToLibrary,
  normalizeTopic,
  numberedBase,
  archivedSpaces,
  setSpaceArchived,
} from '../vault/spaces.js'
import { logUsageEvent } from '../usage/logEvent.js'
import { firePixel } from '../usage/pixel.js'
import { enqueueDrafts } from './queue.js'
import { growSpace } from './grow.js'
import { sendReadyEmail } from '../email/run.js'
import { saveIcon } from '../vault/topicIcons.js'

type JobPatch = Partial<{
  status: string
  space: string
  openPath: string
  error: string | null
  notesTotal: number
  notesDrafted: number
  attempts: number
}>

/** Patch *this* user's job for *this* topic.
 *
 *  The topic is not optional any more. A user may have several collections
 *  building at once, and a patch that matched on the user alone would have
 *  written one run's progress over another's the moment that was allowed. */
async function patchJob(userId: string, topic: string, patch: JobPatch): Promise<void> {
  await db
    .update(onboardingJobs)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(onboardingJobs.userId, userId), eq(onboardingJobs.topic, topic)))
  if (patch.status === 'ready') firePixel('onboarding_ready')
  else if (patch.status === 'failed') firePixel('onboarding_failed')
}

/** The sentence every placeholder body carries. Kept in step with
 *  queue.ts's own check — both answer "has this note been written yet?" */
function isPlaceholder(content: string): boolean {
  return /_A fuller draft of this note is being written/.test(content)
}

/** The collection of theirs this name means, if they already have one.
 *
 *  Compared on the subject, not the string: case and punctuation are noise,
 *  and a trailing number is how this file used to name a second copy of a
 *  subject ("X 2") — anyone still holding one of those has the subject. */
function ownedMatch(name: string, owned: string[]): string | null {
  const key = normalizeTopic(name)
  return owned.find((sp) => normalizeTopic(sp) === key || normalizeTopic(numberedBase(sp) ?? sp) === key) ?? null
}

/** Where opening an existing collection should land: its Next Up, or its
 *  first topic for a collection that has lost its Next Up. */
async function landingFor(vaultId: string, space: string): Promise<string> {
  const prefix = `${SPACE_ROOT}${space}/`
  const rows = await db
    .select({ path: notes.path })
    .from(notes)
    .where(and(eq(notes.vaultId, vaultId), like(notes.path, `${prefix}%`)))
  // LIKE narrows the read; the exact check is what decides, since `_` and
  // `%` in a collection name are wildcards to LIKE.
  const paths = rows.map((r) => r.path).filter((p) => p.startsWith(prefix))
  const nextUp = `${prefix}Next Up.md`
  return paths.includes(nextUp) ? nextUp : (paths.filter((p) => p.includes('/Topics/')).sort()[0] ?? nextUp)
}

/**
 * Asked to build a subject they already have: add to that collection rather
 * than make a second one.
 *
 * This used to write a fresh starter set beside the original under a
 * numbered name ("System Architecture for PMs 2"), because a build is a
 * self-contained five-topic plan and dropping it into an existing collection
 * would have put rewordings next to the topics already there — four of the
 * five in that copy were exactly that, and matching on titles cannot catch
 * "APIs and Integration" against "API Design And Integration". Numbered
 * copies then leaked into the shared library as subjects of their own.
 *
 * Growing is the way to add to a collection without repeats: growSpace is
 * given every title already in it and told not to repeat or rephrase any of
 * them, and builds on what has been studied. So the answer to "build this
 * again" is your collection, opened, with new topics on their way — or, if
 * its shelf is already full, just your collection.
 */
async function joinExisting(userId: string, topic: string, vaultId: string, space: string): Promise<void> {
  // Set aside earlier and asked for again: that is wanting it back.
  if ((await archivedSpaces(vaultId)).has(space)) await setSpaceArchived(vaultId, space, false)
  await patchJob(userId, topic, { status: 'ready', space, openPath: await landingFor(vaultId, space), error: null })
  void logUsageEvent({ userId, eventType: 'vault_sync', metadata: { space, topic, source: 'onboarding', outcome: 'joined-existing' } })
  // After the job says ready, so they are not kept waiting on a plan call to
  // be shown a collection they already have.
  await growSpace(userId, space)
}

/**
 * Runs to completion or records why it couldn't. Never throws: the only caller
 * is a fire-and-forget waitUntil, so an escaping error would be a job stuck on
 * 'running' forever and a user staring at a banner that never resolves.
 */
export async function runOnboarding(userId: string, topic: string): Promise<void> {
  try {
    await buildCollection(userId, topic)
  } finally {
    // Email 1, "your collection is ready". Checks for itself that a
    // collection is ready and that this account should get it; never throws.
    await sendReadyEmail(userId)
  }
}

async function buildCollection(userId: string, topic: string): Promise<void> {
  try {
    const vaultId = await getOrCreatePersonalVaultId(userId)

    // 0. Their own collections before anything else. Asking for a subject
    //    you already have should open it, not spend a plan call — and not
    //    adopt the library's copy beside yours either.
    const alreadyHave = ownedMatch(topic, await listUserSpaces(vaultId))
    if (alreadyHave) {
      await joinExisting(userId, topic, vaultId, alreadyHave)
      return
    }

    // 1. The corpus first. Someone may already have written this topic, and
    //    copying it is instant and free where generating is ~6 model calls.
    const existingSpace = await findLibrarySpaceFor(topic)
    if (existingSpace) {
      const adopted = await adoptSpaceInto(vaultId, existingSpace)
      if (adopted.ok) {
        const total = adopted.adopted + adopted.skipped
        await patchJob(userId, topic, {
          status: 'ready',
          space: existingSpace,
          openPath: adopted.openPath,
          notesTotal: total,
          // Adopted notes are already drafted — there is no second pass.
          notesDrafted: total,
        })
        void logUsageEvent({ userId, eventType: 'vault_sync', metadata: { adopted: existingSpace, via: 'onboarding' } })
        return
      }
      // Corpus lookup is an optimisation, never a dependency: if the copy
      // fell through (nothing seeded, space vanished between the two reads)
      // generate instead of failing.
    }

    // 2. The plan. This throws with a real, user-facing message — a missing
    //    key reads differently from a malformed response — and the catch below
    //    is what puts that message in front of the user.
    const plan = await generateLearningPlan(topic, userId)

    // The model names the collection, so the typed topic not matching one
    // of theirs (step 0) does not mean the subject is new: "system design
    // for product managers" can come back named "System Architecture for
    // PMs". Same answer as step 0 — add to the one they have.
    const namedLikeTheirs = ownedMatch(plan.space, await listUserSpaces(vaultId))
    if (namedLikeTheirs) {
      await joinExisting(userId, topic, vaultId, namedLikeTheirs)
      return
    }
    const space = plan.space
    // Its logo on the home screen, picked by the planner in the same call.
    await saveIcon(space, plan.icon ?? null).catch((e) => console.error('[onboarding] icon not saved', e))
    const titles = plan.subtopics.map((s) => s.title)
    const segments = dedupeSegments(titles)
    const pathOf = (i: number) => `${SPACE_ROOT}${space}/Topics/${segments[i]}.md`
    const openPath = `${SPACE_ROOT}${space}/Next Up.md`

    // Where the plan says to begin, and what Next Up will surface first.
    const firstIdx = Math.max(0, plan.subtopics.findIndex((s) => s.prerequisites.length === 0))

    await patchJob(userId, topic, { space, notesTotal: plan.subtopics.length })

    // 3. Draft the one note they will actually land on before telling them the
    //    space is ready. The rest can arrive behind them, but opening Next Up
    //    and finding every topic still a one-line stub would make "ready" a
    //    lie.
    const apiKey = process.env.GEMINI_API_KEY
    const model = primaryModel()
    const placeholders = plan.subtopics.map((s) => buildTopicNote(s.title, s, null, { pending: true }))
    const firstDraft = apiKey
      ? await draftOne(
          apiKey,
          model,
          space,
          {
            path: pathOf(firstIdx),
            title: plan.subtopics[firstIdx].title,
            summary: plan.subtopics[firstIdx].summary,
            placeholder: placeholders[firstIdx],
          },
          titles,
          userId,
          'onboarding-draft',
          await imageOptions(userId, vaultId, space),
        )
      : null

    // 4. Write the space. One insert, so a user who opens their vault mid-run
    //    never sees a half-built folder.
    const entries = placeholders.map((content, i) => ({
      path: pathOf(i),
      content: i === firstIdx && firstDraft ? firstDraft : content,
    }))
    entries.push({ path: openPath, content: buildNextUpNote(space) })

    await db
      .insert(notes)
      .values(
        entries.map((e) => ({
          vaultId,
          path: e.path,
          content: e.content,
          sizeBytes: Buffer.byteLength(e.content, 'utf8'),
          mtime: new Date(),
        })),
      )
      // A retry of a job that got most of the way through must not collide
      // with what it already wrote.
      .onConflictDoNothing({ target: [notes.vaultId, notes.path] })

    void logUsageEvent({ userId, eventType: 'note_write', metadata: { vault: 'personal', space, count: entries.length, source: 'onboarding' } })

    // 5. Hand what we just wrote to the corpus, here rather than at the end
    //    of the run — see below for why the queued ones follow separately.
    //
    //    It used to be the last thing this function did, which meant an
    //    invocation killed before it finished contributed nothing at all —
    //    and one was. "System Architecture for PMs" ended up in the corpus
    //    with the three notes the queue drafted and none of the two this
    //    function wrote, no Next Up, and therefore an openPath that does
    //    not exist. Contributing at the point of writing makes the corpus
    //    copy survive whatever happens to the rest of the run.
    //
    //    Placeholders are filtered out: an empty stub in the corpus would
    //    be adopted as a finished note and never generated properly. The
    //    queue contributes each real draft as it lands.
    await contributeToLibrary(
      entries.filter((e) => !isPlaceholder(e.content)),
    ).catch((err) => console.warn('[onboarding] library contribution failed (ignored):', err))

    // 6. The rest, on the queue.
    //
    //    These used to be drafted here, sequentially, before announcing
    //    ready — affordable when five drafts took ~14s in total. They do not
    //    any more: on the run that prompted this change the plan took 12.5s
    //    and the first two drafts 17.4s and 8.2s, so the invocation was
    //    killed by the 60s ceiling with three notes unwritten, and there was
    //    nothing anywhere that knew to finish them. Onboarding was the last
    //    path still drafting inline, and it lost work the same way /grow did.
    //
    //    Queued work is visible in admin, retried, and swept up if its
    //    invocation dies. "Ready" therefore means the space exists and the
    //    note you land on is written — the banner already says "n of 5
    //    notes written" for the rest, which is the honest version of a
    //    promise this run can no longer keep in one invocation.
    //
    // The landing note is enqueued too when its inline draft did not come
    // back. It used to be excluded unconditionally, which meant a timeout on
    // that one call left the note a permanent stub: nothing retried it,
    // because the retry lives in the queue and the note was never in the
    // queue. A space was declared ready with 0 of 5 notes written and no
    // path back — and the job did not appear in the draft queue either, so
    // there was nothing to see wrong. Including it costs nothing when the
    // inline draft worked, because then it is simply not in this list.
    const queued = await enqueueDrafts(
      plan.subtopics
        .map((s, i) => ({ s, i }))
        .filter(({ i }) => i !== firstIdx || !firstDraft)
        .map(({ s, i }) => ({
          userId,
          vaultId,
          path: pathOf(i),
          space,
          title: s.title,
          summary: s.summary,
          siblings: titles,
          source: 'onboarding',
        })),
    )

    // Ready means the space exists and can be walked into. It does not wait
    // for every note — the rest arrive behind them and the card counts them
    // — but it does now require that the landing note is real, or that the
    // queue has been told to make it so.
    const drafted = firstDraft ? 1 : 0
    await patchJob(userId, topic, { status: 'ready', openPath, error: null, notesDrafted: drafted })
    void logUsageEvent({
      userId,
      eventType: 'note_write',
      metadata: { vault: 'personal', space, queued, source: 'onboarding-queue' },
    })

  } catch (err) {
    console.error('[onboarding] run failed', err)
    await recordFailure(userId, topic, err).catch((e) =>
      console.error('[onboarding] could not even record the failure', e),
    )
  }
}

/** How many times a build is retried before the reader is told it did not
 *  work.
 *
 *  "Retry until it works" with no bound is "retry a topic the model will
 *  never plan, forever, out of a shared daily quota". Five is enough that a
 *  slow model never surfaces — the observed failure rate per attempt is
 *  about a quarter, so five independent attempts miss roughly once in a
 *  thousand — and small enough that a genuinely impossible request stops. */
export const MAX_ONBOARDING_ATTEMPTS = 5

/** Is this worth trying again, or is it the same answer every time?
 *
 *  Timeouts, rate limits and upstream 5xx are the model having a bad
 *  moment. A missing key or a refusal is not going to change. Unknown
 *  errors are treated as transient: the cost of retrying something
 *  permanent is bounded by MAX_ONBOARDING_ATTEMPTS, and the cost of not
 *  retrying something transient is a person with no collection. */
function isTransient(err: unknown): boolean {
  const m = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  if (/GEMINI_API_KEY|no api key|not configured/i.test(m)) return false
  if (/didn't match the expected format|different topic phrasing/i.test(m)) return false
  return true
}

/**
 * Write down what happened, in language the reader can do something with.
 *
 * **The raw error never reaches the row.** "The model did not answer within
 * 20s (onboarding-plan)" went to three accounts: it names an internal
 * deadline, blames a component nobody outside this repo has heard of, and
 * offers nothing to act on. It belongs in the log, which is where it stays.
 *
 * A transient failure does not even set `failed` — the row stays 'running'
 * with a bumped attempt count, because a retry is coming and telling
 * somebody their collection failed, seconds before it succeeds, is worse
 * than saying nothing.
 */
async function recordFailure(userId: string, topic: string, err: unknown): Promise<void> {
  const [row] = await db
    .select({ attempts: onboardingJobs.attempts })
    .from(onboardingJobs)
    .where(and(eq(onboardingJobs.userId, userId), eq(onboardingJobs.topic, topic)))
    .limit(1)
  const attempts = (row?.attempts ?? 0) + 1

  if (isTransient(err) && attempts < MAX_ONBOARDING_ATTEMPTS) {
    await patchJob(userId, topic, { attempts, status: 'running', error: null })
    return
  }

  await patchJob(userId, topic, {
    attempts,
    status: 'failed',
    error: isTransient(err)
      ? `We tried ${attempts} times and couldn't get this one written. It is not something you did — try again in a few minutes.`
      : "We couldn't build a plan for this topic. Try naming it a little differently.",
  })
}
