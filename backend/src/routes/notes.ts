// Answering questions on a note: the generated ones, and the ones the reader
// writes themselves.
//
// The server owns all of it. Answering costs a model call, custom questions
// are rate-limited, and a limit the client enforces is not a limit — the same
// reasoning the quiz and the flashcard deck are built on.
import { Router } from 'express'
import { waitUntil } from '@vercel/functions'
import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db/client.js'
import { customQuestions } from '../db/schema.js'
import { requireAuth } from '../auth/session.js'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { getOrCreatePersonalVaultId, spaceOf } from '../vault/spaces.js'
import { limitsFor, isUnlimited, remainingOf, tierOf, atLeastPro } from '../plans.js'
import { usageEvents } from '../db/schema.js'
import { findSources, writeSources, hasSourcesBlock, sourcesCheckedOn } from '../notes/sources.js'
import { pictureFor } from '../notes/picture.js'
import { findPhrase, linkPhrase, nameTopic, existingTopic, createTopic, recordHighlight, heatFor, MAX_HIGHLIGHT_WORDS } from '../notes/highlight.js'
import { logUsageEvent } from '../usage/logEvent.js'
import {
  parseQuestions,
  setAnswer,
  appendQuestion,
  removeQuestion,
  contextOf,
  generateAnswer,
  loadOwnNote,
  writeOwnNote,
} from '../notes/questions.js'

export const notesRouter = Router()
notesRouter.use(requireAuth)
// Open to every signed-in account. This used to be behind owner approval;
// that gate became the 'new' tier in plans.ts — limits instead of a lock.

/** How many questions of their own a reader may ask per day, per
 *  collection. Per collection rather than per note: a collection is the
 *  unit somebody studies in, and a per-note allowance would scale with
 *  however many notes the generator happened to produce — which is not a
 *  decision the reader made. The number itself lives in plans.ts with every
 *  other limit. */
function customPerDay(planTier?: string | null): number {
  return limitsFor(planTier).customQuestionsPerDay
}

function dayOf(v: unknown): string | null {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null
}

function noteParam(v: unknown): string | null {
  const p = typeof v === 'string' ? v.trim() : ''
  if (!p || p.length > 400 || p.includes('..') || p.startsWith('/')) return null
  return p
}

function questionParam(v: unknown): string | null {
  const q = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : ''
  return q.length >= 5 && q.length <= 500 ? q : null
}

async function usedToday(userId: string, space: string, day: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(customQuestions)
    .where(
      and(
        eq(customQuestions.userId, userId),
        eq(customQuestions.space, space),
        eq(customQuestions.day, day),
      ),
    )
  return row?.n ?? 0
}

/** Which questions on this note the reader wrote themselves.
 *
 *  Read from the `custom_questions` ledger, which keeps a row per question
 *  ever asked — so this is every custom question on the note, not just
 *  today's. The generated ones are not the reader's to remove, and the
 *  client needs to know which is which to say so.
 */
/** A note was opened in the reader. Telemetry only: the reader already has
 *  the note, so this answers 204 before writing anything. */
notesRouter.post('/open', (req, res) => {
  const path = noteParam(req.body?.path)
  res.status(204).end()
  if (path) waitUntil(logUsageEvent({ userId: req.user!.id, eventType: 'note_open', metadata: { path, space: spaceOf(path) } }))
})

notesRouter.get('/custom-questions', asyncHandler(async (req, res) => {
  const path = noteParam(req.query.path)
  if (!path) {
    res.status(400).json({ error: 'path required' })
    return
  }
  const rows = await db
    .select({ question: customQuestions.question })
    .from(customQuestions)
    .where(and(eq(customQuestions.userId, req.user!.id), eq(customQuestions.notePath, path)))
  res.json({ questions: rows.map((r) => r.question) })
}))

/** What is left in today's allowance for one collection, so the input can
 *  say so before the reader types rather than after. */
notesRouter.get('/question-allowance', asyncHandler(async (req, res) => {
  const day = dayOf(req.query.day)
  const space = typeof req.query.space === 'string' ? req.query.space : ''
  if (!day || !space) {
    res.status(400).json({ error: 'day and space required' })
    return
  }
  const limit = customPerDay(tierOf(req.user!))
  const used = await usedToday(req.user!.id, space, day)
  // remaining is null for a plan with no cap, so the copy can say "ask
  // away" rather than counting down from infinity.
  res.json({ limit: isUnlimited(limit) ? null : limit, used, remaining: remainingOf(limit, used) })
}))

