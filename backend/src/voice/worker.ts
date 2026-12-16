// Records the notes people pressed play on. Runs on the owner's laptop, never
// on Vercel: the voice is a clone in the Voicebox app there. Kept running by
// launchd (scripts/voice-worker.sh install).
//
// It asks the site every few seconds whether the queue has changed, an answer
// that comes from Vercel's cache, and only then connects to the database. A
// sleeping laptop asks nothing; the queue keeps until it wakes.
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { del, put } from '@vercel/blob'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { db } from '../db/client.js'
import { voiceovers } from '../db/schema.js'

const run = promisify(execFile)
const SITE = process.env.VOICE_SITE ?? 'https://rabbitholelearn.app'
const VOICEBOX = 'http://127.0.0.1:17493'
const PROFILE = process.env.VOICE_PROFILE ?? 'Sarang (take 2)'
const token = process.env.BLOB_READ_WRITE_TOKEN
const POLL_MS = 15_000
/** Silence between paragraphs. */
const BREATH_S = 0.45
/** Below this the take is wrong somewhere, and is recorded again. Numbers
 *  written as digits cost a few points in a perfect one. */
const GOOD = 0.9
const USABLE = 0.75
const TAKES = 3
const MAX_ATTEMPTS = 3
/** Vercel's free plan has 1 GB, and going over it blocks every recording for
 *  thirty days. */
const MAX_BYTES = 900_000_000

const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const http = async (url: string, init: RequestInit = {}) => {
  // Timed, because a request cut off by the laptop sleeping never ends.
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000), ...init })
  if (!res.ok) throw new Error(`${new URL(url).pathname}: ${res.status} ${(await res.text()).slice(0, 200)}`)
  return res
}

/** The voice's id in Voicebox, opening the app if it is closed. */
async function profileId(): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const list = await http(`${VOICEBOX}/profiles`)
      .then((r) => r.json() as Promise<{ id: string; name: string }[]>)
      .catch(() => null)
    if (list) {
      const p = list.find((x) => x.name === PROFILE)
      if (!p) throw new Error(`no Voicebox profile named ${PROFILE}`)
      return p.id
    }
    if (i === 0) await run('open', ['-g', '-a', 'Voicebox'])
    await sleep(2000)
  }
  throw new Error('Voicebox did not start')
}

