// M1 schema: auth + personal cloud vaults. M3 adds api_keys. M4 adds
// subscriptions. M5 adds usage_events.
import { sql } from 'drizzle-orm'
import { pgTable, uuid, text, boolean, timestamp, integer, bigserial, jsonb, uniqueIndex, index } from 'drizzle-orm/pg-core'

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  googleSub: text('google_sub').notNull().unique(),
  email: text('email').notNull().unique(),
  // Nullable on purpose: null means "we have never observed a verification
  // claim for this account" (rows created before this column existed), which
  // is a different fact from Google telling us false. Backfilling true would
  // assert something we never actually checked. Rows self-correct on next
  // sign-in, since the OAuth callback writes this on every login.
  emailVerified: boolean('email_verified'),
  // Owner approval — deliberately NOT the same fact as emailVerified above.
  // emailVerified is Google's claim about the address; accessApproved is the
  // owner letting a person in. Defaults false: access is granted, never
  // assumed. Owners bypass it entirely (see requireApproved).
  accessApproved: boolean('access_approved').notNull().default(false),
  accessApprovedAt: timestamp('access_approved_at', { withTimezone: true }),
  // Who let them in: 'owner' from the admin panel, or 'streak' when a new
  // account graduated itself by keeping a three-day streak (usage/streak.ts).
  // Null on rows approved before this was recorded.
  accessApprovedBy: text('access_approved_by'),
  // Set when the owner revokes access, cleared when they grant it again. A
  // revoked account never graduates itself back by streak — revoking means
  // the owner decided, and a habit is not an appeal.
  accessRevokedAt: timestamp('access_revoked_at', { withTimezone: true }),
  // Set when the user asks for access from the landing screen. Kept separate
  // from approval so the admin list can distinguish "waiting on you" from
  // "signed in once and never asked".
  accessRequestedAt: timestamp('access_requested_at', { withTimezone: true }),
  // What they said they wanted to learn, captured on the landing screen
  // before they could possibly know they were not approved yet. Kept so
  // approving someone can start building the thing they asked for, rather
  // than dropping them back on an empty box to type it a third time.
  requestedTopic: text('requested_topic'),
  displayName: text('display_name'),
  avatarUrl: text('avatar_url'),
  role: text('role').notNull().default('user'), // 'user' | 'owner'
  planTier: text('plan_tier').notNull().default('free'), // 'free' | 'pro' | 'max'; synced from subscriptions, or granted in admin
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  // Regular freezes held when the streak replay starts (usage/streak.ts).
  // New accounts start with none and earn them by keeping days; accounts
  // that existed before this rule kept the two they already had.
  startingFreezes: integer('starting_freezes').notNull().default(0),
  // Freezes granted on top of the regular allowance: one for finishing a
  // first lesson, and the migration that added this gave every existing
  // account one too. They are spent only on misses from `bonusFreezesFrom`
  // on, so a grant cannot reach back and revive a streak that had already
  // ended, and they are never earned back.
  bonusFreezes: integer('bonus_freezes').notNull().default(0),
  bonusFreezesFrom: text('bonus_freezes_from').notNull().default(sql`to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')`),
  // Daily reminders (notifications/). Off until the person turns them on in
  // Settings — nothing is ever sent to an account that did not opt in.
  notificationsEnabled: boolean('notifications_enabled').notNull().default(false),
  notificationsEnabledAt: timestamp('notifications_enabled_at', { withTimezone: true }),
  /** IANA zone from the device that opted in, so "a missed day" and "one a
   *  day" mean the reader's calendar, as the streak does. */
  notifyTimezone: text('notify_timezone'),
  notifyLastSentAt: timestamp('notify_last_sent_at', { withTimezone: true }),
  /** Position in the rotation of reminder messages. */
  notifyCursor: integer('notify_cursor').notNull().default(0),
  /** The last frozen day we told them about, so each freeze is announced once. */
  notifyFreezeDay: text('notify_freeze_day'),
  /** When the first-lesson bonus freeze was given. Set for accounts that
   *  predate it, so they are not given a second. */
  firstLessonBonusAt: timestamp('first_lesson_bonus_at', { withTimezone: true }),
  /** Last time the app was opened or brought to the front. Reminders stop
   *  after a week without it (notifications/run.ts). */
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  /** When the app asked, once, whether they want reminders. Set whatever
   *  they answered, so the question is never asked again on any device. */
  notifyPromptedAt: timestamp('notify_prompted_at', { withTimezone: true }),
  /** Where the account came from: the `?ref=` on the link they landed on
   *  (yt, ig, …), carried through Google sign-in. Null = no tag. */
  signupRef: text('signup_ref'),
  /** Set by the unsubscribe link in any email. Nothing is emailed after it. */
  emailOptedOutAt: timestamp('email_opted_out_at', { withTimezone: true }),
  /** The two onboarding emails (email/run.ts). Each is sent at most once. */
  emailReadySentAt: timestamp('email_ready_sent_at', { withTimezone: true }),
  emailNextSentAt: timestamp('email_next_sent_at', { withTimezone: true }),
})

