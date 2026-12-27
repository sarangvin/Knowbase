// Who listens to notes, for the admin Listening tab: one row for each play,
// with how far it got, and one for each press on a note with no recording.
//
// Best-effort, like logUsageEvent: a failure is logged and dropped.
import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db/client.js'
import { voiceLog, voiceovers } from '../db/schema.js'
import { isInternal } from '../usage/internal.js'

/** Exactly one of the two: an account, or a visitor's keyed hash. */
export type Listener = { userId: string } | { visitor: string }

const KEEP_DAYS = 90

/** `id` is made by the browser for each play, and sent as it starts, then again
 *  with a higher `seconds` when it pauses, ends or is left. The first is how
 *  work.ts knows not to replace a recording somebody is hearing. Only for notes with a recording,
 *  and only the listener who started a play can add to it. */
export async function logPlay(who: Listener, id: string, path: string, seconds: number): Promise<void> {
  try {
    const [rec] = await db
      .select({ seconds: voiceovers.seconds })
      .from(voiceovers)
      .where(and(eq(voiceovers.path, path), eq(voiceovers.status, 'ready')))
    if (!rec) return
    const same = 'userId' in who ? eq(voiceLog.userId, who.userId) : eq(voiceLog.visitor, who.visitor)
    await db
      .insert(voiceLog)
      .values({ id, ...who, path, action: 'play', seconds: Math.min(seconds, rec.seconds ?? seconds), internal: isInternal() })
      .onConflictDoUpdate({
        target: voiceLog.id,
        set: { seconds: sql`greatest(${voiceLog.seconds}, excluded.seconds)` },
        setWhere: and(same, eq(voiceLog.path, path)),
      })
    // Housekeeping on roughly one write in fifty.
    if (Math.random() < 0.02) {
      await db.delete(voiceLog).where(sql`${voiceLog.createdAt} < now() - make_interval(days => ${KEEP_DAYS})`)
    }
  } catch (err) {
    console.error('[voice] play not logged', err)
  }
}

/** Pressed Listen on a note that had no recording. Pressing again while it
 *  waits is the same request, so it counts once an hour. */
export async function logRequest(who: Listener, path: string): Promise<void> {
  try {
    const same = 'userId' in who ? eq(voiceLog.userId, who.userId) : eq(voiceLog.visitor, who.visitor)
    const [recent] = await db
      .select({ id: voiceLog.id })
      .from(voiceLog)
      .where(and(same, eq(voiceLog.path, path), eq(voiceLog.action, 'request'), sql`${voiceLog.createdAt} > now() - interval '1 hour'`))
      .limit(1)
    if (recent) return
    await db.insert(voiceLog).values({ id: sql`gen_random_uuid()`, ...who, path, action: 'request', internal: isInternal() })
  } catch (err) {
    console.error('[voice] request not logged', err)
  }
}