async function speak(profile: string, text: string, seed: number, out: string): Promise<void> {
  const { id } = (await http(`${VOICEBOX}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile_id: profile, text, language: 'en', engine: 'qwen', model_size: '1.7B', seed, require_downloaded: true }),
  }).then((r) => r.json())) as { id: string }
  // Long, because a video's voiceover may be ahead of it in the app.
  const until = Date.now() + 45 * 60_000
  for (;;) {
    await sleep(2000)
    const h = (await http(`${VOICEBOX}/history/${id}`).then((r) => r.json())) as { status: string; error?: string }
    if (h.status === 'completed') break
    if (h.status === 'failed' || h.status === 'cancelled') throw new Error(`Voicebox: ${h.error ?? h.status}`)
    if (Date.now() > until) throw new Error('Voicebox took too long')
  }
  const wav = await http(`${VOICEBOX}/audio/${id}`)
  await writeFile(out, new Uint8Array(await wav.arrayBuffer()))
  // Ours, and copied: the app's own list is for the owner's takes.
  await http(`${VOICEBOX}/history/${id}`, { method: 'DELETE' }).catch(() => {})
}

/** How closely each take matches its text (check.py). */
async function scores(takes: { wav: string; text: string }[]): Promise<number[]> {
  const child = spawn('/usr/bin/python3', [join(dirname(fileURLToPath(import.meta.url)), 'check.py')], { stdio: ['pipe', 'pipe', 'inherit'] })
  let out = ''
  child.stdout.on('data', (d) => (out += d))
  child.stdin.end(JSON.stringify(takes))
  const code = await new Promise((resolve, reject) => child.on('close', resolve).on('error', reject))
  if (code !== 0) throw new Error(`check.py exited with ${code}`)
  return JSON.parse(out.trim().split('\n').pop()!) as number[]
}

/** The whole script as one .m4a, each paragraph recorded and checked alone. */
async function record(script: string, dir: string): Promise<{ file: string; seconds: number }> {
  const profile = await profileId()
  const best = script.split('\n\n').map((text) => ({ text, wav: '', score: -1 }))
  for (let take = 0; take < TAKES; take++) {
    const redo = best.map((b, i) => ({ b, i })).filter(({ b }) => b.score < GOOD)
    if (!redo.length) break
    const takes: { wav: string; text: string }[] = []
    for (const { b, i } of redo) {
      const wav = join(dir, `${i}-${take}.wav`)
      await speak(profile, b.text, 42 + take, wav)
      takes.push({ wav, text: b.text })
    }
    ;(await scores(takes)).forEach((score, k) => {
      const { b, i } = redo[k]
      if (score < GOOD) log(`  paragraph ${i + 1}, take ${take + 1}: matches ${score}`)
      if (score > b.score) Object.assign(b, { score, wav: takes[k].wav })
    })
  }
  const bad = best.find((b) => b.score < USABLE)
  if (bad) throw new Error(`misread (${bad.score}): ${bad.text.slice(0, 80)}`)

  const file = join(dir, 'out.m4a')
  const pads = best.map((_, i) => `[${i}]aresample=48000,apad=pad_dur=${BREATH_S}[p${i}]`)
  const graph = `${pads.join(';')};${best.map((_, i) => `[p${i}]`).join('')}concat=n=${best.length}:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=11[out]`
  await run('ffmpeg', [
    '-v', 'error', '-y', ...best.flatMap((b) => ['-i', b.wav]),
    '-filter_complex', graph, '-map', '[out]',
    '-ac', '1', '-ar', '48000', '-c:a', 'aac', '-b:a', '56k', '-movflags', '+faststart', file,
  ])
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])
  return { file, seconds: Math.round(Number(stdout)) }
}

const slug = (path: string) => path.replace(/^Automated Graph\//, '').replace('/Topics/', '/').replace(/\.md$/, '').replace(/[^\w/]+/g, '-').toLowerCase()

/** The next note in the queue, recorded. False when there is none. */
async function next(): Promise<boolean> {
  const [job] = await db
    .select()
    .from(voiceovers)
    .where(eq(voiceovers.status, 'queued'))
    .orderBy(desc(voiceovers.asked), asc(voiceovers.attempts), asc(voiceovers.queuedAt))
    .limit(1)
  if (!job) return false
  // The note may be rewritten, and queued again, while this one is recorded.
  const mine = and(eq(voiceovers.path, job.path), eq(voiceovers.script, job.script))
  await db.update(voiceovers).set({ status: 'rendering', startedAt: sql`now()`, attempts: job.attempts + 1 }).where(mine)
  log(`recording ${job.path}`)
  const dir = await mkdtemp(join(tmpdir(), 'voice-'))
  const awake = spawn('caffeinate', ['-i', '-w', String(process.pid)])
  awake.on('error', () => {})
  try {
    const [{ used }] = await db.select({ used: sql<number>`coalesce(sum(${voiceovers.bytes}), 0)::float8` }).from(voiceovers)
    if (used > MAX_BYTES) throw new Error('audio storage is nearly full')
    const { file, seconds } = await record(job.script, dir)
    const { size } = await stat(file)
    const { url } = await put(`voice/${slug(job.path)}.m4a`, await readFile(file), {
      access: 'public',
      contentType: 'audio/mp4',
      // A new recording gets a new address, so it is safe to keep for good.
      addRandomSuffix: true,
      cacheControlMaxAge: 31_536_000,
      token,
    })
    const saved = await db
      .update(voiceovers)
      .set({ status: 'ready', url, seconds, bytes: size, error: null, readyAt: sql`now()` })
      .where(mine)
      .returning({ path: voiceovers.path })
    const old = saved.length ? job.url : url
    if (old) await del(old, { token }).catch((err) => log('  old recording not deleted:', err))
    log(`  ready: ${seconds}s, ${Math.round(size / 1000)} KB`)
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    log(`  failed: ${error}`)
    await db
      .update(voiceovers)
      .set({ status: job.attempts + 1 >= MAX_ATTEMPTS ? 'failed' : 'queued', error })
      .where(mine)
    await sleep(60_000)
  } finally {
    awake.kill()
    await rm(dir, { recursive: true, force: true })
  }
  return true
}

if (!token) throw new Error('BLOB_READ_WRITE_TOKEN is not set')
// One worker, so anything still "rendering" was cut off by the last one ending.
let seen: string | null | undefined
let fresh = true
log(`watching ${SITE}`)
for (;;) {
  try {
    const { mark } = (await http(`${SITE}/api/voice/queue`).then((r) => r.json())) as { mark: string | null }
    if (fresh || (mark && mark !== seen)) {
      if (fresh) await db.update(voiceovers).set({ status: 'queued' }).where(eq(voiceovers.status, 'rendering'))
      fresh = false
      while (await next());
      seen = mark
    }
  } catch (err) {
    log('not reachable:', err instanceof Error ? err.message : err)
    await sleep(60_000)
  }
  await sleep(POLL_MS)
}
