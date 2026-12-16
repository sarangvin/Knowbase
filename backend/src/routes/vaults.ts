// "mine/*" = the caller's personal vault, and ONLY that. The global vault
// used to be merged into every user's listing; it isn't any more. Merging
// meant every user's file tree filled up with every other user's topics as
// the corpus grew, which does not survive more than a handful of users.
//
// The global vault now has two jobs, neither of which is "appear in someone
// else's sidebar":
//   • the owner's own curated vault, edited through the owner-only /global/*
//     routes below;
//   • a reuse corpus — /library/spaces lists what has already been written,
//     /mine/adopt copies a space into a user's own vault, and /library/
//     contribute adds newly generated drafts. Users never see it directly;
//     they get their own copy or nothing.
import { maybeGraduate, maybeGrantFirstLessonBonus } from '../usage/streak.js'
import { waitUntil } from '@vercel/functions'
import { Router, type Request, type Response } from 'express'
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { db } from '../db/client.js'
import { notes } from '../db/schema.js'
import { requireAuth, requireOwner } from '../auth/session.js'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { validateVaultPath, PathError } from '../vault/pathValidation.js'
import { logUsageEvent } from '../usage/logEvent.js'
import { firePixel } from '../usage/pixel.js'
import { NOT_HIDDEN } from '../vault/hidden.js'
import { topicPath } from '../vault/firstNote.js'
import { allIcons } from '../vault/topicIcons.js'
import { pendingTitlesFor, visitorKey } from '../onboarding/tryTopic.js'
import { pictureFor } from '../notes/picture.js'
import { heatFor } from '../notes/highlight.js'
import { ANON_LIMITS } from '../plans.js'
import { ipOf } from './try.js'
import { frontmatterValue } from '../vault/frontmatter.js'
import { isSkippedNote } from '../vault/skipped.js'
import { SPACE_ROOT, spaceOf, normalizeTopic, getOrCreatePersonalVaultId, getGlobalVaultId, adoptSpaceInto, contributeToLibrary, archivedSpaces, setSpaceArchived, deleteSpace } from '../vault/spaces.js'

export const vaultsRouter = Router()
// The library listing is public, registered ahead of requireAuth: the landing
// page offers a random existing collection to people who have not signed up
// yet. It is names and topic titles only, never note bodies — starting one
// still goes through sign-in and the same start call as a typed topic.
vaultsRouter.get('/library/spaces', (req, res, next) => listLibrarySpaces(req, res, next))
// Public too: collection logos by name. Names and icon names only.
vaultsRouter.get('/icons', asyncHandler(async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300')
  res.json({ icons: await allIcons() })
}))
// Also public: the first note of one library collection, so somebody who
// arrives from a reel about it can read before being asked to sign up. One
// note, already written and shared by everyone — nothing personal, no spend.
vaultsRouter.get('/library/preview', asyncHandler(async (req, res) => {
  const space = typeof req.query.space === 'string' ? req.query.space.trim() : ''
  const globalVaultId = space && !space.includes('/') ? await getGlobalVaultId() : null
  const path = globalVaultId ? await topicPath(globalVaultId, space) : []
  if (!path.length) {
    res.status(404).json({ error: 'no such collection in the library' })
    return
  }
  // Any note along the path, so a visitor who has not signed in can read on
  // with "Next topic". `at` past the end answers with no note, which is how
  // the reader learns the rest is still being written.
  const at = Math.max(0, Math.min(Number.parseInt(String(req.query.at ?? '0'), 10) || 0, 50))
  const note = path[at] ?? null
  // A topic a visitor just asked for: its later notes are still being
  // written. Their titles come from the plan so the path is whole at once.
  const written = new Set(path.map((t) => t.title))
  const pending = ((await pendingTitlesFor(space)) ?? []).filter((t) => !written.has(t))
  res.set('Cache-Control', pending.length ? 'no-store' : 'public, max-age=300')
  res.json({
    space,
    at,
    title: note?.title ?? null,
    content: note?.content ?? null,
    heat: note ? await heatFor(note.path) : [],
    topicCount: path.length + pending.length,
    // The whole path in study order, titles and briefs only; the bodies come
    // one at a time.
    topics: [
      ...path.map((t) => ({ path: t.path, title: t.title, needs: t.needs, brief: frontmatterValue(t.content, 'brief')?.replace(/^"|"$/g, '') || null, pending: false })),
      ...pending.map((title) => ({ title, needs: [] as string[], brief: null, pending: true })),
    ],
  })
}))
/** The picture for a library note a visitor is reading (notes/picture.ts).
 *  Named by its place in the library, never by a path, so only a note the
 *  preview shows can be asked about. `content` is null when nothing changed. */