/** A browser's Web Push subscription. One account can have several devices;
 *  each opted-in device gets the day's one notification. */
export const pushSubscriptions = pgTable('push_subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const vaults = pgTable(
  'vaults',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'cascade' }), // null for the global vault (added in M2)
    kind: text('kind').notNull(), // 'personal' | 'global'
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One personal vault per user (v1). The "exactly one global vault" constraint
    // is added in the M2 migration once that row type is actually created.
    uniqueIndex('vaults_owner_personal_unique')
      .on(t.ownerUserId)
      .where(sql`${t.kind} = 'personal'`),
  ],
)

export const notes = pgTable(
  'notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vaultId: uuid('vault_id').notNull().references(() => vaults.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    content: text('content').notNull(),
    mtime: timestamp('mtime', { withTimezone: true }).notNull().defaultNow(),
    sizeBytes: integer('size_bytes').notNull(),
  },
  (t) => [uniqueIndex('notes_vault_path_unique').on(t.vaultId, t.path), index('notes_vault_idx').on(t.vaultId)],
)

// BYO LLM keys. ciphertext/nonce are AES-256-GCM output, base64-encoded (no
// raw bytea column helper in this drizzle-orm version — base64 text is an
// equally safe, simpler fit for values this small). Never selected into any
// API response; only backend/src/llm/* reads ciphertext, to decrypt in memory
// for the duration of a single proxied call.
export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(), // 'anthropic' | ...
    ciphertext: text('ciphertext').notNull(),
    nonce: text('nonce').notNull(),
    keyVersion: integer('key_version').notNull().default(1),
    lastFour: text('last_four').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('api_keys_user_provider_unique').on(t.userId, t.provider)],
)

// Billing. One row per Razorpay subscription, written only from what Razorpay
// reports (billing/subscriptions.ts). users.planTier is the answer worked out
// from these rows, kept in step in the same transaction.
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** Null until Razorpay has one, which is after the first payment. */
    razorpayCustomerId: text('razorpay_customer_id'),
    razorpaySubscriptionId: text('razorpay_subscription_id'),
    status: text('status').notNull().default('created'), // Razorpay's: created|authenticated|active|pending|halted|cancelled|completed|expired
    planTier: text('plan_tier').notNull().default('free'), // what was bought, 'pro' | 'max', whatever the status
    interval: text('interval').notNull().default('monthly'), // 'monthly' | 'yearly'
    currency: text('currency').notNull().default('INR'), // 'INR' | 'USD' | 'EUR'
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    /** It stops at currentPeriodEnd: they cancelled, or it has run its full length. */
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('subscriptions_razorpay_unique').on(t.razorpaySubscriptionId),
    index('subscriptions_user_idx').on(t.userId),
  ],
)

// Append-only usage log — every login, vault sync, note write, and LLM call
// across every tier writes one row here, feeding the admin view. bigserial
// (not uuid) since this is the highest-volume table and never referenced by
// other rows via FK.
export const usageEvents = pgTable(
  'usage_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    // 'login' | 'vault_sync' | 'note_write' | 'note_review' | 'llm_call'
    eventType: text('event_type').notNull(),
    provider: text('provider'), // 'anthropic' | 'groq' | 'ollama', nullable for non-llm events
    model: text('model'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    latencyMs: integer('latency_ms'),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('usage_events_user_created_idx').on(t.userId, t.createdAt), index('usage_events_type_created_idx').on(t.eventType, t.createdAt)],
)

// Asset *metadata* only for M1 — binary storage backend (S3-compatible bucket,
// keyed by storageKey) is wired up when the app first needs image/PDF upload;
// until then this table exists so the schema/API shape doesn't change later.
export const assets = pgTable(
  'assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vaultId: uuid('vault_id').notNull().references(() => vaults.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    storageKey: text('storage_key').notNull(),
  },
  (t) => [uniqueIndex('assets_vault_path_unique').on(t.vaultId, t.path)],
)

