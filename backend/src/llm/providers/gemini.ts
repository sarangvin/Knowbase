// Free tier: always called with the owner's own GEMINI_API_KEY env var, never
// a user-supplied key. Uses Google's Generative Language API directly (not
// Groq — Groq dropped every Gemma model from their catalog; verified live
// against their /v1/models endpoint, not just docs). This API serves actual
// Gemma models, matching the product requirement, via the same key you'd get
// from https://aistudio.google.com/apikey.
import { readSSE } from '../sse.js'
import { isBestEffort } from '../models.js'
import type { Usage } from './anthropic.js'

interface GeminiChunk {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[]
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }
}

// Configurable via GEMINI_MODEL env var (see routes/llm.ts) — hardcoding a
// specific hosted model name is exactly what just broke the Groq/Gemma setup
// when the provider deprecated it out from under us. Verified live against
// this API's /v1beta/models listing: Google now serves Gemma 4
// (gemma-4-31b-it, gemma-4-26b-a4b-it), not Gemma 3 — model generations
// change faster than this comment will, which is the whole point of keeping
// this overridable via env var instead of trusting any hardcoded name.
// Model history, because both previous choices failed in non-obvious ways:
//   gemma-4-31b-it    — still listed by the API, but every generateContent
//                       call returns 500 INTERNAL. Reproduced with plain curl.
//   gemma-4-26b-a4b-it — works, but it is a "thinking" variant: on the
//                       onboarding plan prompt it spends ~53s emitting ~8,000
//                       characters of reasoning traces that this code then
//                       discards, against a 60s Vercel function limit. Any
//                       variance tipped it over and the user watched a
//                       spinner until the request died.
// gemini-3.5-flash-lite answers the same prompt in ~1.7s with no thinking
// traces and identical schema-valid JSON — measured, not assumed.
//
// Which model a call uses is no longer decided here: llm/models.ts holds the
// ordered chain and what is currently failing, and callers ask it.

/** A non-2xx from the API. Typed, so a caller can tell "this model is out
 *  right now" (404, 429, 5xx — try another) from "this request is wrong"
 *  (400 — another model would refuse it too) without reading the message. */
export class GeminiHttpError extends Error {
  readonly status: number
  readonly body: string
  readonly model: string
  constructor(model: string, status: number, body: string) {
    super(`Gemini API error ${status} (${model}): ${body.slice(0, 300)}`)
    this.name = 'GeminiHttpError'
    this.status = status
    this.body = body
    this.model = model
  }
}

/** A 200 whose stream ended without a finishReason: Google closed the
 *  connection part-way through the answer.
 *
 *  Seen in bursts (alongside 503s from the same models) where most replies
 *  stopped mid-sentence at a few hundred characters. Nothing errored — the
 *  HTTP status was 200 and every frame parsed — so the truncated text was
 *  returned as a success, failed JSON.parse in the caller, and was retried
 *  on the very model that had just cut out. Typed, so meter.ts can treat it
 *  like a 503: bench the model and move to the next one. */
export class GeminiCutOffError extends Error {
  readonly model: string
  readonly chars: number
  constructor(model: string, chars: number) {
    super(`Gemini stream cut off (${model}) after ${chars} chars with no finishReason`)
    this.name = 'GeminiCutOffError'
    this.model = model
    this.chars = chars
  }
}

export async function* streamGeminiChat(
  apiKey: string,
  system: string,
  user: string,
  model: string,
  onUsage?: (usage: Usage) => void,
  /** Aborts the request *and the stream it is reading*. Passing it to fetch
   *  is what makes a timeout real: without it the socket stays open, the
   *  body keeps arriving, and a caller that "gave up" is still holding the
   *  invocation it was trying to release. */
  signal?: AbortSignal,
  /** Pictures sent after the text, in order. */
  images?: { mimeType: string; data: string }[],
): AsyncGenerator<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${apiKey}`
  const res = await fetch(url, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }, ...(images ?? []).map((inlineData) => ({ inlineData }))] }],
      // Gemma 4 thinks at length before answering unless told not to: a
      // study-material prompt took 75-115s with it on. "minimal" is the
      // lowest level these models accept (a thinking budget of 0 is
      // refused with a 400), and on a small prompt cut 12s to 4s. The Flash
      // models think too: at their default a plan took 18-21s, past the
      // slice a waiting reader's call allows them, and at "low" about 8s.
      // Flash-Lite is left at its default, which is already fast.
      ...(model.startsWith('gemma-')
        ? { generationConfig: { thinkingConfig: { thinkingLevel: 'minimal' } } }
        : isBestEffort(model)
          ? { generationConfig: { thinkingConfig: { thinkingLevel: 'low' } } }
          : {}),
    }),
  })
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '')
    throw new GeminiHttpError(model, res.status, text)
  }
  const usage: Usage = {}
  // Any finishReason at all means Google ended the answer on purpose — STOP,
  // or a SAFETY/MAX_TOKENS a different model would not fix. Only its absence
  // is the cut-off this checks for.
  let finished = false
  let chars = 0
  for await (const data of readSSE(res.body)) {
    let obj: GeminiChunk
    try {
      obj = JSON.parse(data)
    } catch {
      continue
    }
    if (obj.usageMetadata) {
      usage.inputTokens = obj.usageMetadata.promptTokenCount
      usage.outputTokens = obj.usageMetadata.candidatesTokenCount
    }
    // Gemma 4's "thinking" variants emit reasoning-trace parts marked
    // thought: true before the real answer (verified live — its content is
    // scratch reasoning like "* User input: ...", not meant to be shown as
    // the response) — only yield genuine answer parts.
    // Every part, not the first: a chunk can carry the end of the thinking
    // and the start of the answer together, and reading only parts[0] threw
    // the answer away — the reply came back empty and failed to parse.
    if (obj.candidates?.[0]?.finishReason) finished = true
    for (const part of obj.candidates?.[0]?.content?.parts ?? []) {
      if (part.text && !part.thought) {
        chars += part.text.length
        yield part.text
      }
    }
  }
  onUsage?.(usage)
  if (!finished) throw new GeminiCutOffError(model, chars)
}
