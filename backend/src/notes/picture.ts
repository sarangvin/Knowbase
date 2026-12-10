// Getting a note its picture when somebody opens it: who may cause a search,
// and making sure each note is searched for once, for everyone.
//
// The library's copy of a note is the one that is searched for and the one
// that keeps the answer, whoever asked. Visitors read that copy; a signed-in
// reader has their own, and gets the stored answer copied into it without a
// search. Only a note the library does not have is looked at on its own.
//
// Searching on the library's text, not the reader's, also means nothing a
// reader typed into their own note can end up in a caption others see.
import { and, eq, gt, ne, sql } from 'drizzle-orm'
import { db } from '../db/client.js'
import { imageSearches } from '../db/schema.js'
import { ANON_LIMITS, FREE_IMAGES_PER_DAY } from '../plans.js'
import { SINCE_QUOTA_RESET, callsSinceQuotaReset } from '../usage/quotaWindow.js'
import { isPending } from '../vault/hidden.js'
import { getGlobalVaultId, spaceOf } from '../vault/spaces.js'
import { findNoteImage, imageSettled, imagesUsed, paragraphsOf, storedImage, writeImage, type ImageResult } from './image.js'
import { loadOwnNote, writeOwnNote } from './questions.js'

/** Somebody reading, and what they may cause. `free` readers also share
 *  FREE_IMAGES_PER_DAY. */
export type Reader = { toStart: number; perDay: number; free: boolean } & (
  | { userId: string; vaultId: string }
  | { visitor: string }
)

/** Longer than any search takes; after it, one that never reported back is
 *  not holding the note any more. */
const RUNNING = sql`now() - interval '2 minutes'`
const DAY = sql`now() - interval '24 hours'`

/** Take one search from the reader's allowance. Null if there is none left, or
 *  the same note is being looked at for someone right now.
 *
 *  The row goes in before anything is counted, and only rows ahead of it are
 *  counted, so of requests fired together the first ones get through. */
async function reserve(r: Reader, path: string): Promise<string | null> {
  const who = 'userId' in r ? { userId: r.userId } : { visitor: r.visitor }
  const [row] = await db.insert(imageSearches).values({ ...who, path, free: r.free }).returning({ id: imageSearches.id })
  const mine = 'userId' in r ? eq(imageSearches.userId, r.userId) : eq(imageSearches.visitor, r.visitor)
  const ahead = sql`(${imageSearches.createdAt}, ${imageSearches.id}) < (select created_at, id from image_searches where id = ${row.id})`
  const n = (q: ReturnType<typeof and>) =>
    db.select({ n: sql<number>`count(*)::int` }).from(imageSearches).where(and(ahead, q)).then((x) => x[0]?.n ?? 0)
  // A search that failed gave the reader nothing, so it is not taken off
  // their allowance; it is still capped, at ten tries a day.
  const worked = ne(imageSearches.outcome, 'failed')
  const [total, today, tries, samePath, shared, key] = await Promise.all([
    n(and(mine, worked)),
    n(and(mine, worked, gt(imageSearches.createdAt, DAY))),
    r.free ? n(and(mine, gt(imageSearches.createdAt, DAY))) : 0,
    n(and(eq(imageSearches.path, path), eq(imageSearches.outcome, 'running'), gt(imageSearches.createdAt, RUNNING))),
    r.free ? n(and(eq(imageSearches.free, true), sql`${imageSearches.createdAt} >= ${SINCE_QUOTA_RESET}`)) : 0,
    r.free ? callsSinceQuotaReset() : 0,
  ])
  const allowed =
    (total < r.toStart || today < r.perDay) &&
    tries < 10 &&
    samePath === 0 &&
    shared < FREE_IMAGES_PER_DAY &&
    key < ANON_LIMITS.keyCeiling
  if (allowed) return row.id
  await db.delete(imageSearches).where(eq(imageSearches.id, row.id))
  return null
}

/** Write into the note as it is now, not as it was when the search began: that
 *  takes seconds, and the reader may have typed into My Notes meanwhile. */
async function store(vaultId: string, path: string, result: (raw: string) => ImageResult | null): Promise<string | null> {
  const fresh = await loadOwnNote(vaultId, path)
  if (!fresh || imageSettled(fresh.content)) return null
  const r = result(fresh.content)
  const next = r && writeImage(fresh.content, r, new Date().toISOString().slice(0, 10))
  if (next) await writeOwnNote(vaultId, path, next)
  return next
}

/** The stored answer, placed in a copy whose wording may have drifted. */
function copyOf(from: string) {
  return (raw: string): ImageResult | null => {
    const s = storedImage(from)
    if (!s || 'none' in s) return s
    const paragraphs = paragraphsOf(raw)
    const under = paragraphs[Math.min(s.index, paragraphs.length - 1)]
    return under ? { markdown: s.markdown, under } : null
  }
}

/** The reader's note with its picture, or null if nothing changed. Throws
 *  nothing a reader needs to know about: the note stands without it. */
export async function pictureFor(r: Reader, path: string): Promise<string | null> {
  const libraryId = await getGlobalVaultId()
  const ownId = 'userId' in r ? r.vaultId : null
  const [own, shared] = await Promise.all([
    ownId ? loadOwnNote(ownId, path) : null,
    libraryId ? loadOwnNote(libraryId, path) : null,
  ])
  const mine = ownId ? own : shared
  if (!mine || isPending(mine.content)) return null
  // A visitor's page may be a few minutes old (it is cached), so what the
  // library has now can still be news to them.
  if (imageSettled(mine.content)) return ownId ? null : mine.content
  if (ownId && shared && imageSettled(shared.content)) return store(ownId, path, copyOf(shared.content))

  const useShared = !!shared && !isPending(shared.content) && paragraphsOf(shared.content).length > 0
  const base = useShared ? shared! : mine
  const baseId = useShared ? libraryId! : ownId!
  const paragraphs = paragraphsOf(base.content)
  const space = spaceOf(path)
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey || !space || paragraphs.length === 0) return null

  const id = await reserve(r, path)
  if (!id) return null
  let outcome = 'failed'
  try {
    const result = await findNoteImage({
      apiKey,
      title: (path.split('/').pop() ?? path).replace(/\.md$/i, ''),
      space,
      paragraphs,
      avoid: await imagesUsed(baseId, space),
      userId: 'userId' in r ? r.userId : undefined,
    })
    outcome = 'none' in result ? result.none : 'found'
    const stored = await store(baseId, path, () => result)
    if (baseId !== ownId && ownId && stored) return await store(ownId, path, copyOf(stored))
    return stored
  } catch (err) {
    // Not recorded in the note, so a later visit tries again.
    console.warn(`[note-image] ${path}:`, err instanceof Error ? err.message : err)
    return null
  } finally {
    await db.update(imageSearches).set({ outcome }).where(eq(imageSearches.id, id))
  }
}