// M6: one row per user tracking their first-run space generation.
//
// Onboarding used to be synchronous in the browser — the user watched a
// spinner while the plan and the first note were generated. Now the server
// does the whole thing and the user browses the demo space meanwhile, so the
// progress has to live somewhere they can be told about it from: this table
// is what the "your space is ready" notification reads.
//
// Unique on userId rather than append-only: this tracks the one first-run job,
// and a re-run (retry after a failure, or a second topic) replaces it. Keeping
// a history here would mean deciding which row the notification means.
export const onboardingJobs = pgTable(
  'onboarding_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    topic: text('topic').notNull(),
    // 'running' → 'ready' | 'failed'. 'ready' means the notes exist and are
    // navigable, NOT that every draft has landed — notesDrafted/notesTotal
    // carry that, so the user is let in as soon as there is something to see.
    status: text('status').notNull(),
    space: text('space'),
    openPath: text('open_path'),
    /** User-facing message when status is 'failed'. Safe to display verbatim
     *  — and *only* ever prose written here, never a model or transport
     *  error passed through. "The model did not answer within 20s
     *  (onboarding-plan)" was shown to three people; it names an internal
     *  deadline, blames a component they have never heard of, and tells them
     *  nothing they can act on. The real error goes to the log. */
    error: text('error'),
    /** How many times generation has been tried for this job.
     *
     *  A transient failure — a slow model, a 429 — leaves the row 'running'
     *  and bumps this, so the reader is never told their collection failed
     *  over something a retry fixes. The count is what keeps "retry until it
     *  works" from meaning "retry a genuinely impossible topic forever". */
    attempts: integer('attempts').notNull().default(0),
    notesTotal: integer('notes_total').notNull().default(0),
    notesDrafted: integer('notes_drafted').notNull().default(0),
    /** Set once the user has actually been taken to the new space, so the
     *  notification fires once rather than on every load forever. */
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // One row per user *per topic*, not per user.
  //
  // It was per user, and that silently swallowed a second request: somebody
  // asked for two collections in one sitting and got one, because /start
  // saw a job already running and handed back the running one instead of
  // starting theirs. Nothing failed and nothing said so.
  //
  // Keyed on the topic rather than the space because the space name is not
  // known until the plan comes back, and the row has to exist before that.
  (t) => [uniqueIndex('onboarding_jobs_user_topic_unique').on(t.userId, t.topic)],
)

/** The global queue of notes still to be written.
 *
 *  Drafting used to happen inline inside the request that asked for it. That
 *  works right up until it doesn't: a run that exceeds the function's time
 *  limit, or an invocation that gets killed, leaves the note as a one-line
 *  placeholder with nothing anywhere that knows to try again. Three notes in
 *  production sat like that indefinitely before this table existed.
 *
 *  So the work is recorded before it is attempted, and any invocation can
 *  pick up what an earlier one dropped.
 */
export const draftQueue = pgTable(
  'draft_queue',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    vaultId: uuid('vault_id').notNull().references(() => vaults.id, { onDelete: 'cascade' }),
    /** The note this job fills in. Unique per vault: one job per note. */
    path: text('path').notNull(),
    space: text('space').notNull(),
    title: text('title').notNull(),
    /** The one-line summary from the plan, which is also what the placeholder
     *  body shows until the draft lands. */
    summary: text('summary').notNull().default(''),
    /** Sibling topic titles, for the prompt's sense of where this note sits. */
    siblings: jsonb('siblings').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** 'grow' | 'onboarding' | 'highlight' | 'reconcile' |
     *  'reconcile-onboarding' — which path created the job. The reconcile
     *  ones never reach the library (onboarding/queue.ts). */
    source: text('source').notNull().default('grow'),
    /** 'pending' → 'running' → 'done' | 'failed'. A 'running' row older than
     *  the stale timeout is reclaimed: that is the killed-invocation case. */
    status: text('status').notNull().default('pending'),
    /** Attempts charged against MAX_ATTEMPTS — the retry *budget*, not the
     *  history. It goes down as well as up: a job refused for rate limiting
     *  is put back without being charged, and the admin Retry button resets
     *  it to zero. */
    attempts: integer('attempts').notNull().default(0),
    /** Every time this job has actually been picked up, ever.
     *
     *  Only ever increments. The two are different questions and the
     *  dashboard was answering the wrong one: a note retried nine times
     *  could read "1 attempt" because eight were refunded or reset, which
     *  hides exactly the job worth looking at. */
    totalAttempts: integer('total_attempts').notNull().default(0),
    lastError: text('last_error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('draft_queue_vault_path_unique').on(t.vaultId, t.path),
    // The claim query's access path: pending work, oldest first.
    index('draft_queue_status_created_idx').on(t.status, t.createdAt),
  ],
)