vaultsRouter.post('/library/image', asyncHandler(async (req, res) => {
  const space = typeof req.body?.space === 'string' ? req.body.space.trim() : ''
  const globalVaultId = space && !space.includes('/') ? await getGlobalVaultId() : null
  const note = globalVaultId ? (await topicPath(globalVaultId, space)).find((t) => t.title === req.body?.title) : undefined
  if (!note) {
    res.status(404).json({ error: 'no such note in the library' })
    return
  }
  const content = await pictureFor(
    { visitor: visitorKey(ipOf(req)), toStart: ANON_LIMITS.imagesToStart, perDay: ANON_LIMITS.imagesPerDay, free: true },
    note.path,
  )
  res.json({ content })
}))
vaultsRouter.use(requireAuth)
// Cloud vaults used to be behind owner approval, leaving an unapproved
// account with only the demo vault. Every signed-in account gets its own now;
// what bounds the cost is the limits on *generating* notes (plans.ts), not
// access to the ones already written.

/** How a note was finished, as reported by the client on the save. Only ever
 *  telemetry, so anything unexpected is dropped rather than refused. */
function finishContext(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {}
  const { via, msOnNote, scrollDepth } = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}
  if (via === 'note-swipe' || via === 'finish-card' || via === 'form') out.via = via
  if (typeof msOnNote === 'number' && Number.isFinite(msOnNote) && msOnNote >= 0) {
    out.ms_on_note = Math.min(Math.round(msOnNote), 86_400_000)
  }
  if (typeof scrollDepth === 'number' && Number.isFinite(scrollDepth)) {
    out.scroll_depth = Math.round(Math.min(1, Math.max(0, scrollDepth)) * 100) / 100
  }
  return out
}

/** Take back a finish the reader just undid.
 *
 *  Renamed rather than deleted. The streak, coins, reminders and admin stats
 *  all count `note_review` (and `note_skip`) by type, so the rename removes it
 *  from every one of them at once, while the row stays as the record of a
 *  mistake: `undone_at` minus `created_at` is how quickly they caught it. */
async function markFinishUndone(userId: string, path: string, day: string): Promise<void> {
  try {
    const r = await db.execute(sql`
      UPDATE usage_events
      SET event_type = event_type || '_undone',
          metadata = metadata || jsonb_build_object('undone_at', now())
      WHERE id = (
        SELECT id FROM usage_events
        WHERE user_id = ${userId}
          AND event_type IN ('note_review', 'note_skip')
          AND metadata->>'path' = ${path}
          AND metadata->>'day' = ${day}
        ORDER BY created_at DESC
        LIMIT 1
      )
    `)
    if (!r.rowCount) console.warn('[notes] undo found no finish event to take back')
  } catch (err) {
    console.error('[notes] could not mark finish undone', err)
  }
}

function parsePathParam(raw: unknown): string | { error: string } {
  if (typeof raw !== 'string') return { error: 'path query param required' }
  try {
    return validateVaultPath(raw)
  } catch (err) {
    return { error: err instanceof PathError ? err.message : 'invalid path' }
  }
}

