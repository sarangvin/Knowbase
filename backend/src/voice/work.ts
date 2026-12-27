// Who records what, and how a finished recording goes live. Shared by the two
// recorders: the owner's Mac (worker.ts, straight to the database) and the HP
// laptop that stands in for it (hp/worker.py, through routes/voice.ts).
//
// Every note is recorded twice. A small, quick model makes the first version,
// so the person who pressed play waits as little as possible. When nobody is
// waiting for a first version, the larger model records the note again and
// that replaces it.
//
// A recorder holds a note by its `claim`, and only for a few minutes at a time
// (`claimed_until`). A laptop that falls asleep stops renewing, and the note
// is free for the other one.
import { randomUUID } from 'node:crypto'
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import { db } from '../db/client.js'
import { voiceovers } from '../db/schema.js'

export type Take = 'fast' | 'good'
export type Worker = 'mac' | 'hp'
export interface Job {
  claim: string
  path: string
  script: string
  take: Take
  /** Nobody can hear this note yet. */
  first: boolean
}

export const MAX_ATTEMPTS = 3
/** Vercel's free plan has 1 GB, and going over it blocks every recording for
 *  thirty days. */
const MAX_BYTES = 900_000_000
/** How long a claim lasts unless renewed. The Mac sleeps without warning and
 *  renews every 30 seconds. The HP renews every ten minutes, because each
 *  renewal wakes the database and its better version takes most of an hour. */
const HOLD: Record<Worker, string> = { mac: '2 minutes', hp: '25 minutes' }
/** How long something must have been waiting before this recorder takes it.
 *  The Mac looks every 15 seconds, so what is still there after a minute it
 *  has not seen. It would also make the better version within minutes. */
const HP_AFTER: Record<Take, string> = { fast: '1 minute', good: '15 minutes' }
/** The Mac can be on and still not available: with its lid shut it wakes for
 *  only 45 seconds at a time, and a video's voiceover can keep Voicebox busy
 *  for ten minutes. It leaves the work to the HP, unless that is off too. */
const AWAY_AFTER = '10 minutes'
/** Replaced recordings are kept this long, for pages that were already open. */
const KEEP_OLD = '1 day'

/** What the quick model could not read, the better one records. A recorder
 *  reports it with an error that starts with this word. */
export const misread = (error: string | null) => !!error?.startsWith('misread')

/** Loaded when a recording arrives, not with the site: it is a third of the
 *  size of everything else, and every cold start would pay for it. */
const blob = () => import('@vercel/blob')
const token = () => process.env.BLOB_READ_WRITE_TOKEN

const free = sql`(claimed_until is null or claimed_until < now())`
const needsFirst = sql`(status in ('queued', 'rendering') and attempts < ${MAX_ATTEMPTS})`
const needsBetter = sql`(status = 'ready' and take = 'fast' and attempts < ${MAX_ATTEMPTS})`

/** Anything still to record, for the queue's mark (voiceovers.ts). */
export const outstanding = sql`(${needsFirst} or ${needsBetter})`

/** The next note for this recorder, now held by it. First versions go before
 *  better ones, and notes somebody pressed play on before ones only lined up.
 *  `only`: just first versions, for looking up from a better one. */
export async function claimJob(worker: Worker, opts: { only?: 'first'; away?: boolean } = {}): Promise<Job | null> {
  const waited = (take: Take) => (worker === 'hp' ? HP_AFTER[take] : opts.away ? AWAY_AFTER : '0 seconds')
  // The Mac holding anything means it is awake and working through the queue.
  const macBusy = worker === 'hp' ? sql`and not exists (select 1 from voiceovers m where m.worker = 'mac' and m.claimed_until > now())` : sql``
  const better = opts.only ? sql`` : sql`or (${needsBetter} and ready_at < now() - ${waited('good')}::interval)`
  const claim = randomUUID()
  const { rows } = await db.execute<{ path: string; script: string; status: string; error: string | null }>(sql`
    update voiceovers set
      claim = ${claim}, worker = ${worker}, claimed_until = now() + ${HOLD[worker]}::interval,
      started_at = now(),
      status = case when status = 'ready' then 'ready' else 'rendering' end
    where path = (
      select path from voiceovers
      where ${free} ${macBusy}
        and ((${needsFirst} and queued_at < now() - ${waited('fast')}::interval) ${better})
      order by (status = 'ready'), asked desc, attempts, queued_at
      limit 1
      for update skip locked
    )
    returning path, script, status, error`)
  const row = rows[0]
  if (!row) return null
  const first = row.status !== 'ready'
  return { claim, path: row.path, script: row.script, first, take: first && !misread(row.error) ? 'fast' : 'good' }
}

/** Seconds until there may be something to claim, or null when nothing is
 *  left. What the other laptop holds is looked at again when its claim ends. */
