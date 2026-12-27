import { Router, type Request, type Response } from 'express'
import { requireAuth } from '../auth/session.js'
import { requirePlan } from '../middleware/requirePlan.js'
import { limitsFor, tierOf } from '../plans.js'
import { newAccountBudgetSpent, reserveAskAi, settleAskAi, NEW_ACCOUNT_BUDGET_MESSAGE } from '../usage/allowance.js'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { streamAnthropicChat, type Usage } from '../llm/providers/anthropic.js'
import { streamGeminiWithFallback } from '../llm/meter.js'
import { primaryModel } from '../llm/models.js'
import { pipeTextStream } from '../llm/proxy.js'

export const llmRouter = Router()
llmRouter.use(requireAuth)
// Every tier here spends the owner's own API key. It used to be closed to
// unapproved accounts outright; it is now open to every signed-in account and
// bounded instead — per account by askAiPerDay, and for new accounts as a
// group by the shared allowance in plans.ts.

/** Well above what the app sends: a short fixed system prompt, and up to
 *  12,000 characters of the note with the question. */
const MAX_SYSTEM_CHARS = 4_000
const MAX_USER_CHARS = 20_000

/** Checks the message and takes one from the reader's allowance. Null when it
 *  has answered the request itself. */
async function admit(req: Request, res: Response): Promise<{ system: string; user: string; usageId: number } | null> {
  const parsed = parseChatBody(req)
  if ('error' in parsed) {
    res.status(400).json(parsed)
    return null
  }
  if (parsed.system.length > MAX_SYSTEM_CHARS || parsed.user.length > MAX_USER_CHARS) {
    res.status(413).json({ error: 'That question is too long. Try a shorter one.' })
    return null
  }
  const tier = tierOf(req.user!)
  // This route streams straight from the provider rather than through the
  // meter, so the shared new-account allowance is checked here instead.
  if (tier === 'new' && (await newAccountBudgetSpent())) {
    res.status(429).json({ error: NEW_ACCOUNT_BUDGET_MESSAGE })
    return null
  }
  const limit = limitsFor(tier).askAiPerDay
  const usageId = await reserveAskAi(req.user!.id, limit)
  if (usageId == null) {
    res.status(429).json({
      error: `That's ${limit} Ask AI messages in the last day, the most ${tier === 'new' ? 'for new accounts' : tier === 'pro' ? 'on Pro' : tier === 'max' ? 'on Max' : 'on the free plan'}. Try again tomorrow.`,
    })
    return null
  }
  return { ...parsed, usageId }
}

function parseChatBody(req: Request): { system: string; user: string } | { error: string } {
  const { system, user } = req.body ?? {}
  if (typeof system !== 'string' || typeof user !== 'string') return { error: 'system and user (strings) required' }
  return { system, user }
}

llmRouter.post('/free/chat', asyncHandler(async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    res.status(500).json({ error: 'Free tier is not configured on this server (missing GEMINI_API_KEY)' })
    return
  }
  const ask = await admit(req, res)
  if (!ask) return
  const start = Date.now()
  let usage: Usage = {}
  let model = primaryModel()
  let fellBackFrom: string[] = []
  let dailyCapped: string[] = []
  await pipeTextStream(
    res,
    streamGeminiWithFallback(apiKey, ask.system, ask.user, (u) => { usage = u }, (m, skipped, capped) => {
      model = m
      fellBackFrom = skipped
      dailyCapped = capped
    }),
  )
  await settleAskAi(
    ask.usageId,
    { provider: 'gemini', model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, latencyMs: Date.now() - start },
    {
      ...(fellBackFrom.length ? { fellBackFrom } : {}),
      // Read back by models.ts, so other instances skip these until the reset.
      ...(dailyCapped.length ? { dailyCapped } : {}),
    },
  )
}))

// Pro tier — the owner's own ANTHROPIC_API_KEY, a better model than the free
// tier, gated on users.plan_tier (kept in sync by the billing webhook).
llmRouter.post('/pro/chat', requirePlan('pro'), asyncHandler(async (req, res) => {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    res.status(500).json({ error: 'Pro tier is not configured on this server (missing ANTHROPIC_API_KEY)' })
    return
  }
  const ask = await admit(req, res)
  if (!ask) return
  const model = 'claude-opus-4-8'
  const start = Date.now()
  let usage: Usage = {}
  await pipeTextStream(res, streamAnthropicChat(apiKey, ask.system, ask.user, model, (u) => { usage = u }))
  await settleAskAi(ask.usageId, {
    provider: 'anthropic-pro', model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, latencyMs: Date.now() - start,
  })
}))