// Many notes in one request. Opening a vault used to read every note with
// its own GET /note, all at once, and a burst like that against a cold
// function makes Vercel boot an instance per request — fourteen cold starts
// to open one vault. One request boots at most one.
//
// The body is capped on both sides of the 4.5 MB Vercel response limit:
// at most READ_MAX_PATHS asked for, and notes stop being added once
// READ_MAX_BYTES of content is in the reply. Whatever did not fit comes back
// in `deferred` for the client to ask for next. Paths that do not exist (or
// are hidden) are simply absent, which is what a 404 from /note meant.
const READ_MAX_PATHS = 500
const READ_MAX_BYTES = 3_000_000

async function readNotes(req: Request, res: Response, vaultId: string, extra?: SQL) {
  const raw: unknown = req.body?.paths
  if (!Array.isArray(raw) || raw.length > READ_MAX_PATHS) {
    res.status(400).json({ error: `paths must be an array of at most ${READ_MAX_PATHS}` })
    return
  }
  const paths: string[] = []
  for (const p of raw) {
    const parsed = parsePathParam(p)
    if (typeof parsed !== 'string') {
      res.status(400).json(parsed)
      return
    }
    paths.push(parsed)
  }
  if (paths.length === 0) {
    res.json({ notes: [], deferred: [] })
    return
  }

  const rows = await db
    .select({ path: notes.path, content: notes.content, sizeBytes: notes.sizeBytes })
    .from(notes)
    .where(and(eq(notes.vaultId, vaultId), inArray(notes.path, paths), extra))

  const out: { path: string; content: string }[] = []
  const deferred: string[] = []
  let bytes = 0
  for (const r of rows) {
    // Always at least one, so a single note bigger than the cap still loads.
    if (out.length > 0 && bytes + r.sizeBytes > READ_MAX_BYTES) deferred.push(r.path)
    else {
      out.push({ path: r.path, content: r.content })
      bytes += r.sizeBytes
    }
  }
  res.json({ notes: out, deferred })
}

vaultsRouter.post('/mine/notes/read', asyncHandler(async (req, res) => {
  // NOT_HIDDEN for the same reason as GET /note below.
  await readNotes(req, res, await getOrCreatePersonalVaultId(req.user!.id), NOT_HIDDEN)
}))

vaultsRouter.get('/mine/notes', asyncHandler(async (req, res) => {
  const personalVaultId = await getOrCreatePersonalVaultId(req.user!.id)

  // Hidden notes are excluded here rather than filtered in the client.
  // A note the browser receives and agrees not to draw is one search box,
  // one graph view or one export away from being drawn, and the buffer only
  // works if the reader genuinely cannot see what is in it.
  const personalRows = await db
    .select({ path: notes.path, sizeBytes: notes.sizeBytes, mtime: notes.mtime })
    .from(notes)
    .where(and(eq(notes.vaultId, personalVaultId), NOT_HIDDEN))

  // origin is still reported, and is still always 'personal' here. App.tsx
  // keys its "brand new vault" check off it, and keeping the field means a
  // client that predates this change reads an empty global set rather than
  // an undefined one.
  const merged = personalRows.map((r) => ({ ...r, origin: 'personal' as const }))

  res.json(
    merged.map((r) => ({
      path: r.path,
      type: 'note' as const,
      ext: 'md',
      size: r.sizeBytes,
      mtime: r.mtime.getTime(),
      origin: r.origin,
    })),
  )
  // Fire-and-forget: logUsageEvent swallows its own errors, and the response
  // is already on its way — don't make the user wait on telemetry.
  //
  // Not logged when the client says this is its periodic background sync.
  // That runs about once a minute per open tab, and counting it as a vault
  // sync would turn a figure that means "somebody opened their vault" into
  // a count of how long a tab was left open.
  if (!req.query.background) void logUsageEvent({ userId: req.user!.id, eventType: 'vault_sync' })
}))