/** One quiz per user per day.
 *
 *  The row is the whole quiz: the questions as asked, the options as shown,
 *  which one is right, and what the user picked. Storing the generated
 *  options rather than regenerating them means reopening the tab resumes the
 *  same quiz instead of quietly producing a different one, and the daily cap
 *  is a unique index rather than something the client is trusted to enforce.
 */
export const quizzes = pgTable(
  'quizzes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** Local YYYY-MM-DD, supplied by the client — the same day the review
     *  cap uses, so "one a day" means one calendar day where the user is,
     *  not where the database is. */
    day: text('day').notNull(),
    /** [{ notePath, noteTitle, question, options[4], answer, chosen }] */
    questions: jsonb('questions').$type<QuizQuestionRow[]>().notNull(),
    score: integer('score').notNull().default(0),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('quizzes_user_day_unique').on(t.userId, t.day)],
)

export interface QuizQuestionRow {
  notePath: string
  noteTitle: string
  question: string
  options: string[]
  /** Index into options. Never sent to the client before they answer. */
  answer: number
  /** Index into options, or null while unanswered. */
  chosen: number | null
}

/** One deck of flashcards per user per day.
 *
 *  Same shape and same reasoning as `quizzes`: the row is the whole deck, so
 *  reopening the tab shows the cards you were given rather than quietly
 *  dealing a new hand, and the daily limit is a unique index rather than
 *  something the client is trusted to honour. Which side each card opens on
 *  is stored too — a card that flips to a different face on reload is a
 *  different card.
 */
export const flashcardDecks = pgTable(
  'flashcard_decks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** Local YYYY-MM-DD from the client, like the quiz and the review cap. */
    day: text('day').notNull(),
    /** [{ notePath, noteTitle, term, definition, front }] */
    cards: jsonb('cards').$type<FlashcardRow[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('flashcard_decks_user_day_unique').on(t.userId, t.day)],
)

export interface FlashcardRow {
  notePath: string
  noteTitle: string
  term: string
  definition: string
  /** Which face is shown before the first tap. Decided when the deck is
   *  dealt, not at render time, so it survives a reload. */
  front: 'term' | 'definition'
  /** When it was first turned over, or null. Once set it never changes:
   *  turning a card back is looking at it again, not un-seeing it. */
  turnedAt: string | null
}

/** What the scheduler remembers about one card, across decks.
 *
 *  Keyed by note and term rather than by a card id, because the cards are
 *  extracted afresh each day — there is no stable row to point at. The key
 *  is normalised (see `termKey`) so "Chemoautotrophs" today and
 *  "chemoautotroph" tomorrow are the same card rather than a way to be
 *  asked the same thing twice.
 */
export const flashcardReviews = pgTable(
  'flashcard_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    notePath: text('note_path').notNull(),
    /** Normalised. The term as shown lives on the deck row. */
    termKey: text('term_key').notNull(),
    /** How many times it has been turned over, one per day at most. */
    reps: integer('reps').notNull().default(0),
    /** The gap that produced `dueOn`, in days. Stored rather than derived
     *  from reps so the curve can change without rewriting history. */
    intervalDays: integer('interval_days').notNull().default(0),
    /** Local YYYY-MM-DD, like `day` everywhere else. Text, so the
     *  comparison is the same string comparison the rest of the app makes
     *  and no timezone gets a vote. */
    dueOn: text('due_on').notNull(),
    /** "Show me this one again sooner." Pulls `dueOn` to tomorrow and gives
     *  the card first claim on that deck. Consumed by the next turn rather
     *  than persisting — a standing bookmark would quietly become a card
     *  that never leaves the rotation. */
    bookmarked: boolean('bookmarked').notNull().default(false),
    lastSeenOn: text('last_seen_on').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('flashcard_reviews_card_unique').on(t.userId, t.notePath, t.termKey)],
)

/** One row per custom question a user has asked of a note.
 *
 *  This is the rate-limit ledger, not the content: the question and its
 *  answer live in the note itself, like every other question. Rows are kept
 *  when the user deletes the question from the note — otherwise the daily
 *  limit is "ask, delete, ask again", which is not a limit.
 */