export async function askAgainIn(): Promise<number | null> {
  const { rows } = await db.execute<{ s: number | null }>(sql`
    select min(case
      when claimed_until > now() then extract(epoch from claimed_until - now()) + 5
      when status = 'ready' then 300 else 30 end)::float8 as s
    from voiceovers where ${outstanding}`)
  const s = rows[0]?.s
  return s == null ? null : Math.max(30, Math.round(s))
}

const held = (claim: string) => eq(voiceovers.claim, claim)

/** False when the note is no longer this recorder's: its text changed, or the
 *  claim ran out and the other laptop took it. */
export async function renewClaim(claim: string, worker: Worker): Promise<boolean> {
  const rows = await db
    .update(voiceovers)
    .set({ claimedUntil: sql`now() + ${HOLD[worker]}::interval` })
    .where(held(claim))
    .returning({ path: voiceovers.path })
  return rows.length > 0
}

/** Somebody may be hearing the note now: a play that started within the last
 *  recording's length and a minute, and has not reached the end. */
async function playing(path: string): Promise<boolean> {
  const { rows } = await db.execute(sql`
    select 1 from voice_log l join voiceovers v on v.path = l.path
    where l.path = ${path} and l.action = 'play'
      and l.seconds < v.seconds - 2
      and l.created_at > now() - make_interval(secs => v.seconds + 60)
    limit 1`)
  return rows.length > 0
}

const slug = (path: string) => path.replace(/^Automated Graph\//, '').replace('/Topics/', '/').replace(/\.md$/, '').replace(/[^\w/]+/g, '-').toLowerCase()

/** Puts a finished recording live. 'playing': not while somebody listens to
 *  the one it replaces, so try again in a minute. 'gone': see renewClaim. */
export async function finishJob(claim: string, take: Take, audio: Buffer, seconds: number): Promise<'done' | 'playing' | 'gone'> {
  const [job] = await db.select().from(voiceovers).where(held(claim))
  if (!job) return 'gone'
  if (job.status === 'ready' && (await playing(job.path))) return 'playing'
  const [{ used }] = await db.select({ used: sql<number>`coalesce(sum(${voiceovers.bytes}), 0)::float8` }).from(voiceovers)
  if (used > MAX_BYTES) throw new Error('audio storage is nearly full')

  const { url } = await (await blob()).put(`voice/${slug(job.path)}.m4a`, audio, {
    access: 'public',
    contentType: 'audio/mp4',
    // A new recording gets a new address, so it is safe to keep for good.
    addRandomSuffix: true,
    cacheControlMaxAge: 31_536_000,
    token: token(),
  })
  const saved = await db
    .update(voiceovers)
    .set({
      status: 'ready', take, url, oldUrl: job.url, seconds, bytes: audio.length, error: null,
      readyAt: sql`now()`, claim: null, claimedUntil: null, attempts: 0,
    })
    .where(held(claim))
    .returning({ path: voiceovers.path })
  // The address before last has no row pointing at it any more.
  await drop(saved.length ? job.oldUrl : url)
  await dropReplaced()
  return saved.length ? 'done' : 'gone'
}

async function drop(url: string | null): Promise<void> {
  if (!url) return
  const { del } = await blob()
  await del(url, { token: token() }).catch((err) => console.warn('[voice] old recording not deleted:', err))
}

async function dropReplaced(): Promise<void> {
  const rows = await db
    .select({ path: voiceovers.path, oldUrl: voiceovers.oldUrl })
    .from(voiceovers)
    .where(and(isNotNull(voiceovers.oldUrl), sql`${voiceovers.readyAt} < now() - ${KEEP_OLD}::interval`))
    .limit(10)
  for (const r of rows) {
    await drop(r.oldUrl)
    await db.update(voiceovers).set({ oldUrl: null }).where(and(eq(voiceovers.path, r.path), eq(voiceovers.oldUrl, r.oldUrl!)))
  }
}

/** After a misread the better model can start straight away. Anything else
 *  waits a little first. A note that already has a recording keeps it,
 *  whatever happens to the better one. Only failures count as attempts: a
 *  claim that ran out was a laptop falling asleep. */
export async function failJob(claim: string, error: string): Promise<void> {
  await db
    .update(voiceovers)
    .set({
      attempts: sql`attempts + 1`,
      status: sql`case when status = 'ready' then 'ready' when attempts + 1 >= ${MAX_ATTEMPTS} then 'failed' else 'queued' end`,
      error: error.slice(0, 500),
      claim: null,
      claimedUntil: sql`case when status <> 'ready' and ${misread(error)} then null else now() + interval '5 minutes' end`,
    })
    .where(held(claim))
}

/** Hands a note back unrecorded, for a recorder that is stopping. */
export async function releaseJob(claim: string): Promise<void> {
  await db
    .update(voiceovers)
    .set({
      status: sql`case when status = 'ready' then 'ready' else 'queued' end`,
      claim: null,
      claimedUntil: null,
    })
    .where(held(claim))
}
