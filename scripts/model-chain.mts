// Behaviour of the model fallback chain, with Google faked: no model requests are made or spent.
// Needs a local DATABASE_URL (it logs a few usage events against a throwaway user, then deletes them):
//   cd backend && npx tsx --env-file=.env ../scripts/model-chain.mts
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { sql } from 'drizzle-orm'
import { db } from '../backend/src/db/client.ts'
import { meteredGeminiCall, streamGeminiWithFallback, ModelTimeoutError } from '../backend/src/llm/meter.ts'
import { configuredChain, isBestEffort, modelChain } from '../backend/src/llm/models.ts'

if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? '')) throw new Error('local DATABASE_URL only')
const flash = configuredChain().filter(isBestEffort)
const lite = configuredChain().find((m) => !isBestEffort(m))!

type Behaviour = 'ok' | 'hang' | 'daily' | 'minute'
let behave: (m: string) => Behaviour = () => 'ok'
let asked: string[] = []
globalThis.fetch = (async (url: any, init: any) => {
  const u = String(url)
  if (u.includes('/models?')) return new Response('{}', { status: 500 }) // no listing: chain used as is
  const m = /models\/([^:]+):/.exec(u)![1]
  asked.push(m)
  const b = behave(m)
  if (b === 'hang') return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))))
  if (b !== 'ok') {
    const per = b === 'daily' ? 'Day' : 'Minute'
    return new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: `GenerateRequestsPer${per}PerProjectPerModel-FreeTier` }] }] } }), { status: 429 })
  }
  return new Response(`data: {"candidates":[{"content":{"parts":[{"text":"${m}"}]},"finishReason":"STOP"}]}\r\n\r\n`)
}) as typeof fetch

// Run as a second, cold process: what would an instance with no memory try first?
if (process.argv[2] === 'cold') {
  console.log((await modelChain('k'))[0])
  process.exit(0)
}

let failed = 0
const check = (name: string, ok: boolean, detail: unknown = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`)
}
const run = async (timeoutMs: number, userId?: string) => {
  asked = []
  const t = Date.now()
  const out = await meteredGeminiCall('k', 's', 'u', { source: 'test', timeoutMs, userId })
  return { out, ms: Date.now() - t, asked }
}
const ask = async () => {
  asked = []
  const t = Date.now()
  let out = ''
  for await (const c of streamGeminiWithFallback('k', 's', 'u', () => {}, () => {})) out += c
  return { out, ms: Date.now() - t, asked }
}

const userId = randomUUID()
await db.execute(sql`INSERT INTO users (id, email, google_sub, access_approved) VALUES (${userId}, ${userId + '@test.invalid'}, ${userId}, true)`)
try {
  let r = await run(25_000)
  check('the strongest model answers when it can', r.out === flash[0], r.out)

  // Every Flash model capped, in one call: each is asked once, then never again.
  behave = (m) => (isBestEffort(m) ? 'daily' : 'ok')
  r = await run(25_000, userId)
  check('all Flash capped: Flash-Lite answers the same call', r.out === lite && r.asked.length === flash.length + 1, `${r.ms}ms, asked ${r.asked.length}`)
  r = await run(25_000, userId)
  check('next call goes straight to Flash-Lite', r.asked.length === 1 && r.asked[0] === lite, `${r.ms}ms, asked ${r.asked.length}`)
  await new Promise((res) => setTimeout(res, 300)) // the log write is fire-and-forget
  const cold = execFileSync('npx', ['tsx', fileURLToPath(import.meta.url), 'cold'], { env: process.env }).toString().trim()
  check('a cold instance goes straight to Flash-Lite too', cold === lite, cold)
} finally {
  await db.execute(sql`DELETE FROM users WHERE id = ${userId}`)
}

// The rest needs models that are not benched, so each runs on names of its own.
const fresh = (n: number) => {
  process.env.GEMINI_MODELS = [`gemini-9.${n}-flash`, `gemini-9.${n}1-flash`, `gemini-9.${n}2-flash`, `gemini-9.${n}-flash-lite`].join(',')
}
fresh(1)
behave = (m) => (isBestEffort(m) ? 'hang' : 'ok')
let r = await run(25_000)
check('Flash hanging: Flash-Lite answers after one shared 10s slice', r.out.endsWith('flash-lite') && r.ms < 11_000 && r.asked.length === 2, `${r.ms}ms, asked ${r.asked.length}`)
fresh(2)
r = await ask()
check('Ask AI, Flash hanging: same', r.out.endsWith('flash-lite') && r.ms < 11_000 && r.asked.length === 2, `${r.ms}ms, asked ${r.asked.length}`)
fresh(3)
behave = (m) => (isBestEffort(m) ? 'daily' : 'ok')
r = await ask()
check('Ask AI, Flash capped: Flash-Lite answers at once', r.out.endsWith('flash-lite') && r.ms < 1_000 && r.asked.length === 4, `${r.ms}ms`)
r = await ask()
check('Ask AI, next question skips them', r.asked.length === 1, `asked ${r.asked.length}`)
fresh(4)
behave = () => 'hang'
const t = Date.now()
const err = await run(6_000).then(() => null, (e) => e)
check('everything hanging still ends at the deadline', err instanceof ModelTimeoutError && Date.now() - t < 6_500, `${Date.now() - t}ms`)

console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