vaultsRouter.get('/mine/note', asyncHandler(async (req, res) => {
  const parsed = parsePathParam(req.query.path)
  if (typeof parsed !== 'string') {
    res.status(400).json(parsed)
    return
  }
  const path = parsed

  const personalVaultId = await getOrCreatePersonalVaultId(req.user!.id)
  // NOT_HIDDEN here as well as in the listing. The listing is what an honest
  // client works from, but the path is a query parameter and guessing a
  // plausible topic filename is not hard; a buffer that leaks to anyone who
  // types the right URL is not a buffer.
  const personal = await db
    .select({ content: notes.content })
    .from(notes)
    .where(and(eq(notes.vaultId, personalVaultId), eq(notes.path, path), NOT_HIDDEN))
    .limit(1)
  if (personal[0]) {
    res.json({ content: personal[0].content })
    return
  }

  // No global fallback: a user reads their own notes only. Content from the
  // corpus reaches them by being copied into their vault (/mine/adopt), never
  // by being read through from someone else's.
  res.status(404).json({ error: 'note not found' })
}))

// Writing through "mine" always targets the personal vault — there is no
// vault selector here by design, so a non-owner has no route through which to
// touch the global vault's rows at all (see the owner-only /global/* routes
// below, which 403 for anyone else). A write to a path that currently
// resolves to a global note simply creates a personal note at that path,
// shadowing it going forward — identical to how editing a bundled demo note
// today saves into the user's own IndexedDB overlay rather than the original.
vaultsRouter.put('/mine/note', asyncHandler(async (req, res) => {
  const parsed = parsePathParam(req.query.path)
  if (typeof parsed !== 'string') {
    res.status(400).json(parsed)
    return
  }
  const path = parsed
  const content = req.body?.content
  if (typeof content !== 'string') {
    res.status(400).json({ error: 'body.content (string) required' })
    return
  }

  const vaultId = await getOrCreatePersonalVaultId(req.user!.id)
  const sizeBytes = Buffer.byteLength(content, 'utf8')

  // Read the previous body before overwriting it, so a completion can be
  // told from any other save. A review is not a distinct request — the
  // client writes the whole note either way — so the only place the event
  // exists is the difference between these two strings.
  const [before] = await db
    .select({ content: notes.content })
    .from(notes)
    .where(and(eq(notes.vaultId, vaultId), eq(notes.path, path)))
    .limit(1)

  await db
    .insert(notes)
    .values({ vaultId, path, content, sizeBytes, mtime: new Date() })
    .onConflictDoUpdate({
      target: [notes.vaultId, notes.path],
      set: { content, sizeBytes, mtime: new Date() },
    })
  res.status(204).end()
  void logUsageEvent({ userId: req.user!.id, eventType: 'note_write', metadata: { vault: 'personal', path } })

  // A completion, recorded with a real timestamp.
  //
  // `last_reviewed` in the note is a date, not a time — it has to be, it is
  // also an Obsidian vault people read — so the note itself can never say
  // *when* today a topic was finished. This event can, and it is the only
  // record of the moment that exists.
  const was = before ? frontmatterValue(before.content, 'last_reviewed') : null
  const now = frontmatterValue(content, 'last_reviewed')
  // An undo puts last_reviewed back, which would otherwise read as a new
  // finish on the earlier date below.
  if (req.body?.undoFinish === true) {
    firePixel('note_swipe_undo')
    if (was) waitUntil(markFinishUndone(req.user!.id, path, was))
    return
  }
  const context = finishContext(req.body?.finish)
  // A note marked "not interested" is passed over, not finished: it is
  // logged as a skip, which the streak and the coin balance do not count.
  if (now && /^\d/.test(now) && now !== was && isSkippedNote(content)) {
    firePixel('note_not_interested')
    // Kept alive past the response: an undo can follow within a second or two
    // and has to find this row.
    waitUntil(logUsageEvent({
      userId: req.user!.id,
      eventType: 'note_skip',
      metadata: { path, space: spaceOf(path), day: now, ...context },
    }))
  } else if (now && /^\d/.test(now) && now !== was) {
    firePixel('note_completed')
    const graduation = logUsageEvent({
      userId: req.user!.id,
      eventType: 'note_review',
      metadata: {
        path,
        space: spaceOf(path),
        title: (path.split('/').pop() ?? path).replace(/\.md$/i, ''),
        confidence: frontmatterValue(content, 'confidence'),
        interest: frontmatterValue(content, 'interest'),
        day: now,
        ...context,
      },
    }).then(() => Promise.all([maybeGraduate(req.user!.id, now), maybeGrantFirstLessonBonus(req.user!.id)]))
    // Once the event is in: it is one of the days the streak counts.
    waitUntil(graduation)
  }
}))