/**
 * Answer a question on a note and write the answer into it.
 *
 * `custom: true` means the reader typed it: the question is added to the
 * note first and charged against the daily allowance. Otherwise it must
 * already be one of the note's own questions — which is what stops this
 * route being a general-purpose model proxy with a note attached.
 */
notesRouter.post('/answer', asyncHandler(async (req, res) => {
  const path = noteParam(req.body?.path)
  const question = questionParam(req.body?.question)
  const custom = req.body?.custom === true
  const day = dayOf(req.body?.day)
  if (!path || !question || (custom && !day)) {
    res.status(400).json({ error: 'body.path, body.question (5-500 chars) and, for a custom question, body.day are required' })
    return
  }

  const userId = req.user!.id
  const vaultId = await getOrCreatePersonalVaultId(userId)
  const note = await loadOwnNote(vaultId, path)
  if (!note) {
    res.status(404).json({ error: 'No such note.' })
    return
  }

  const space = spaceOf(path)
  const existing = parseQuestions(note.content)
  const match = existing.find((q) => q.question.toLowerCase() === question.toLowerCase())

  if (!custom && !match) {
    res.status(400).json({ error: 'That question is not on this note.' })
    return
  }
  // Already answered: hand back what is there rather than spending a call to
  // produce a second opinion nobody asked for.
  if (match?.answer) {
    res.json({ answer: match.answer, alreadyAnswered: true })
    return
  }

  let content = note.content
  let charge = false
  if (custom && !match) {
    if (!space) {
      res.status(400).json({ error: 'Custom questions are for notes inside a collection.' })
      return
    }
    const limit = customPerDay(tierOf(req.user!))
    const used = await usedToday(userId, space, day!)
    if (used >= limit) {
      res.status(429).json({
        error: `That's your question for today on ${space}. You can ask another tomorrow.`,
        limit,
        used,
      })
      return
    }
    const added = appendQuestion(content, question)
    if (added == null) {
      res.status(409).json({ error: 'That question is already on this note.' })
      return
    }
    content = added
    charge = true
  }

  let answer: string
  try {
    answer = await generateAnswer(
      (path.split('/').pop() ?? path).replace(/\.md$/i, ''),
      contextOf(note.content),
      question,
      userId,
      custom ? 'note-answer-custom' : 'note-answer',
    )
  } catch (err) {
    // Nothing is written and nothing is charged: a failed call must not
    // consume the one question they get today.
    res.status(502).json({ error: err instanceof Error ? err.message : 'Could not answer just now.' })
    return
  }

  await writeOwnNote(vaultId, path, setAnswer(content, question, answer))
  if (charge && space) {
    await db.insert(customQuestions).values({ userId, space, day: day!, notePath: path, question })
  }

  const limit = customPerDay(tierOf(req.user!))
  const used = space && day ? await usedToday(userId, space, day) : 0
  res.json({ answer, remaining: remainingOf(limit, used) })
}))

/** Remove one of the reader's own questions, and its answer.
 *
 *  **Only their own.** A generated question is part of the note the way the
 *  key points are; letting it be deleted individually makes the note
 *  something different on every account and leaves the quiz drawing from a
 *  set that quietly shrinks. Checked here rather than only hidden in the
 *  UI, because a hidden button is not a rule.
 *
 *  The ledger row stays. Refunding the allowance on delete would make the
 *  daily limit "ask, delete, ask again", which is not a limit — and the
 *  model call has already been spent either way. */
notesRouter.delete('/question', asyncHandler(async (req, res) => {
  const path = noteParam(req.query.path)
  const question = questionParam(req.query.question)
  if (!path || !question) {
    res.status(400).json({ error: 'path and question required' })
    return
  }
  const [own] = await db
    .select({ id: customQuestions.id })
    .from(customQuestions)
    .where(
      and(
        eq(customQuestions.userId, req.user!.id),
        eq(customQuestions.notePath, path),
        sql`lower(${customQuestions.question}) = lower(${question})`,
      ),
    )
    .limit(1)
  if (!own) {
    res.status(403).json({ error: "That question came with the note, so it can't be deleted." })
    return
  }
  const vaultId = await getOrCreatePersonalVaultId(req.user!.id)
  const note = await loadOwnNote(vaultId, path)
  if (!note) {
    res.status(404).json({ error: 'No such note.' })
    return
  }
  const next = removeQuestion(note.content, question)
  if (next === note.content) {
    res.status(404).json({ error: 'That question is not on this note.' })
    return
  }
  await writeOwnNote(vaultId, path, next)
  res.json({ ok: true })
}))

