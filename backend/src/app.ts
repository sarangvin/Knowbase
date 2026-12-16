import express from 'express'
import cors from 'cors'
import cookieParser from 'cookie-parser'
import { attachUser } from './auth/session.js'
import { asyncHandler } from './middleware/asyncHandler.js'
import { authRouter } from './routes/auth.js'
import { vaultsRouter } from './routes/vaults.js'
import { llmRouter } from './routes/llm.js'
import { billingRouter, billingWebhookHandler } from './routes/billing.js'
import { adminRouter } from './routes/admin.js'
import { draftNotesRouter } from './routes/draftNotes.js'
import { onboardingRouter } from './routes/onboarding.js'
import { quizRouter } from './routes/quiz.js'
import { flashcardsRouter } from './routes/flashcards.js'
import { notesRouter } from './routes/notes.js'
import { linksRouter, redirectShortLink } from './routes/links.js'
import { cronRouter } from './routes/cron.js'
import { demoRouter } from './routes/demo.js'
import { pixelRouter } from './routes/pixel.js'
import { emailRouter } from './routes/email.js'
import { accountRouter } from './routes/account.js'
import { notificationsRouter } from './routes/notifications.js'
import { bootstrapRouter } from './routes/bootstrap.js'
import { tryRouter } from './routes/try.js'
import { voiceRouter } from './routes/voice.js'
import { ModelTimeoutError } from './llm/meter.js'
import { NewAccountBudgetError } from './usage/allowance.js'
import { trackInstance } from './usage/instances.js'
import { markInternal } from './usage/internal.js'

const allowedOrigins = (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)

export function createApp() {
  const app = express()

  // First, so the boot CPU it records is measured before any request work.
  app.use(trackInstance)

  // A missing Origin header does NOT mean same-origin — that was the original
  // assumption here and it was wrong in the one case that matters. Browsers
  // omit Origin on same-origin GETs but DO send it on same-origin POSTs, so
  // with CORS_ORIGINS empty (correct for this single-origin deployment) every
  // POST from our own frontend was rejected. Reads worked, writes and LLM
  // calls 500'd with "Internal server error" and no mention of CORS.
  //
  // Same-origin is decided by comparing the Origin's host to the request's
  // own Host, which needs the request — hence the delegate form.
  app.use(
    cors((req: express.Request, callback: (err: Error | null, options?: cors.CorsOptions) => void) => {
      const origin = req.headers.origin
      if (!origin) return callback(null, { origin: true, credentials: true })

      let sameOrigin = false
      try {
        sameOrigin = new URL(origin).host === req.headers.host
      } catch {
        sameOrigin = false // unparseable Origin — treat as untrusted
      }

      if (sameOrigin || allowedOrigins.includes(origin)) {
        return callback(null, { origin: true, credentials: true })
      }
      // Reply without CORS headers rather than throwing. Throwing surfaced as
      // a 500 "Internal server error", which says nothing about the actual
      // cause; withholding the headers is what the browser expects and lets
      // it report a real CORS failure in the console. Cross-site requests
      // can't carry the session cookie anyway — it's SameSite=Lax.
      callback(null, { origin: false })
    }),
  )
  app.use(cookieParser())

  // Mounted BEFORE express.json(): signature verification needs the exact
  // raw bytes Razorpay signed, not a re-serialized parsed body.
  app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), (req, res) => {
    billingWebhookHandler(req, res).catch((err) => {
      console.error('Billing webhook failed', err)
      res.status(500).send('error')
    })
  })

  app.use(express.json({ limit: '2mb' })) // notes are small markdown files; 2mb is generous headroom
  app.use(asyncHandler(attachUser))
  app.use(markInternal)

  app.get('/health', (_req, res) => res.json({ ok: true }))
  // Short links (routes/links.ts): the redirect, and creating one.
  app.get('/r/:code', redirectShortLink)
  app.use('/api/links', linksRouter)
  app.use('/auth', authRouter)
  app.use('/api/vaults', vaultsRouter)
  app.use('/api/llm', llmRouter)
  app.use('/api/billing', billingRouter)
  app.use('/api/account', accountRouter)
  app.use('/api/notifications', notificationsRouter)
  // Partly unauthenticated by design — see routes/bootstrap.ts.
  app.use('/api/bootstrap', bootstrapRouter)
  app.use('/api/admin', adminRouter)
  // Unauthenticated by design — see routes/demo.ts.
  app.use('/api/demo', demoRouter)
  app.use('/api/pixel', pixelRouter)
  app.use('/api/email', emailRouter)
  app.use('/api/draft-notes', draftNotesRouter)
  app.use('/api/try', tryRouter)
  app.use('/api/onboarding', onboardingRouter)
  app.use('/api/quiz', quizRouter)
  app.use('/api/flashcards', flashcardsRouter)
  app.use('/api/notes', notesRouter)
  // Visitors can listen too, see routes/voice.ts.
  app.use('/api/voice', voiceRouter)
  // Unauthenticated by design — guarded by CRON_SECRET, see routes/cron.ts.
  app.use('/api/cron', cronRouter)

  // Last: catches anything asyncHandler forwarded (or any sync throw) so a
  // bug in one request returns a clean 500 instead of taking the process down.
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err)
      return
    }
    // Two failures a reader can do something about, said as such. Both used
    // to fall through to the generic 500 below, which told them nothing —
    // a deck that could not be built because the model was slow read as the
    // app being broken.
    if (err instanceof ModelTimeoutError) {
      console.warn('Model timeout', err.message)
      res.status(503).json({ error: 'The model is slow right now, so this could not be built in time. Try again in a minute.' })
      return
    }
    if (err instanceof NewAccountBudgetError) {
      res.status(429).json({ error: err.message })
      return
    }
    console.error('Unhandled request error', err)
    res.status(500).json({ error: 'Internal server error' })
  })

  return app
}