/** A collection's name, as a single path segment. Never a path: a slash or
 *  a traversal here would let one request reach outside the space it names. */
function spaceParam(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s || s.length > 80 || s.includes('/') || s.includes('\\') || s.startsWith('.')) return null
  return s
}

/** Which of this vault's collections are archived. The client reads the flag
 *  from `_config.md` in the index it already holds; this is for Settings,
 *  which wants the list without caring where it came from. */
vaultsRouter.get('/mine/spaces/archived', asyncHandler(async (req, res) => {
  const vaultId = await getOrCreatePersonalVaultId(req.user!.id)
  res.json({ archived: [...(await archivedSpaces(vaultId))].sort() })
}))

/** Archive a collection, or bring it back.
 *
 *  Archiving writes `archived: true` into the space's own `_config.md` —
 *  nothing is deleted and nothing moves. The collection drops out of the
 *  home screen and stops feeding quizzes and flashcards; every note stays
 *  exactly where it was, which is the whole difference from delete. */
vaultsRouter.post('/mine/space/archive', asyncHandler(async (req, res) => {
  const space = spaceParam(req.body?.space)
  const archived = req.body?.archived
  if (!space || typeof archived !== 'boolean') {
    res.status(400).json({ error: 'body.space and body.archived (boolean) required' })
    return
  }
  const vaultId = await getOrCreatePersonalVaultId(req.user!.id)
  if (!(await setSpaceArchived(vaultId, space, archived))) {
    res.status(404).json({ error: 'No such collection.' })
    return
  }
  res.json({ space, archived })
  void logUsageEvent({
    userId: req.user!.id,
    eventType: 'vault_sync',
    metadata: { vault: 'personal', space, archived },
  })
}))

/** Delete a collection from this user's vault.
 *
 *  Scoped to their personal vault and nothing else. The global corpus keeps
 *  its copy, so the subject can still be adopted instantly by the next
 *  person who asks for it — including this one, if they change their mind.
 *  Deleting your own notes is not a request to un-write the topic for
 *  everybody. */
vaultsRouter.delete('/mine/space', asyncHandler(async (req, res) => {
  const space = spaceParam(req.query.space)
  if (!space) {
    res.status(400).json({ error: 'space (a single collection name) required' })
    return
  }
  const userId = req.user!.id
  const vaultId = await getOrCreatePersonalVaultId(userId)
  const result = await deleteSpace(vaultId, userId, space)
  if (result.deletedNotes === 0) {
    res.status(404).json({ error: 'No such collection.' })
    return
  }
  res.json(result)
  void logUsageEvent({
    userId,
    eventType: 'vault_sync',
    metadata: { vault: 'personal', space, deleted: result.deletedNotes, source: 'delete-space' },
  })
}))

// Asset metadata only for now — binary upload/serving lands with the S3-backed
// storage_key wiring; the route exists so the frontend's assetUrl() call has
// somewhere to land without a 404 while a vault has zero assets.
vaultsRouter.get('/mine/assets', asyncHandler(async (_req, res) => {
  res.json([])
}))