export const customQuestions = pgTable(
  'custom_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** The collection the note belongs to. The limit is per collection, so
     *  this is the thing being counted against, not the note. */
    space: text('space').notNull(),
    /** Local YYYY-MM-DD from the client, like the quiz and the review cap. */
    day: text('day').notNull(),
    notePath: text('note_path').notNull(),
    question: text('question').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('custom_questions_user_space_day_idx').on(t.userId, t.space, t.day)],
)

/** Words a reader turned into a note (notes/highlight.ts): one row per reader
 *  per phrase per note. Read only as counts across everyone, for the heatmap
 *  on the base note. */
export const highlights = pgTable(
  'highlights',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    notePath: text('note_path').notNull(),
    /** As written in the note, lower case, emphasis markers dropped. */
    phrase: text('phrase').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('highlights_path_phrase_user_unique').on(t.notePath, t.phrase, t.userId)],
)

/** One row per collection a user starts.
 *
 *  The rate-limit ledger for "how many new collections today". Kept even
 *  after the collection is deleted or archived, for the same reason the
 *  custom-question ledger is: a daily limit you can reset by deleting what
 *  you made is not a limit. The *active* cap is counted from the vault
 *  itself, not from here — that one is about what you have, and deleting
 *  really should free it.
 */
/** Streak freezes bought with coins (usage/streak.ts, usage/coins.ts). One
 *  row per freeze. `seq` numbers a user's purchases 1, 2, 3…, and being
 *  unique per user is what stops a double tap buying twice: two requests
 *  racing both read the same count and only one insert can claim the next
 *  number. */
export const freezePurchases = pgTable(
  'freeze_purchases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    /** Local YYYY-MM-DD from the client: the day the freeze is held from. */
    day: text('day').notNull(),
    coins: integer('coins').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('freeze_purchases_user_seq_unique').on(t.userId, t.seq)],
)

export const collectionStarts = pgTable(
  'collection_starts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** The topic as typed. The space name is only decided later, by the
     *  planner, and this row is written before that happens. */
    topic: text('topic').notNull(),
    /** Local YYYY-MM-DD from the client, like every other limit here. */
    day: text('day').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('collection_starts_user_day_idx').on(t.userId, t.day)],
)

/** One row per server instance of the API function — a cold start each.
 *  Written by usage/instances.ts, read by the admin Cold starts tab, and
 *  pruned to 30 days by the writer. */