/** How many "Find sources" runs this account made in the last 24 hours —
 *  read off the model calls the meter already logs, tagged by source. */
async function sourcesUsed(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(usageEvents)
    .where(
      and(
        eq(usageEvents.userId, userId),
        eq(usageEvents.eventType, 'llm_call'),
        sql`${usageEvents.metadata}->>'source' = 'find-sources'`,
        sql`${usageEvents.createdAt} > now() - interval '24 hours'`,
      ),
    )
  return row?.n ?? 0
}

/**
 * Find sources for one of the reader's notes and write them into its
 * "Useful Links" section (see notes/sources.ts for how, and why it is one
 * model call). Pro, and the owner; everyone else gets a 403 that says so.
 */
notesRouter.post('/sources', asyncHandler(async (req, res) => {
  const user = req.user!
  const path = noteParam(req.body?.path)
  if (!path) {
    res.status(400).json({ error: 'path required' })
    return
  }
  // The owner gets Max's rules whatever their plan row says.
  const plan = limitsFor(user.role === 'owner' ? 'max' : tierOf(user))
  const limit = plan.sourcesPerDay
  if (limit <= 0) {
    res.status(403).json({ error: 'Finding sources is part of Pro.', upgrade: 'pro' })
    return
  }
  if ((await sourcesUsed(user.id)) >= limit) {
    res.status(429).json({ error: `That is today's ${limit} — try again tomorrow.` })
    return
  }
  const vaultId = await getOrCreatePersonalVaultId(user.id)
  const note = await loadOwnNote(vaultId, path)
  if (!note) {
    res.status(404).json({ error: 'Note not found' })
    return
  }
  // Pro finds a note's sources once; finding them again is Max.
  if (!plan.recheckSources && hasSourcesBlock(note.content)) {
    res.status(403).json({ error: 'Checking sources again is part of Max.', upgrade: 'max' })
    return
  }
  // Checking again is once per note per day. The day is the one written
  // into the block when it was checked, so there is nothing else to store.
  const day = new Date().toISOString().slice(0, 10)
  if (sourcesCheckedOn(note.content) === day) {
    res.status(429).json({ error: 'These sources were checked today. You can check them again tomorrow.' })
    return
  }
  const title = (path.split('/').pop() ?? path).replace(/\.md$/i, '')
  const result = await findSources(title, note.content, { space: spaceOf(path) ?? undefined, userId: user.id })
  // Re-read before writing: a page fetch takes seconds, and the reader may
  // have typed into My Notes meanwhile.
  const fresh = await loadOwnNote(vaultId, path)
  if (fresh && result.sources.length) await writeOwnNote(vaultId, path, writeSources(fresh.content, result.sources, day))
  res.json({ sources: result.sources, claims: result.claims.length, pagesRead: result.pagesRead })
}))

/**
 * The reader opened a note that has never been looked at for a picture: find
 * one, or copy the one the library has (notes/picture.ts). Asked for by the
 * page itself, not a button, so every "no" is a quiet `changed: false`.
 */
notesRouter.post('/image', asyncHandler(async (req, res) => {
  const user = req.user!
  const path = noteParam(req.body?.path)
  if (!path || !spaceOf(path) || !path.includes('/Topics/')) {
    res.status(400).json({ error: 'path of a topic note required' })
    return
  }
  // The owner gets Max's rules whatever their plan row says.
  const tier = user.role === 'owner' ? 'max' : tierOf(user)
  const plan = limitsFor(tier)
  const content = await pictureFor(
    {
      userId: user.id,
      vaultId: await getOrCreatePersonalVaultId(user.id),
      toStart: plan.imagesToStart,
      perDay: plan.imagesPerDay,
      free: !atLeastPro(tier),
    },
    path,
  )
  res.json({ changed: content != null })
}))

