// Listening to a note, in the owner's own voice.
//
// The voice runs in the Voicebox app on the owner's laptop, so nothing here
// makes audio. Pressing play on a note that has no recording puts it in a
// queue (`voiceovers`), along with the note after it; the laptop works through
// the queue (worker.ts), uploads each recording to Vercel Blob and writes its
// address back. After that everybody who presses play on the note hears it.
//
// Only library notes, and always the library's text, never the reader's copy:
// otherwise anybody could type words into a note and have them spoken in the
// owner's voice.
import { dangerouslyDeleteByTag } from '@vercel/functions'
import { and, eq, gt, inArray, sql } from 'drizzle-orm'
import { db } from '../db/client.js'
import { notes, voiceovers } from '../db/schema.js'
import { isPending, titleOf } from '../vault/hidden.js'
import { getGlobalVaultId } from '../vault/spaces.js'
import { scriptOf } from './script.js'

/** Recordings one reader can queue in 24 hours. Each press can queue two. */
const PER_READER = 20
/** Recordings waiting at once, for everyone: a few hours of the laptop. */
const MAX_WAITING = 40
/** How long before a note that could not be recorded may be tried again. */
const RETRY_FAILED = sql`now() - interval '6 hours'`

/** The laptop's polls are answered from Vercel's cache under this tag, so
 *  waiting for work wakes neither a function nor the database. */
export const QUEUE_TAG = 'voice-queue'

export type Voice =
  /** Not a note that can be listened to. */
  | { status: 'unavailable' }
  | { status: 'none' | 'queued' | 'failed' | 'full' }
  | { status: 'rendering'; minutes: number }
  | { status: 'ready'; url: string; seconds: number }

/** Voicebox takes about this long for each character of script (measured on
 *  the M5), so a reader can be told roughly how long is left. */
const SECONDS_PER_CHAR = 0.2

/** What would be read out for each of these notes, for those that can be. */
async function scriptsFor(paths: string[]): Promise<Map<string, string>> {
  const libraryId = await getGlobalVaultId()
  if (!libraryId) return new Map()
  const rows = await db
    .select({ path: notes.path, content: notes.content })
    .from(notes)
    .where(and(eq(notes.vaultId, libraryId), inArray(notes.path, paths)))
  return new Map(
    rows
      .filter((r) => !isPending(r.content))
      .map((r) => [r.path, scriptOf(titleOf(r.path), r.content)] as const)
      .filter(([, script]) => script),
  )
}

type Row = typeof voiceovers.$inferSelect

/** A row for an older text of the note counts as no recording. */
function view(script: string | undefined, row: Row | undefined): Voice {
  if (!script) return { status: 'unavailable' }
  if (!row || row.script !== script) return { status: 'none' }
  if (row.status === 'ready' && row.url) return { status: 'ready', url: row.url, seconds: row.seconds ?? 0 }
  const spent = (Date.now() - (row.startedAt ?? row.queuedAt).getTime()) / 1000
  // Far longer than any takes: the laptop went to sleep on it, and nobody
  // knows when it will be back.
  if (row.status === 'rendering' && spent < 45 * 60) {
    const left = script.length * SECONDS_PER_CHAR - spent
    return { status: 'rendering', minutes: Math.max(1, Math.ceil(left / 60)) }
  }
  return { status: row.status === 'failed' ? 'failed' : 'queued' }
}

async function rowOf(path: string): Promise<Row | undefined> {
  return (await db.select().from(voiceovers).where(eq(voiceovers.path, path)).limit(1))[0]
}

export async function voiceOf(path: string): Promise<Voice> {
  const [scripts, row] = await Promise.all([scriptsFor([path]), rowOf(path)])
  return view(scripts.get(path), row)
}

/** Somebody pressed play on `path`; `next` is the note they would open after
 *  it. Queues whichever of the two has no recording. */
export async function askForVoice(asker: string, path: string, next: string | null): Promise<Voice> {
  const scripts = await scriptsFor(next && next !== path ? [path, next] : [path])
  if (!scripts.has(path)) return { status: 'unavailable' }

  const count = (q: ReturnType<typeof and>) =>
    db.select({ n: sql<number>`count(*)::int` }).from(voiceovers).where(q).then((r) => r[0]?.n ?? 0)
  const [mine, waiting] = await Promise.all([
    count(and(eq(voiceovers.asker, asker), gt(voiceovers.queuedAt, sql`now() - interval '24 hours'`))),
    count(inArray(voiceovers.status, ['queued', 'rendering'])),
  ])
  let room = Math.min(PER_READER - mine, MAX_WAITING - waiting)

  for (const p of [path, next]) {
    const script = p && scripts.get(p)
    if (!p || !script) continue
    const asked = p === path
    if (room > 0) {
      // Queues it only if it is new, its text has changed, or it failed a
      // while ago. `url` is kept, so the worker can delete the old recording.
      const fresh = await db
        .insert(voiceovers)
        .values({ path: p, script, asked, asker })
        .onConflictDoUpdate({
          target: voiceovers.path,
          set: { script, asked, asker, status: 'queued', attempts: 0, error: null, queuedAt: sql`now()`, startedAt: null },
          setWhere: sql`${voiceovers.script} <> excluded.script
            or (${voiceovers.status} = 'failed' and ${voiceovers.queuedAt} < ${RETRY_FAILED})`,
        })
        .returning({ path: voiceovers.path })
      if (fresh.length) room--
    }
    // It was only lined up behind another note; now somebody is waiting for it.
    if (asked) await db.update(voiceovers).set({ asked: true }).where(and(eq(voiceovers.path, p), eq(voiceovers.asked, false)))
  }

  const now = view(scripts.get(path), await rowOf(path))
  // Every time, not only when something was added: if the laptop missed an
  // earlier one, pressing again reaches it.
  await dangerouslyDeleteByTag(QUEUE_TAG).catch((err) => console.warn('[voice] purge failed:', err))
  return now.status === 'none' ? { status: 'full' } : now
}

/** Changes whenever something is added to the queue, and is null when it is
 *  empty. Says nothing about what is in it: anybody can read this. */
export async function queueMark(): Promise<string | null> {
  const [row] = await db
    .select({ at: sql<string | null>`max(extract(epoch from ${voiceovers.queuedAt}))::text` })
    .from(voiceovers)
    .where(eq(voiceovers.status, 'queued'))
  return row?.at ?? null
}
