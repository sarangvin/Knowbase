// Saving a note the reader wrote, within limits.
//
// The database is shared and small (0.5 GB), and anybody with a Google
// account can save, so without these one account could fill it for everyone.
// The numbers are per plan, in plans.ts.
import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db/client.js'
import { notes, vaults } from '../db/schema.js'
import type { StorageLimits } from '../plans.js'

/** `before` is the text it replaced, null for a new note. */
export type Saved = { before: string | null } | { error: string }

/** Create or replace a note. One that is not getting bigger is always saved,
 *  so a vault at its limit, or over it after a plan ended, can still be
 *  edited and trimmed. */
export async function saveOwnNote(vaultId: string, path: string, content: string, limit: StorageLimits): Promise<Saved> {
  const sizeBytes = Buffer.byteLength(content, 'utf8')
  return db.transaction(async (tx) => {
    // Held to the end, so saves sent at once are measured one after another.
    await tx.select({ id: vaults.id }).from(vaults).where(eq(vaults.id, vaultId)).for('update')
    const [before] = await tx
      .select({ content: notes.content, sizeBytes: notes.sizeBytes })
      .from(notes)
      .where(and(eq(notes.vaultId, vaultId), eq(notes.path, path)))
      .limit(1)

    if (!before || sizeBytes > before.sizeBytes) {
      if (sizeBytes > limit.noteBytes) {
        return { error: `This note is too long to save (the most is ${limit.noteBytes / 1000} KB). Split it into smaller notes.` }
      }
      const [used] = await tx
        .select({ bytes: sql<number>`coalesce(sum(${notes.sizeBytes}), 0)::float8`, count: sql<number>`count(*)::int` })
        .from(notes)
        .where(eq(notes.vaultId, vaultId))
      if (used.bytes - (before?.sizeBytes ?? 0) + sizeBytes > limit.vaultBytes || (!before && used.count >= limit.notes)) {
        return { error: 'Your vault is full. Delete a collection you no longer need, then save again.' }
      }
    }

    const mtime = new Date()
    await tx
      .insert(notes)
      .values({ vaultId, path, content, sizeBytes, mtime })
      .onConflictDoUpdate({ target: [notes.vaultId, notes.path], set: { content, sizeBytes, mtime } })
    return { before: before?.content ?? null }
  })
}
