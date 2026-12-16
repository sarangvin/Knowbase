export interface AdminUserRow {
  id: string
  email: string
  display_name: string | null
  role: string
  plan_tier: string
  created_at: string
  last_login_at: string | null
  note_count: number
  /** Topic notes only — the denominator for `reviewed_count`. `note_count`
   *  includes dashboards and config, which nobody completes. */
  topic_count: number
  /** Topic notes with a real `last_reviewed` — the app's own "studied". */
  reviewed_count: number
  storage_bytes: number
  llm_calls_this_month: number
}

export interface AdminUsersResponse {
  users: AdminUserRow[]
  page: number
  pageSize: number
  total: number
}

export interface AdminSigninRow {
  id: string
  email: string
  /** Three-valued: Google said verified / said not verified / never observed. */
  email_verified: boolean | null
  display_name: string | null
  role: string
  /** Owner approval — distinct from email_verified above. */
  access_approved: boolean
  access_approved_at: string | null
  access_requested_at: string | null
  /** What they asked to learn on the landing screen. Approving them starts
   *  building it, so this is worth seeing before you decide. */
  requested_topic: string | null
  created_at: string
  last_login_at: string
  login_count: number
}

export interface AdminSigninsResponse {
  signins: AdminSigninRow[]
  page: number
  pageSize: number
  total: number
  verified: number
  unverified: number
  unknown: number
  approved: number
  pending: number
}

export interface AdminSpaceRow {
  user_id: string
  email: string
  role: string
  access_approved: boolean
  /** Exact: when their personal vault row was created. Null if they have none. */
  vault_created: string | null
  /** Null when the user has signed up but generated nothing. */
  space: string | null
  note_count: number
  /** Approximate — oldest surviving note mtime, since notes have no created_at. */
  first_seen: string | null
  last_updated: string | null
}

export interface AdminSpacesResponse {
  rows: AdminSpaceRow[]
  library: { spaces: number; notes: number }
  /** Traffic to the unauthenticated /demo page, which has no vault of its own. */
  demo: { visits: number; last_visit: string | null }
}

export interface ModelUsageRow {
  model: string
  /** Requests in the last rolling minute. */
  rpm: number
  /** Tokens (in + out) in the last rolling minute. */
  tpm: number
  /** Requests in the last rolling 24 hours. */
  rpd: number
  total: number
  last_call: string | null
  /** Null for a model we have no transcribed limits for. */
  limits: { rpm: number; tpm: number; rpd: number } | null
}

export interface ModelChainRow {
  model: string
  /** Set while the instance that answered has this model benched after a
   *  failure. Per instance: another instance may not have it benched. */
  benchedUntil: string | null
  limits: { rpm: number; tpm: number; rpd: number } | null
  /** Calls today that tried this model, were refused, and moved on. */
  skippedToday: number
}

export interface AdminUsageResponse {
  /** Seconds until Gemini's RPD quota resets (midnight Pacific). */
  quotaResetsInSeconds?: number
  models: ModelUsageRow[]
  bySource: { source: string; calls: number }[]
  activeModel: string
  /** The fallback chain in the order calls try it (backend/src/llm/models.ts). */
  modelChain?: ModelChainRow[]
  /** Outstanding note-drafting work (backend/src/onboarding/queue.ts). */
  queue?: { pending: number; running: number; failed: number }
}

export interface UsageEventRow {
  id: number
  event_type: string
  provider: string | null
  model: string | null
  input_tokens: number | null
  output_tokens: number | null
  latency_ms: number | null
  metadata: Record<string, unknown> | null
  created_at: string
}

/** One draft_queue row (backend/src/onboarding/queue.ts). */
export interface AdminQueueRow {
  id: string
  status: 'pending' | 'running' | 'done' | 'failed'
  /** Charged against the retry budget; refunds and the Retry button move
   *  it down. */
  attempts: number
  /** Every pick-up ever, which is the one that says "look at this job". */
  total_attempts?: number
  last_error: string | null
  source: string
  space: string
  title: string
  path: string
  email: string
  created_at: string
  started_at: string | null
  updated_at: string
  /** Running AND started recently enough to be the job actually holding the
   *  queue — not merely a row left in 'running' by a killed invocation. */
  in_flight: boolean
}

export interface AdminQueueResponse {
  depth: { pending: number; running: number; failed: number }
  /** Everything not done, running first, then oldest pending. */
  rows: AdminQueueRow[]
  /** Last 20 finished, so "quiet" can be told from "stalled". */
  recent: AdminQueueRow[]
  timing: { calls: number; avg_ms: number | null; max_ms: number | null }
}

export interface AdminUserDetail {
  user: {
    id: string
    email: string
    displayName: string | null
    avatarUrl: string | null
    role: string
    planTier: string
    createdAt: string
    lastLoginAt: string | null
  }
  subscription: { status: string; planTier: string; currentPeriodEnd: string | null } | null
  recentEvents: UsageEventRow[]
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: 'include', ...init })
  if (!res.ok) {
    const err = new Error(`${path} failed: ${res.status}`) as Error & { status?: number }
    err.status = res.status
    throw err
  }
  return res.json()
}

export type UserSortKey = 'email' | 'plan' | 'notes' | 'completed' | 'storage' | 'llm_calls' | 'joined' | 'last_login'
export interface UserSort { key: UserSortKey; dir: 'asc' | 'desc' }

export function fetchUsers(page: number, sort: UserSort, pageSize = 20): Promise<AdminUsersResponse> {
  return api(`/api/admin/users?page=${page}&pageSize=${pageSize}&sort=${sort.key}&dir=${sort.dir}`)
}