// ── Reuse corpus ────────────────────────────────────────────────────────────
//
// Spaces already written, so the eleventh person to ask for Kubernetes gets a
// copy instead of six more model calls. Backed by the global vault, but users
// never read through to it: they get their own copy in their own vault, which
// they can then edit without affecting anyone else.

const listLibrarySpaces = asyncHandler(async (_req, res) => {
  res.json(await librarySpaces())
})

/** Public, like the route. Also served by /api/bootstrap. */
export async function librarySpaces() {
  const globalVaultId = await getGlobalVaultId()
  if (!globalVaultId) return { spaces: [] }
  const rows = await db.select({ path: notes.path }).from(notes).where(eq(notes.vaultId, globalVaultId))
  const counts = new Map<string, number>()
  // Topic titles per space, for the "start an existing collection" card on
  // the home screen: a name alone says little about what you would be
  // signing up for, and the topics are the most honest preview there is.
  const topics = new Map<string, string[]>()
  for (const r of rows) {
    const space = spaceOf(r.path)
    if (!space) continue
    counts.set(space, (counts.get(space) ?? 0) + 1)
    if (r.path.includes('/Topics/')) {
      const list = topics.get(space) ?? []
      list.push((r.path.split('/').pop() ?? r.path).replace(/\.md$/i, ''))
      topics.set(space, list)
    }
  }
  return {
    spaces: [...counts].map(([name, noteCount]) => {
      const t = (topics.get(name) ?? []).sort()
      return {
        name,
        key: normalizeTopic(name),
        noteCount,
        /** Topic notes only — noteCount includes Next Up and _config. */
        topicCount: t.length,
        /** A handful, not all: it is a preview. */
        sampleTopics: t.slice(0, 4),
      }
    }),
  }
}

/** Copy one corpus space into the caller's own vault. Paths the user already
 * has are skipped, never overwritten — adopting must not clobber work. */
vaultsRouter.post('/mine/adopt', asyncHandler(async (req, res) => {
  const space = typeof req.body?.space === 'string' ? req.body.space : null
  if (!space || space.includes('/')) {
    res.status(400).json({ error: 'body.space (a single space name) required' })
    return
  }

  const personalVaultId = await getOrCreatePersonalVaultId(req.user!.id)
  const result = await adoptSpaceInto(personalVaultId, space)
  if (!result.ok) {
    res.status(404).json({
      error: result.reason === 'no-library' ? 'nothing in the library yet' : 'no such space in the library',
    })
    return
  }

  res.json({ adopted: result.adopted, skipped: result.skipped, openPath: result.openPath })
  void logUsageEvent({ userId: req.user!.id, eventType: 'vault_sync', metadata: { adopted: space } })
}))

const MAX_CONTRIBUTION_NOTES = 40
const MAX_CONTRIBUTION_BYTES = 512 * 1024

/** Add freshly generated drafts to the corpus.
 *
 * This is the one place a non-owner writes to the global vault, so it is
 * insert-only: onConflictDoNothing means an existing note — including
 * anything the owner has curated — can never be modified or replaced through
 * here. The worst a caller can do is add a path nobody was using, which the
 * owner can delete from the global-edit view.
 *
 * Only AI-drafted content is sent (see the client), captured at creation
 * before the user has edited anything, so nothing anyone considers private
 * passes through this route. */