export const functionInstances = pgTable(
  'function_instances',
  {
    id: uuid('id').primaryKey(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    /** CPU used before the first request: Node startup plus loading the app. */
    bootCpuMs: integer('boot_cpu_ms').notNull(),
    bootWallMs: integer('boot_wall_ms').notNull(),
    /** Path (no query string) of the request that woke it. */
    firstPath: text('first_path'),
    region: text('region'),
    deploymentId: text('deployment_id'),
    requests: integer('requests').notNull().default(1),
    /** Whole-process CPU so far, boot included; refreshed at most every 30s. */
    cpuMs: integer('cpu_ms').notNull(),
    lastRequestAt: timestamp('last_request_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('function_instances_started_idx').on(t.startedAt)],
)

/**
 * Anonymous funnel counters: one row per checkpoint per hour, holding only a
 * count. Deliberately no user id, IP or anything else about who — the point
 * is to see where people drop off (above all, either side of Google sign-in,
 * where half the funnel has no account to attach a row to) without keeping a
 * per-person trail. See usage/pixel.ts.
 */
export const pixels = pgTable(
  'pixels',
  {
    /** Start of the hour, UTC. */
    hour: timestamp('hour', { withTimezone: true }).notNull(),
    name: text('name').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [uniqueIndex('pixels_hour_name_unique').on(t.hour, t.name)],
)

/** A collection's logo on the home screen, by normalised collection name, so
 *  every reader's copy of a library collection shares one (vault/topicIcons.ts). */
export const collectionIcons = pgTable('collection_icons', {
  key: text('key').primaryKey(),
  icon: text('icon').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * Short links: `/r/<code>` redirects to `/?read=<space>&ref=<ref>` (or the
 * front page). The code is derived from the space and ref, so asking for the
 * same link twice gives the same code and the table holds at most one row per
 * collection and channel. See routes/links.ts.
 */
export const shortLinks = pgTable('short_links', {
  code: text('code').primaryKey(),
  /** A library collection's name, or null for the front page. */
  space: text('space'),
  ref: text('ref'),
  clicks: integer('clicks').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastClickAt: timestamp('last_click_at', { withTimezone: true }),
})

/**
 * Topics typed by somebody who has not signed in (routes/try.ts). Each row is
 * one collection written for a visitor: it is what the per-visitor and shared
 * limits count, and it remembers the plan so a collection whose later notes
 * are still being written can show its whole path. No user, no IP: `visitor`
 * is a keyed hash of the address, only ever compared with itself.
 */
export const anonTries = pgTable(
  'anon_tries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    visitor: text('visitor').notNull(),
    /** normalizeTopic() of what was typed, so a repeat finds this row. */
    topicKey: text('topic_key').notNull(),
    topic: text('topic').notNull(),
    /** The library collection it was written into, once planned. */
    space: text('space'),
    /** 'running' until the first note is in the library, then 'readable';
     *  'done' when every note has been tried; 'failed'. */
    status: text('status').notNull().default('running'),
    /** The plan's topic titles, in plan order. */
    titles: jsonb('titles').$type<string[]>(),
    modelCalls: integer('model_calls').notNull().default(0),
    /** When the first note reached the library: how long the visitor waited. */
    readyAt: timestamp('ready_at', { withTimezone: true }),
    /** Why it stopped, when it did. For the admin Visitors tab. */
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('anon_tries_created_idx').on(t.createdAt), index('anon_tries_visitor_idx').on(t.visitor, t.createdAt), index('anon_tries_topic_idx').on(t.topicKey)],
)

/**
 * One row per picture search (notes/picture.ts), for the limits only: the
 * picture itself is stored in the note. Exactly one of `userId` and `visitor`
 * is set; `visitor` is the same keyed hash as in anonTries.
 */
export const imageSearches = pgTable(
  'image_searches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    visitor: text('visitor'),
    path: text('path').notNull(),
    /** Counts against FREE_IMAGES_PER_DAY. */
    free: boolean('free').notNull(),
    /** 'running', 'found', why there is none, or 'failed'. */
    outcome: text('outcome').notNull().default('running'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('image_searches_user_idx').on(t.userId, t.createdAt),
    index('image_searches_visitor_idx').on(t.visitor, t.createdAt),
    index('image_searches_created_idx').on(t.createdAt),
  ],
)

/**
 * One row per library note somebody asked to hear (voice/voiceovers.ts): the
 * queue the recorders work through (voice/work.ts), and where each finished
 * recording is. The audio itself is in Vercel Blob.
 */
export const voiceovers = pgTable(
  'voiceovers',
  {
    /** The library note's path. */
    path: text('path').primaryKey(),
    /** What is read out, as it was when asked for. */
    script: text('script').notNull(),
    /** 'queued', 'rendering', 'ready' or 'failed'. */
    status: text('status').notNull().default('queued'),
    /** Somebody pressed play on this one. False: only lined up as the next
     *  note after one that was asked for, so it waits behind those. */
    asked: boolean('asked').notNull(),
    /** Who queued it, for the limits: a user id, or a visitor hash. */
    asker: text('asker').notNull(),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    url: text('url'),
    /** Which model made the recording at `url`: 'fast', to be replaced, or
     *  'good'. */
    take: text('take'),
    /** The recording `url` replaced, deleted a day later. */
    oldUrl: text('old_url'),
    seconds: integer('seconds'),
    bytes: integer('bytes'),
    /** The recorder working on it, 'mac' or 'hp', and until when it may. A
     *  'ready' note is also claimed, while its better version is made. */
    claim: uuid('claim'),
    worker: text('worker'),
    claimedUntil: timestamp('claimed_until', { withTimezone: true }),
    queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    readyAt: timestamp('ready_at', { withTimezone: true }),
  },
  (t) => [index('voiceovers_status_idx').on(t.status, t.queuedAt), index('voiceovers_asker_idx').on(t.asker, t.queuedAt)],
)

/** One row per play of a recording, and per press on a note that had none
 *  (voice/log.ts). Exactly one of `userId` and `visitor` is set; `visitor` is
 *  the same keyed hash as in anonTries. Deleted after 90 days. */
export const voiceLog = pgTable(
  'voice_log',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    visitor: text('visitor'),
    path: text('path').notNull(),
    /** 'play' or 'request'. */
    action: text('action').notNull(),
    /** How far into the recording they got. */
    seconds: integer('seconds').notNull().default(0),
    /** Our own listening (usage/internal.ts): shown, but not counted. */
    internal: boolean('internal').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('voice_log_created_idx').on(t.createdAt)],
)