/** Highlight links made in the last 24 hours, read off the note_write events
 *  each one logs. Only links that created a note count: linking to a note
 *  the collection already has costs nothing to make. */
async function highlightsUsed(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(usageEvents)
    .where(
      and(
        eq(usageEvents.userId, userId),
        eq(usageEvents.eventType, 'note_write'),
        sql`${usageEvents.metadata}->>'source' = 'highlight'`,
        sql`${usageEvents.createdAt} > now() - interval '24 hours'`,
      ),
    )
  return row?.n ?? 0
}

/**
 * Turn a highlighted phrase in a note into a link to a new note on it
 * (notes/highlight.ts). Free and new accounts: one a day. Pro: ten.
 */
notesRouter.post('/highlight', asyncHandler(async (req, res) => {
  const user = req.user!
  const path = noteParam(req.body?.path)
  const phrase = typeof req.body?.text === 'string' ? req.body.text.replace(/\s+/g, ' ').trim() : ''
  if (!path) {
    res.status(400).json({ error: 'path required' })
    return
  }
  if (phrase.length < 2 || phrase.length > 120 || phrase.split(' ').length > MAX_HIGHLIGHT_WORDS) {
    res.status(400).json({ error: `Highlight a word or a short phrase — up to ${MAX_HIGHLIGHT_WORDS} words.` })
    return
  }
  const space = spaceOf(path)
  if (!space || !path.includes('/Topics/')) {
    res.status(400).json({ error: 'Highlights work on topic notes in a collection.' })
    return
  }
  const vaultId = await getOrCreatePersonalVaultId(user.id)
  const note = await loadOwnNote(vaultId, path)
  if (!note) {
    res.status(404).json({ error: 'Note not found' })
    return
  }
  const span = findPhrase(note.content, phrase)
  if (!span) {
    res.status(400).json({
      error: "Couldn't find that in the note's text. Highlight words in the main notes, not in a link or heading.",
    })
    return
  }

  const limit = limitsFor(user.role === 'owner' ? 'max' : tierOf(user)).highlightsPerDay
  const used = await highlightsUsed(user.id)
  const fromTitle = (path.split('/').pop() ?? path).replace(/\.md$/i, '')

  // Checked before the model call, so a spent allowance costs nothing. A
  // link to a note the collection already has is not counted against it.
  if (used >= limit) {
    res.status(429).json({
      error: atLeastPro(tierOf(user))
        ? `That's today's ${limit} highlight links. More tomorrow.`
        : `Free accounts can make ${limit} highlight link a day. Pro makes 10.`,
      upgrade: atLeastPro(tierOf(user)) ? undefined : 'pro',
    })
    return
  }
  const { title, summary } = await nameTopic(phrase, fromTitle, space, note.content, user.id)
  let target = await existingTopic(vaultId, space, title)
  const created = !target
  if (!target) target = await createTopic({ userId: user.id, vaultId, space, title, summary, fromTitle })
  const linkTitle = (target.split('/').pop() ?? title).replace(/\.md$/i, '')

  // Re-read before writing: naming the topic took a model call, and the
  // reader may have saved My Notes meanwhile.
  const fresh = await loadOwnNote(vaultId, path)
  const freshSpan = fresh ? findPhrase(fresh.content, phrase) : null
  if (fresh && freshSpan) {
    await writeOwnNote(vaultId, path, linkPhrase(fresh.content, freshSpan, linkTitle))
    // The link is already saved, so a failed count is not the reader's problem.
    await recordHighlight(user.id, path, fresh.content, freshSpan).catch((err) =>
      console.error('[highlight] not counted', err),
    )
  }

  if (created) {
    void logUsageEvent({
      userId: user.id,
      eventType: 'note_write',
      metadata: { vault: 'personal', space, source: 'highlight', from: path, to: target },
    })
  }
  res.json({ title: linkTitle, path: target, created, remaining: Math.max(0, limit - used - (created ? 1 : 0)) })
}))

/** The heatmap for one base note: phrases and how hot each is, nothing about
 *  who made what. */
notesRouter.get('/heat', asyncHandler(async (req, res) => {
  const path = noteParam(req.query.path)
  if (!path) {
    res.status(400).json({ error: 'path required' })
    return
  }
  res.json({ heat: await heatFor(path) })
}))