vaultsRouter.post('/library/contribute', asyncHandler(async (req, res) => {
  const raw = req.body?.entries
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CONTRIBUTION_NOTES) {
    res.status(400).json({ error: `body.entries must be 1-${MAX_CONTRIBUTION_NOTES} notes` })
    return
  }

  const entries: { path: string; content: string }[] = []
  let total = 0
  for (const e of raw) {
    if (typeof e?.path !== 'string' || typeof e?.content !== 'string') {
      res.status(400).json({ error: 'each entry needs a string path and content' })
      return
    }
    let path: string
    try {
      path = validateVaultPath(e.path)
    } catch (err) {
      res.status(400).json({ error: err instanceof PathError ? err.message : 'invalid path' })
      return
    }
    // Confine contributions to the generated-space layout. Without this a
    // caller could drop a file anywhere in the owner's vault, including over
    // a path the owner intends to use later.
    if (!spaceOf(path)) {
      res.status(400).json({ error: `contributions must live under ${SPACE_ROOT}<space>/` })
      return
    }
    total += Buffer.byteLength(e.content, 'utf8')
    if (total > MAX_CONTRIBUTION_BYTES) {
      res.status(413).json({ error: 'contribution too large' })
      return
    }
    entries.push({ path, content: e.content })
  }

  // Returns 0 when the corpus doesn't exist yet, which is not an error the
  // user caused or can fix — their own notes are already saved either way.
  const added = await contributeToLibrary(entries)
  res.json({ added, skipped: entries.length - added })
}))

// ── Owner-only: editing the raw global vault directly ───────────────────────
const globalRouter = Router()
globalRouter.use(requireOwner)

async function requireGlobalVaultId(res: import('express').Response): Promise<string | null> {
  const id = await getGlobalVaultId()
  if (!id) res.status(404).json({ error: 'global vault not seeded yet — run db:seed-global' })
  return id
}

globalRouter.get('/notes', asyncHandler(async (_req, res) => {
  const vaultId = await requireGlobalVaultId(res)
  if (!vaultId) return
  const rows = await db
    .select({ path: notes.path, sizeBytes: notes.sizeBytes, mtime: notes.mtime })
    .from(notes)
    .where(eq(notes.vaultId, vaultId))
  res.json(
    rows.map((r) => ({ path: r.path, type: 'note' as const, ext: 'md', size: r.sizeBytes, mtime: r.mtime.getTime(), origin: 'global' as const })),
  )
}))

globalRouter.post('/notes/read', asyncHandler(async (req, res) => {
  const vaultId = await requireGlobalVaultId(res)
  if (!vaultId) return
  await readNotes(req, res, vaultId)
}))

globalRouter.get('/note', asyncHandler(async (req, res) => {
  const parsed = parsePathParam(req.query.path)
  if (typeof parsed !== 'string') {
    res.status(400).json(parsed)
    return
  }
  const vaultId = await requireGlobalVaultId(res)
  if (!vaultId) return
  const rows = await db
    .select({ content: notes.content })
    .from(notes)
    .where(and(eq(notes.vaultId, vaultId), eq(notes.path, parsed)))
    .limit(1)
  if (!rows[0]) {
    res.status(404).json({ error: 'note not found' })
    return
  }
  res.json({ content: rows[0].content })
}))

globalRouter.put('/note', asyncHandler(async (req, res) => {
  const parsed = parsePathParam(req.query.path)
  if (typeof parsed !== 'string') {
    res.status(400).json(parsed)
    return
  }
  const content = req.body?.content
  if (typeof content !== 'string') {
    res.status(400).json({ error: 'body.content (string) required' })
    return
  }
  const vaultId = await requireGlobalVaultId(res)
  if (!vaultId) return

  const sizeBytes = Buffer.byteLength(content, 'utf8')
  await db
    .insert(notes)
    .values({ vaultId, path: parsed, content, sizeBytes, mtime: new Date() })
    .onConflictDoUpdate({
      target: [notes.vaultId, notes.path],
      set: { content, sizeBytes, mtime: new Date() },
    })
  res.status(204).end()
  void logUsageEvent({ userId: req.user!.id, eventType: 'note_write', metadata: { vault: 'global', path: parsed } })
}))

globalRouter.get('/assets', asyncHandler(async (_req, res) => {
  res.json([])
}))

vaultsRouter.use('/global', globalRouter)
