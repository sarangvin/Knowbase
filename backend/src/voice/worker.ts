// Records the notes people pressed play on. Runs on the owner's Mac, never on
// Vercel: the voice is a clone in the Voicebox app there. Kept running by
// launchd (scripts/voice-worker.sh install). While the Mac is asleep the HP
// laptop does the same work (hp/worker.py); work.ts decides who gets what.
//
// It asks the site every few seconds whether the queue has changed, an answer
// that comes from Vercel's cache, and only then connects to the database. A
// sleeping laptop asks nothing.
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { askAgainIn, claimJob, failJob, finishJob, renewClaim, type Job, type Take } from './work.js'

const run = promisify(execFile)
const SITE = process.env.VOICE_SITE ?? 'https://rabbitholelearn.app'
const VOICEBOX = 'http://127.0.0.1:17493'
const PROFILE = process.env.VOICE_PROFILE ?? 'Sarang (take 2)'
const POLL_MS = 15_000
const RENEW_MS = 30_000
/** Silence between paragraphs. */
const BREATH_S = 0.45
/** Below this the take is wrong somewhere, and is recorded again. Numbers
 *  written as digits cost a few points in a perfect one. */
const GOOD = 0.9
const USABLE = 0.75
/** The quick model garbles more than about 500 characters at once, so it gets
 *  long paragraphs in pieces. It also reads about a fifth faster than the
 *  owner does, and is slowed to match (`tempo`), so the versions sound alike. */
const MODELS: Record<Take, { voicebox: Record<string, string | number>; tries: number; tempo: number }> = {
  fast: { voicebox: { engine: 'luxtts', max_chunk_chars: 300 }, tries: 2, tempo: 0.82 },
  good: { voicebox: { engine: 'qwen', model_size: '1.7B' }, tries: 3, tempo: 1 },
}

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

async function speak(take: Take, profile: string, text: string, seed: number, out: string): Promise<void> {
  const { id } = (await http(`${VOICEBOX}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile_id: profile, text, language: 'en', ...MODELS[take].voicebox, seed, require_downloaded: true }),
  }).then((r) => r.json())) as { id: string }
  // Long, because a video's voiceover may be ahead of it in the app.
  const until = Date.now() + 45 * 60_000
  for (;;) {
    await sleep(take === 'fast' ? 300 : 2000)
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

/** The whole script as one .m4a, each paragraph recorded and checked alone.
 *  `between` runs before each paragraph. */
async function record(job: Job, dir: string, between: () => Promise<void>): Promise<{ audio: Buffer; seconds: number }> {
  const { voicebox: _, tries, tempo } = MODELS[job.take]
  const profile = await profileId()
  const best = job.script.split('\n\n').map((text) => ({ text, wav: '', score: -1 }))
  for (let take = 0; take < tries; take++) {
    const redo = best.map((b, i) => ({ b, i })).filter(({ b }) => b.score < GOOD)
    if (!redo.length) break
    const takes: { wav: string; text: string }[] = []
    for (const { b, i } of redo) {
      await between()
      const wav = join(dir, `${i}-${take}.wav`)
      await speak(job.take, profile, b.text, 42 + take, wav)
      takes.push({ wav, text: b.text })
    }
    ;(await scores(takes)).forEach((score, k) => {
      const { b, i } = redo[k]
      if (score < GOOD) log(`  paragraph ${i + 1}, take ${take + 1}: matches ${score}`)
      if (score > b.score) Object.assign(b, { score, wav: takes[k].wav })
    })
  }
  const bad = best.find((b) => b.score < USABLE)
  // Starts with "misread", see work.ts.
  if (bad) throw new Error(`misread (${bad.score}): ${bad.text.slice(0, 80)}`)

  const file = join(dir, 'out.m4a')
  const pads = best.map((_, i) => `[${i}]aresample=48000,atempo=${tempo},apad=pad_dur=${BREATH_S}[p${i}]`)
  const graph = `${pads.join(';')};${best.map((_, i) => `[p${i}]`).join('')}concat=n=${best.length}:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=11[out]`
  await run('ffmpeg', [
    '-v', 'error', '-y', ...best.flatMap((b) => ['-i', b.wav]),
    '-filter_complex', graph, '-map', '[out]',
    '-ac', '1', '-ar', '48000', '-c:a', 'aac', '-b:a', '56k', '-movflags', '+faststart', file,
  ])
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])
  return { audio: await readFile(file), seconds: Math.round(Number(stdout)) }
}

/** Records one note and puts it live. While it makes a better version, first
 *  versions that come in go before its next paragraph. */
async function work(job: Job): Promise<void> {
  log(`${job.first ? 'recording' : 'better version of'} ${job.path} (${job.take})`)
  const began = Date.now()
  const dir = await mkdtemp(join(tmpdir(), 'voice-'))
  let lost = false
  const renew = setInterval(() => {
    renewClaim(job.claim, 'mac').then((held) => (lost = !held), () => {})
  }, RENEW_MS)
  const between = async () => {
    if (lost) throw new Error('claim lost')
    if (!job.first) await firstVersions()
  }
  try {
    const { audio, seconds } = await record(job, dir, between)
    for (;;) {
      const result = await finishJob(job.claim, job.take, audio, seconds)
      if (result === 'done') log(`  ready (${job.take}): ${seconds}s, ${Math.round(audio.length / 1000)} KB, took ${Math.round((Date.now() - began) / 1000)}s`)
      if (result === 'gone') log('  no longer needed')
      if (result !== 'playing') break
      log('  somebody is listening, replacing it later')
      await sleep(60_000)
      await between()
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    log(`  failed: ${error}`)
    // Does nothing if the claim was lost.
    await failJob(job.claim, error)
  } finally {
    clearInterval(renew)
    await rm(dir, { recursive: true, force: true })
  }
}

async function firstVersions(): Promise<void> {
  for (let job; (job = await claimJob('mac', { only: 'first', away: await away() })); ) await work(job)
}

/** On, but not available (work.ts): awake for a moment with the lid shut, or
 *  Voicebox is recording something else, which it does one at a time. Asked
 *  only between our own recordings, so whatever is running is not ours. */
async function away(): Promise<boolean> {
  const { stdout } = await run('pmset', ['-g', 'systemstate']).catch(() => ({ stdout: 'Graphics' }))
  if (!stdout.includes('Graphics')) return true
  const tasks = await http(`${VOICEBOX}/tasks/active`)
    .then((r) => r.json() as Promise<{ generations: unknown[] }>)
    .catch(() => null)
  return !!tasks?.generations.length
}

if (!process.env.BLOB_READ_WRITE_TOKEN) throw new Error('BLOB_READ_WRITE_TOKEN is not set')
let seen: string | null | undefined
/** When to look again without the queue changing, for what was left over. */
let due = 0
log(`watching ${SITE}`)
for (;;) {
  try {
    const { mark } = (await http(`${SITE}/api/voice/queue`).then((r) => r.json())) as { mark: string | null }
    if ((mark && mark !== seen) || Date.now() >= due) {
      const awake = spawn('caffeinate', ['-i', '-w', String(process.pid)])
      awake.on('error', () => {})
      try {
        for (let job; (job = await claimJob('mac', { away: await away() })); ) await work(job)
      } finally {
        awake.kill()
      }
      const again = await askAgainIn()
      due = again == null ? Infinity : Date.now() + again * 1000
      seen = mark
    }
  } catch (err) {
    log('not reachable:', err instanceof Error ? err.message : err)
    await sleep(60_000)
  }
  await sleep(POLL_MS)
}