export function fetchSignins(page: number, pageSize = 20): Promise<AdminSigninsResponse> {
  return api(`/api/admin/signins?page=${page}&pageSize=${pageSize}`)
}

export function fetchSpaces(): Promise<AdminSpacesResponse> {
  return api('/api/admin/spaces')
}

export function fetchUsage(): Promise<AdminUsageResponse> {
  return api('/api/admin/usage')
}

export interface AdminCompletionRow {
  created_at: string
  email: string
  display_name: string | null
  space: string | null
  title: string | null
  path: string | null
  confidence: string | null
  interest: string | null
}

export interface AdminCompletionsResponse {
  rows: AdminCompletionRow[]
  byUser: { email: string; n: number }[]
}

export function fetchCompletions(): Promise<AdminCompletionsResponse> {
  return api('/api/admin/completions')
}

export interface InstanceSummary {
  cold_starts: number
  boot_cpu_ms: number
  avg_boot_cpu_ms: number
  avg_boot_wall_ms: number
  cpu_ms: number
  requests: number
}

export interface AdminInstanceRow {
  id: string
  started_at: string
  last_request_at: string
  boot_cpu_ms: number
  boot_wall_ms: number
  cpu_ms: number
  requests: number
  first_path: string | null
  region: string | null
  deployment_id: string | null
}

export interface AdminInstancesResponse {
  last24h: InstanceSummary
  last7d: InstanceSummary
  byDay: { day: string; cold_starts: number; boot_cpu_ms: number; cpu_ms: number; requests: number }[]
  byFirstPath: { first_path: string | null; cold_starts: number }[]
  byDeployment: {
    deployment_id: string | null
    first_seen: string
    cold_starts: number
    burst_starts: number
    avg_boot_cpu_ms: number
    boot_cpu_ms: number
    cpu_ms: number
    requests: number
  }[]
  recent: AdminInstanceRow[]
}

export interface AdminPixelsResponse {
  rows: { name: string; last_24h: number; prev_24h: number; last_7d: number }[]
}

export function fetchPixels(): Promise<AdminPixelsResponse> {
  return api('/api/admin/pixels')
}

export interface AdminVisitorRow {
  id: string
  created_at: string
  topic: string
  space: string | null
  status: 'running' | 'readable' | 'done' | 'failed'
  model_calls: number
  error: string | null
  visitor: string
  planned: number
  written: number
  ready_s: number | null
  total_s: number | null
}

export interface AdminVisitorsResponse {
  limits: { dailyModelCalls: number; perVisitorPerDay: number; perMinute: number; keyCeiling: number }
  today: {
    topics: number
    readable: number
    failed: number
    visitors: number
    calls: number
    keyCalls: number
    avg_ready_s: number | null
    max_ready_s: number | null
  }
  quotaResetsInSeconds: number
  refusals: Partial<Record<'visitor' | 'minute' | 'budget', number>>
  rows: AdminVisitorRow[]
}

/** Topics started on the homepage by visitors who had not signed in. */
export function fetchVisitors(): Promise<AdminVisitorsResponse> {
  return api('/api/admin/visitors')
}

export interface AdminListeningResponse {
  /** The last 7 days, our own listening left out. */
  week: { plays: number; listeners: number; signed_in: number; requests: number; seconds: number; heard_pct: number | null }
  recordings: { ready: number; waiting: number; failed: number; bytes: number }
  rows: {
    id: string
    created_at: string
    path: string
    action: 'play' | 'request'
    seconds: number
    internal: boolean
    /** Null for a visitor. */
    email: string | null
    visitor: string | null
    /** Length and state of the recording now. */
    total: number | null
    status: string | null
  }[]
}

export function fetchListening(): Promise<AdminListeningResponse> {
  return api('/api/admin/listening')
}

export interface RetentionCohort {
  week: string
  users: number
  d1: number
  w1: number
  returned: number
  three_days: number
  opened: number
  finished: number
  ready_sent: number
  next_sent: number
  unsubscribed: number
}

export interface AdminRetentionResponse {
  cohorts: RetentionCohort[]
  sources: { ref: string; users: number; returned: number; finished: number }[]
}

export function fetchRetention(): Promise<AdminRetentionResponse> {
  return api('/api/admin/retention')
}

export function fetchInstances(): Promise<AdminInstancesResponse> {
  return api('/api/admin/instances')
}

export function fetchQueue(): Promise<AdminQueueResponse> {
  return api('/api/admin/queue')
}

export function drainQueueNow(): Promise<{ reconciled: number; drained: unknown; depth: AdminQueueResponse['depth'] }> {
  return api('/api/admin/queue/drain', { method: 'POST' })
}

export function retryFailedJobs(): Promise<{ requeued: number; depth: AdminQueueResponse['depth'] }> {
  return api('/api/admin/queue/retry', { method: 'POST' })
}

export function setApproved(id: string, approved: boolean): Promise<{ access_approved: boolean; access_approved_at: string | null }> {
  return api(`/api/admin/users/${id}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ approved }),
  })
}

/** Set a user's plan by hand. The Razorpay webhook is still the source of
 *  truth for real subscribers and will overwrite this; it is for the owner
 *  account and comped ones. */
export function setPlan(id: string, planTier: 'free' | 'pro' | 'max'): Promise<{ id: string; email: string; planTier: string }> {
  return api(`/api/admin/users/${id}/plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ planTier }),
  })
}

export function fetchUserDetail(id: string): Promise<AdminUserDetail> {
  return api(`/api/admin/users/${id}`)
}

export function fetchCurrentUser(): Promise<{ id: string; email: string; role: string } | null> {
  return fetch('/auth/me', { credentials: 'include' })
    .then((res) => res.json())
    .then((data) => data.user)
}
