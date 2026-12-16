import { Fragment, useEffect, useState } from 'react'
import {
  fetchUsers,
  fetchSignins,
  fetchSpaces,
  fetchUsage,
  fetchQueue,
  drainQueueNow,
  retryFailedJobs,
  setApproved,
  setPlan,
  fetchUserDetail,
  fetchCurrentUser,
  type AdminUserRow,
  type UserSort,
  type UserSortKey,
  type AdminSigninRow,
  type AdminSpaceRow,
  type AdminUsageResponse,
  type AdminQueueResponse,
  type AdminQueueRow,
  type AdminUserDetail,
  fetchCompletions,
  type AdminCompletionsResponse,
  fetchInstances,
  type AdminInstancesResponse,
  fetchPixels,
  type AdminPixelsResponse,
  type AdminRetentionResponse,
  fetchRetention,
  fetchVisitors,
  type AdminVisitorsResponse,
  fetchListening,
  type AdminListeningResponse,
} from './api'
import './admin.css'

type Tab = 'users' | 'signins' | 'spaces' | 'usage' | 'queue' | 'completions' | 'instances' | 'funnel' | 'retention' | 'visitors' | 'listening'

const USER_COLUMNS: { key: UserSortKey; label: string }[] = [
  { key: 'email', label: 'Email' },
  { key: 'plan', label: 'Plan' },
  { key: 'notes', label: 'Notes' },
  { key: 'completed', label: 'Completed' },
  { key: 'storage', label: 'Storage' },
  { key: 'llm_calls', label: 'LLM calls (month)' },
  { key: 'joined', label: 'Joined' },
  { key: 'last_login', label: 'Last login' },
]

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(s: string | null): string {
  return s ? new Date(s).toLocaleString() : '—'
}

/** "in 2h 10m" — how long until a benched model is tried again. */
function until(s: string): string {
  const secs = Math.max(0, (new Date(s).getTime() - Date.now()) / 1000)
  if (secs < 60) return 'in <1m'
  const h = Math.floor(secs / 3600)
  const m = Math.round((secs % 3600) / 60)
  return h ? `in ${h}h ${m}m` : `in ${m}m`
}

/** "4m ago" rather than a timestamp. The queue is read to answer how long
 *  something has been stuck, and an absolute time makes the reader do the
 *  subtraction. */
function ago(s: string | null): string {
  if (!s) return '—'
  const secs = Math.max(0, (Date.now() - new Date(s).getTime()) / 1000)
  if (secs < 60) return `${Math.round(secs)}s ago`
  if (secs < 3600) return `${Math.round(secs / 60)}m ago`
  if (secs < 86400) return `${Math.round(secs / 3600)}h ago`
  return `${Math.round(secs / 86400)}d ago`
}

/** A 'running' row that started more than the in-flight window ago is not
 *  running — its invocation was killed and nothing has reclaimed it yet. The
 *  backend computes that distinction; showing them the same would hide the
 *  one case that needs a human. */
function QueueStatus({ row }: { row: AdminQueueRow }) {
  if (row.status === 'running') {
    return row.in_flight
      ? <span className="admin-pill admin-pill-pending">Drafting</span>
      : <span className="admin-pill admin-pill-no" title="Claimed, then the invocation died. Reclaimed after 5 minutes.">Stalled</span>
  }
  if (row.status === 'pending') return <span className="admin-pill admin-pill-unknown">Waiting</span>
  if (row.status === 'failed') return <span className="admin-pill admin-pill-no">Given up</span>
  return <span className="admin-pill admin-pill-yes">Done</span>
}

/** Three-valued on purpose — see the /signins route comment. "Unknown" is a
 * real state (no verification claim observed yet), not a styling variant of
 * "no", and collapsing it would misreport accounts that simply predate the
 * column. */
function VerifiedCell({ value }: { value: boolean | null }) {
  if (value === true) return <span className="admin-pill admin-pill-yes">Verified</span>
  if (value === false) return <span className="admin-pill admin-pill-no">Not verified</span>
  return (
    <span className="admin-pill admin-pill-unknown" title="No verification claim recorded yet — this account has not signed in since the column was added.">
      Unknown
    </span>
  )
}

/** Access is a three-state read too: approved / asked and waiting / signed in
 * but never asked. "Waiting" is the one that needs the owner's attention, so
 * it's the only one that gets a colour. */
function AccessCell({ row }: { row: AdminSigninRow }) {
  // The stored column is false for owners — resolveSession grants them access
  // at request time rather than persisting it, so the raw row would render
  // "No access" for the one account that always has it.
  if (row.role === 'owner') return <span className="admin-pill admin-pill-yes">Always</span>
  if (row.access_approved) {
    return (
      <span className="admin-pill admin-pill-yes" title={row.access_approved_at ? `Approved ${new Date(row.access_approved_at).toLocaleString()}` : undefined}>
        Approved
      </span>
    )
  }
  if (row.access_requested_at) {
    return (
      <span className="admin-pill admin-pill-pending" title={`Requested ${new Date(row.access_requested_at).toLocaleString()}`}>
        Requested
      </span>
    )
  }
  return <span className="admin-pill admin-pill-unknown">No access</span>
}

/** used / limit with a bar. Colours only at the point action is needed:
 *  a quota at 30% is not information, a quota at 90% is. */
function Meter({ used, limit }: { used: number; limit?: number }) {
  if (limit == null) return <span className="admin-subtle">{used.toLocaleString()}</span>
  const pct = Math.min(100, (used / limit) * 100)
  const level = pct >= 90 ? ' meter-danger' : pct >= 70 ? ' meter-warn' : ''
  return (
    <div className={`usage-meter${level}`}>
      <div className="usage-bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
      <span className="usage-num">
        {used.toLocaleString()} / {limit.toLocaleString()}
      </span>
    </div>
  )
}

/** What the drafting worker is doing right now.
 *
 *  There is no long-running worker to look at — drafts are drained by
 *  whichever request happens to poll — so this table is the only place the
 *  work is visible while it exists. It answers, in order: is anything moving,
 *  whose note is it, and if it is not moving, why. */
function QueuePanel({
  data, loading, busy, onDrain, onRetry,
}: {
  data: AdminQueueResponse | null
  loading: boolean
  busy: boolean
  onDrain: () => void
  onRetry: () => void
}) {
  const depth = data?.depth
  const rows = data?.rows ?? []
  const timing = data?.timing

  return (
    <>
      <p className="admin-dim">
        Notes queued for drafting (<code>draft_queue</code>). One job runs at a
        time — the concurrency guard is also what keeps us inside the model's
        15 requests a minute. Work is drained by the app's status poll, so with
        nobody signed in the queue sits still; "Process one now" is the nudge.
      </p>

      <div className="admin-queue-head">
        <div className="admin-queue-stats">
          <span><strong>{depth?.running ?? 0}</strong> in flight</span>
          <span><strong>{depth?.pending ?? 0}</strong> waiting</span>
          <span className={depth?.failed ? 'admin-pending-count' : undefined}>
            <strong>{depth?.failed ?? 0}</strong> given up on
          </span>
          {timing && timing.calls > 0 && (
            <span className="admin-subtle">
              drafts (24h): {timing.calls}, avg {Math.round((timing.avg_ms ?? 0) / 100) / 10}s,
              worst {Math.round((timing.max_ms ?? 0) / 100) / 10}s
            </span>
          )}
        </div>
        <div className="admin-queue-actions">
          <button className="admin-btn" disabled={busy} onClick={onDrain}>
            {busy ? 'Working…' : 'Process one now'}
          </button>
          <button className="admin-btn" disabled={busy || !depth?.failed} onClick={onRetry}>
            Retry given-up
          </button>
        </div>
      </div>

      {rows.length === 0 && !loading && (
        <p className="admin-dim">
          Nothing outstanding. Every queued note has been written.
        </p>
      )}

      {rows.length > 0 && (
        <div className="admin-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Note</th>
                <th>User</th>
                <th>Queued</th>
                <th>Started</th>
                <th title="Every time this job has been picked up. Hover a cell for how many of those were charged against its retry budget — a rate-limited attempt is refunded, and the Retry button resets the budget to zero.">
                  Attempts
                </th>
                <th>Last error</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><QueueStatus row={r} /></td>
                  <td>
                    {r.title}
                    <div className="admin-subtle">{r.space} · {r.source}</div>
                  </td>
                  <td>{r.email}</td>
                  <td title={formatDate(r.created_at)}>{ago(r.created_at)}</td>
                  <td title={r.started_at ? formatDate(r.started_at) : undefined}>{ago(r.started_at)}</td>
                  <td title={`${r.attempts} charged against the retry budget`}>
                    {r.total_attempts ?? r.attempts}
                  </td>
                  {/* Truncated in CSS, not here: the full text is the title
                      attribute, because the useful part of a model error is
                      usually at the end. */}
                  <td className="admin-queue-error" title={r.last_error ?? undefined}>
                    {r.last_error ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(data?.recent.length ?? 0) > 0 && (
        <>
          {/* An empty queue looks identical whether it just finished or has
              been idle for a day. This is the difference. */}
          <div className="admin-label" style={{ marginTop: 22 }}>Recently written</div>
          <div className="admin-scroll">
            <table className="admin-table admin-table-compact">
              <thead><tr><th>Note</th><th>User</th><th>Finished</th><th>Attempts</th></tr></thead>
              <tbody>
                {data!.recent.map((r) => (
                  <tr key={r.id}>
                    <td>{r.title}<div className="admin-subtle">{r.space}</div></td>
                    <td>{r.email}</td>
                    <td title={formatDate(r.updated_at)}>{ago(r.updated_at)}</td>
                    <td title={`${r.attempts} charged against the retry budget`}>
                    {r.total_attempts ?? r.attempts}
                  </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  )
}

/** Every note finished in the last 24 hours.
 *
 *  The one screen that answers "is anybody actually using this today", which
 *  no other tab does: users counts who exists, model usage counts what was
 *  spent, and the queue counts what is owed. A completion is the only event
 *  in the product that means somebody read something.
 *
 *  Times are shown to the minute and in the viewer's own zone. The note's
 *  `last_reviewed` is a date and cannot say when — this list is read from
 *  the event log, which can.
 */
function CompletionsPanel({
  data,
  loading,
}: {
  data: AdminCompletionsResponse | null
  loading: boolean
}) {
  if (loading && !data) return <div className="admin-dim">Loading…</div>
  if (!data) return null
  if (data.rows.length === 0) {
    return (
      <p className="admin-dim">
        Nothing finished in the last 24 hours. Completions are recorded when a note is
        marked reviewed; a quiet day looks exactly like this.
      </p>
    )
  }

  const when = (iso: string) => {
    const d = new Date(iso)
    const mins = Math.round((Date.now() - d.getTime()) / 60000)
    const ago = mins < 1 ? 'just now' : mins < 60 ? `${mins}m ago` : `${Math.floor(mins / 60)}h ${mins % 60}m ago`
    return { stamp: d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }), ago }
  }

  return (
    <>
      <p className="admin-dim">
        {data.rows.length} {data.rows.length === 1 ? 'note' : 'notes'} finished in the last
        24 hours, by {data.byUser.length} {data.byUser.length === 1 ? 'person' : 'people'}:{' '}
        {data.byUser.map((u, i) => (
          <span key={u.email}>
            {i > 0 && ' · '}
            {u.email.split('@')[0]} <strong>{u.n}</strong>
          </span>
        ))}
      </p>
      <div className="admin-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>Collection</th>
              <th>Note</th>
              <th>Conf.</th>
              <th>Int.</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, i) => {
              const t = when(r.created_at)
              return (
                <tr key={`${r.created_at}-${i}`}>
                  <td title={r.created_at}>
                    {t.stamp} <span className="admin-dim">· {t.ago}</span>
                  </td>
                  <td>{r.display_name || r.email.split('@')[0]}</td>
                  <td>{r.space ?? '—'}</td>
                  <td title={r.path ?? undefined}>{r.title ?? '—'}</td>
                  <td>{r.confidence ? `${r.confidence}/5` : '—'}</td>
                  <td>{r.interest ?? '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}

/** Cold starts, and how much of the function's CPU goes on booting.
 *
 *  Vercel bills Active CPU, and on Hobby neither breaks it down by route nor
 *  keeps logs long enough to count cold starts, so the function records one
 *  row per instance itself (backend/src/usage/instances.ts). The share of
 *  CPU spent booting is the number that says whether making startup lighter
 *  is worth doing.
 */
function InstancesPanel({ data, loading }: { data: AdminInstancesResponse | null; loading: boolean }) {
  if (loading && !data) return <div className="admin-dim">Loading…</div>
  if (!data) return null

  const secs = (ms: number) => (ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 1000).toFixed(1)} s`)
  const share = (boot: number, total: number) => (total > 0 ? `${Math.round((boot / total) * 100)}%` : '—')
  const ago = (iso: string) => {
    const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
    return mins < 1 ? 'just now' : mins < 60 ? `${mins}m ago` : mins < 1440 ? `${Math.floor(mins / 60)}h ago` : `${Math.floor(mins / 1440)}d ago`
  }

  if (data.last7d.cold_starts === 0) {
    return (
      <p className="admin-dim">
        No cold starts recorded yet. Each new instance of the API function adds a row on its
        first request; recording only runs on Vercel.
      </p>
    )
  }

  const summaryRow = (label: string, s: AdminInstancesResponse['last24h']) => (
    <tr>
      <td>{label}</td>
      <td>{s.cold_starts}</td>
      <td>{s.avg_boot_cpu_ms} ms</td>
      <td>{s.avg_boot_wall_ms} ms</td>
      <td>{secs(s.boot_cpu_ms)}</td>
      <td>{secs(s.cpu_ms)}</td>
      <td>{share(s.boot_cpu_ms, s.cpu_ms)}</td>
      <td>{s.requests}</td>
    </tr>
  )

  return (
    <>
      <p className="admin-dim">
        One row per instance of the API function — each one a cold start. Boot CPU is what Node
        spends loading the app before the first request; total CPU is everything the instance
        did, boot included (updated at most every 30s, so its last moments are not counted).
        Boot share is how much of the Active CPU allowance goes on starting up.
      </p>
      <div className="admin-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Window</th>
              <th>Cold starts</th>
              <th>Avg boot CPU</th>
              <th>Avg boot wall</th>
              <th>Boot CPU</th>
              <th>Total CPU</th>
              <th>Boot share</th>
              <th>Requests</th>
            </tr>
          </thead>
          <tbody>
            {summaryRow('Last 24 hours', data.last24h)}
            {summaryRow('Last 7 days', data.last7d)}
          </tbody>
        </table>
      </div>

      <h3 className="admin-subhead">By deploy (30 days)</h3>
      <p className="admin-dim">
        Newest first, so a change shows up as a row above the numbers it was meant to move. Burst
        starts are instances that began within 10 s of another — extra cold starts from requests
        arriving together while nothing was warm. Requests per instance goes up as fewer
        instances each do more.
      </p>
      <div className="admin-scroll">
        <table className="admin-table admin-table-compact">
          <thead>
            <tr>
              <th>Deploy</th>
              <th>First seen</th>
              <th>Cold starts</th>
              <th>Burst starts</th>
              <th>Avg boot CPU</th>
              <th>Boot share</th>
              <th>Req / instance</th>
            </tr>
          </thead>
          <tbody>
            {(data.byDeployment ?? []).map((d) => (
              <tr key={d.deployment_id ?? 'none'}>
                <td title={d.deployment_id ?? ''}>{d.deployment_id ? d.deployment_id.slice(-7) : '—'}</td>
                <td title={d.first_seen}>
                  {new Date(d.first_seen).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </td>
                <td>{d.cold_starts}</td>
                <td>{d.burst_starts} ({share(d.burst_starts, d.cold_starts)})</td>
                <td>{d.avg_boot_cpu_ms} ms</td>
                <td>{share(d.boot_cpu_ms, d.cpu_ms)}</td>
                <td>{(d.requests / d.cold_starts).toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="admin-subhead">By day (UTC)</h3>
      <div className="admin-scroll">
        <table className="admin-table admin-table-compact">
          <thead>
            <tr>
              <th>Day</th>
              <th>Cold starts</th>
              <th>Boot CPU</th>
              <th>Total CPU</th>
              <th>Boot share</th>
              <th>Requests</th>
            </tr>
          </thead>
          <tbody>
            {data.byDay.map((d) => (
              <tr key={d.day}>
                <td>{d.day}</td>
                <td>{d.cold_starts}</td>
                <td>{secs(d.boot_cpu_ms)}</td>
                <td>{secs(d.cpu_ms)}</td>
                <td>{share(d.boot_cpu_ms, d.cpu_ms)}</td>
                <td>{d.requests}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="admin-subhead">What woke it (7 days)</h3>
      <p className="admin-dim">
        {data.byFirstPath.map((p, i) => (
          <span key={p.first_path ?? i}>
            {i > 0 && ' · '}
            {p.first_path ?? '—'} <strong>{p.cold_starts}</strong>
          </span>
        ))}
      </p>

      <h3 className="admin-subhead">Recent instances</h3>
      <div className="admin-scroll">
        <table className="admin-table admin-table-compact">
          <thead>
            <tr>
              <th>Started</th>
              <th>Woken by</th>
              <th>Boot CPU</th>
              <th>Total CPU</th>
              <th>Requests</th>
              <th>Last request</th>
              <th>Region</th>
            </tr>
          </thead>
          <tbody>
            {data.recent.map((r) => (
              <tr key={r.id}>
                <td title={r.started_at}>
                  {new Date(r.started_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </td>
                <td>{r.first_path ?? '—'}</td>
                <td>{r.boot_cpu_ms} ms</td>
                <td>{secs(r.cpu_ms)}</td>
                <td>{r.requests}</td>
                <td title={r.last_request_at}>{ago(r.last_request_at)}</td>
                <td>{r.region ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

/** The sign-up funnel, step by step. "From prev" is each step against the
 *  one above it, so the Google drop-off is the row where it falls. Counts are
 *  events, not people — the counters store no one — but the steps after
 *  sign-in mostly happen once per person anyway. */
const FUNNEL: { name: string; label: string }[] = [
  { name: 'landing_view', label: 'Landing page opened (signed out)' },
  { name: 'signup_click', label: 'Clicked "Sign up" → sent to Google' },
  { name: 'oauth_new_account', label: 'Back from Google, new account' },
  { name: 'onboarding_start', label: 'Collection started' },
  { name: 'onboarding_ready', label: 'Collection ready (onboarded)' },
  { name: 'note_completed', label: 'Note finished' },
]

/** The homepage's sections, top to bottom. Each visit ends in one of two
 *  counters for the furthest section it reached, home_left_* or home_went_*
 *  (features/onboarding/homeVisit.ts), so "got this far" is everyone who
 *  ended here or further down. */
const HOME: { key: string; label: string }[] = [
  { key: 'hero', label: 'Top of the page' },
  { key: 'how', label: 'How it works' },
  { key: 'recall', label: 'Reading is not remembering (flashcard, quiz)' },
  { key: 'streak', label: 'A streak that forgives a busy day' },
  { key: 'dig', label: 'Highlight a word' },
  { key: 'compare', label: 'Why not just…' },
  { key: 'faq', label: 'Questions' },
  { key: 'end', label: 'Bottom of the page' },
]

const HOME_PRESSES: { name: string; label: string }[] = [
  { name: 'try_submit', label: 'Started a topic (any form)' },
  { name: 'landing_cta_end', label: '…of which from the form at the bottom' },
  { name: 'home_start_empty', label: 'Pressed Start with nothing typed' },
  { name: 'landing_chip_click', label: 'Opened a collection from the moving strip' },
  { name: 'landing_preview_click', label: 'Pressed "read a free note first"' },
  { name: 'landing_cta_bar', label: 'Pressed the phone\'s bottom Start bar' },
  { name: 'home_try_cards', label: 'Tried the flashcard or quiz' },
  { name: 'home_try_highlight', label: 'Tried highlighting a word' },
  { name: 'home_faq_open', label: 'Opened a question' },
]

/** Somebody who has not signed in types a topic, reads it, and is asked to
 *  save their progress (onboarding/tryTopic.ts, LibraryPreview.tsx). */
const VISITOR_FUNNEL: { name: string; label: string }[] = [
  { name: 'try_submit', label: 'Typed a topic (signed out)' },
  { name: 'preview_view', label: 'Reader opened (any collection)' },
  { name: 'preview_next_click', label: 'Pressed "Next topic"' },
  { name: 'save_overlay_view', label: 'Saw "Save your progress"' },
  { name: 'save_overlay_signin', label: '…pressed Sign in on it' },
  { name: 'oauth_new_account', label: 'Back from Google, new account' },
]

const VISITOR_OTHER: { name: string; label: string }[] = [
  { name: 'try_library_hit', label: 'Topic already in the library (free)' },
  { name: 'try_start', label: 'New topic started writing' },
  { name: 'try_ready', label: '…first note ready' },
  { name: 'try_failed', label: '…failed before a note was ready' },
  { name: 'try_refused_visitor', label: 'Refused: visitor\'s daily limit' },
  { name: 'try_refused_minute', label: 'Refused: busy minute' },
  { name: 'try_refused_budget', label: 'Refused: visitor budget or key ceiling spent' },
  { name: 'save_overlay_dismiss', label: '"Save your progress" dismissed' },
  { name: 'preview_prev_click', label: 'Went back with "Previous"' },
  { name: 'preview_path_click', label: 'Opened a note from the path' },
  { name: 'preview_end_view', label: 'Read to the end of a collection' },
  { name: 'preview_signup_click', label: 'Any Sign in press in the reader' },
]

const OTHER: { name: string; label: string }[] = [
  { name: 'landing_view_signed_in', label: 'Landing page opened (signed in)' },
  { name: 'login_click', label: 'Clicked "Log in" → sent to Google' },
  { name: 'oauth_returning', label: 'Back from Google, existing account' },
  { name: 'oauth_failed', label: 'Google sign-in failed or cancelled' },
  { name: 'vault_created', label: 'Vault created' },
  { name: 'onboarding_failed', label: 'Collection failed' },
  { name: 'quiz_completed', label: 'Quiz completed' },
  { name: 'flashcards_completed', label: 'Flashcard deck completed' },
  { name: 'note_not_interested', label: 'Note marked Not interested' },
  { name: 'note_swipe_left', label: '…of which by swiping left' },
  { name: 'note_swipe_undo', label: 'Finish undone after a swipe' },
]

function RetentionPanel() {
  const [data, setData] = useState<AdminRetentionResponse | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    fetchRetention().then(setData).catch((e: unknown) => setErr(String(e)))
  }, [])
  if (err) return <div className="admin-error">{err}</div>
  if (!data) return <div className="admin-dim">Loading…</div>
  const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—')
  const total = data.cohorts.reduce(
    (t, c) => ({
      users: t.users + c.users,
      returned: t.returned + c.returned,
      opened: t.opened + c.opened,
      finished: t.finished + c.finished,
      ready: t.ready + c.ready_sent,
      next: t.next + c.next_sent,
      unsub: t.unsub + c.unsubscribed,
    }),
    { users: 0, returned: 0, opened: 0, finished: 0, ready: 0, next: 0, unsub: 0 },
  )
  return (
    <>
      <p className="admin-dim">
        Accounts by signup week (IST), owners left out. Returned = active on any later day. Opened a note
        is only recorded from 13 Nov 2026 on.
      </p>
      <p>
        <strong>{pct(total.returned, total.users)}</strong> of {total.users} came back at least once;{' '}
        <strong>{pct(total.finished, total.users)}</strong> ever finished a note. Emails: {total.ready} ready,{' '}
        {total.next} next-note, <strong>{total.unsub}</strong> unsubscribed.
      </p>
      <div className="admin-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Week of</th>
              <th>Users</th>
              <th>Next day</th>
              <th>Within 7d</th>
              <th>Ever back</th>
              <th>3+ days</th>
              <th>Opened a note</th>
              <th>Finished a note</th>
              <th>Emails (ready / next / unsub)</th>
            </tr>
          </thead>
          <tbody>
            {data.cohorts.map((c) => (
              <tr key={c.week}>
                <td>{c.week}</td>
                <td><strong>{c.users}</strong></td>
                <td>{pct(c.d1, c.users)}</td>
                <td>{pct(c.w1, c.users)}</td>
                <td>{pct(c.returned, c.users)}</td>
                <td>{pct(c.three_days, c.users)}</td>
                <td>{pct(c.opened, c.users)}</td>
                <td>{pct(c.finished, c.users)}</td>
                <td className="admin-dim">{c.ready_sent} / {c.next_sent} / {c.unsubscribed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="admin-subhead">By source (?ref= on the landing link)</h3>
      <div className="admin-scroll">
        <table className="admin-table admin-table-compact">
          <thead>
            <tr><th>Source</th><th>Users</th><th>Ever back</th><th>Finished a note</th></tr>
          </thead>
          <tbody>
            {data.sources.map((s) => (
              <tr key={s.ref}>
                <td>{s.ref}</td>
                <td><strong>{s.users}</strong></td>
                <td>{pct(s.returned, s.users)}</td>
                <td>{pct(s.finished, s.users)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function ListeningPanel() {
  const [data, setData] = useState<AdminListeningResponse | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    fetchListening().then(setData).catch((e: unknown) => setErr(String(e)))
  }, [])
  if (err) return <div className="admin-error">{err}</div>
  if (!data) return <div className="admin-dim">Loading…</div>
  const { week, recordings } = data
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  const noteOf = (path: string) => {
    const [, space, , ...rest] = path.split('/')
    return { space, title: (rest[rest.length - 1] ?? '').replace(/\.md$/, '') }
  }
  return (
    <>
      <p className="admin-dim">
        Who listens to notes. Your own listening is listed as "you" and left out of the totals. Visitor = first 8
        characters of a keyed hash of the IP. Kept for 90 days.
      </p>
      <div className="admin-scroll">
        <table className="admin-table admin-table-compact">
          <tbody>
            <tr>
              <td>Listeners, last 7 days</td>
              <td><strong>{week.listeners}</strong> ({week.signed_in} signed in)</td>
            </tr>
            <tr>
              <td>Plays / requests for a recording</td>
              <td><strong>{week.plays}</strong> / {week.requests}</td>
            </tr>
            <tr>
              <td>Time listened / average share of a recording heard</td>
              <td>{clock(week.seconds)} / {week.heard_pct == null ? '—' : `${week.heard_pct}%`}</td>
            </tr>
            <tr>
              <td>Recordings ready / waiting / failed</td>
              <td>
                {recordings.ready} / {recordings.waiting} / {recordings.failed}
                <span className="admin-dim"> — {Math.round(recordings.bytes / 1e6)} MB of 900</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <h3 className="admin-subhead">Last 200</h3>
      <div className="admin-scroll">
        <table className="admin-table">
          <thead>
            <tr><th>When</th><th>Who</th><th>Note</th><th>Collection</th><th>Did</th><th>Heard</th></tr>
          </thead>
          <tbody>
            {data.rows.length === 0 && (
              <tr><td colSpan={6} className="admin-dim">Nobody yet.</td></tr>
            )}
            {data.rows.map((r) => (
              <tr key={r.id}>
                <td>{new Date(r.created_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                <td>
                  {r.email ?? <span className="admin-dim">visitor {r.visitor}</span>}
                  {r.internal && <span className="admin-dim"> (you)</span>}
                </td>
                <td>{noteOf(r.path).title}</td>
                <td>{noteOf(r.path).space}</td>
                <td>{r.action === 'play' ? 'Played' : `Asked for it${r.status === 'ready' ? ', since recorded' : r.status ? `, ${r.status}` : ''}`}</td>
                <td>
                  {r.action === 'play'
                    ? `${clock(r.seconds)}${r.total ? ` of ${clock(r.total)} (${Math.min(100, Math.round((r.seconds / r.total) * 100))}%)` : ''}`
                    : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function VisitorsPanel() {
  const [data, setData] = useState<AdminVisitorsResponse | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    const load = () => fetchVisitors().then(setData).catch((e: unknown) => setErr(String(e)))
    void load()
    // Topics are written in the background; watch them land.
    const id = setInterval(load, 10_000)
    return () => clearInterval(id)
  }, [])
  if (err) return <div className="admin-error">{err}</div>
  if (!data) return <div className="admin-dim">Loading…</div>
  const { today, limits, refusals } = data
  const secs = (s: number | null) => (s == null ? '—' : s < 90 ? `${s}s` : `${Math.round(s / 60)}m`)
  const resetH = Math.floor(data.quotaResetsInSeconds / 3600)
  const resetM = Math.round((data.quotaResetsInSeconds % 3600) / 60)
  return (
    <>
      <p className="admin-dim">
        Topics typed on the homepage by people not signed in. They are written into the library, and their model
        calls are counted here, not in usage_events. Today = since the quota reset (midnight Pacific, in {resetH}h{' '}
        {resetM}m). Visitor = first 8 characters of a keyed hash of the IP.
      </p>
      <div className="admin-scroll">
        <table className="admin-table admin-table-compact">
          <tbody>
            <tr>
              <td>Visitor model calls today</td>
              <td><Meter used={today.calls} limit={limits.dailyModelCalls} /></td>
            </tr>
            <tr>
              <td>Whole key today (signed-in + visitors)</td>
              <td><Meter used={today.keyCalls + today.calls} limit={limits.keyCeiling} /></td>
            </tr>
            <tr>
              <td>New topics / first note ready / failed</td>
              <td>
                <strong>{today.topics}</strong> / {today.readable} / {today.failed} from {today.visitors} visitor
                {today.visitors === 1 ? '' : 's'}
              </td>
            </tr>
            <tr>
              <td>Wait for the first note (avg / max)</td>
              <td>{secs(today.avg_ready_s)} / {secs(today.max_ready_s)}</td>
            </tr>
            <tr>
              <td>Refused, last 24h (visitor limit / busy minute / budget)</td>
              <td>
                {refusals.visitor ?? 0} / {refusals.minute ?? 0} / {refusals.budget ?? 0}
                <span className="admin-dim">
                  {' '}— limits: {limits.perVisitorPerDay} a visitor a day, {limits.perMinute} a minute
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <h3 className="admin-subhead">Last 100 topics</h3>
      <div className="admin-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Typed</th>
              <th>Collection</th>
              <th>Status</th>
              <th>Notes written</th>
              <th>First note</th>
              <th>Calls</th>
              <th>Visitor</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.length === 0 && (
              <tr><td colSpan={8} className="admin-dim">None yet.</td></tr>
            )}
            {data.rows.map((r) => (
              <tr key={r.id}>
                <td>{new Date(r.created_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                <td>{r.topic}</td>
                <td>
                  {r.space ? (
                    <a href={`/?read=${encodeURIComponent(r.space)}`} target="_blank" rel="noreferrer">{r.space}</a>
                  ) : '—'}
                </td>
                <td title={r.error ?? undefined}>
                  <span className={`admin-pill ${r.status === 'failed' ? 'admin-pill-pending' : r.status === 'done' ? 'admin-pill-yes' : ''}`}>
                    {r.status}
                  </span>
                  {r.error && <div className="admin-dim">{r.error}</div>}
                </td>
                <td>{r.planned ? `${r.written} / ${r.planned}` : '—'}</td>
                <td>{secs(r.ready_s)}</td>
                <td>{r.model_calls}</td>
                <td className="admin-dim"><code>{r.visitor}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function HomeDropOff({ rows }: { rows: AdminPixelsResponse['rows'] }) {
  const by = new Map(rows.map((r) => [r.name, r]))
  const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—')
  const ends = (span: 'last_24h' | 'last_7d') => {
    const left = HOME.map((s) => by.get(`home_left_${s.key}`)?.[span] ?? 0)
    const went = HOME.map((s) => by.get(`home_went_${s.key}`)?.[span] ?? 0)
    const reached = HOME.map((_, i) => left.slice(i).concat(went.slice(i)).reduce((a, b) => a + b, 0))
    return { left, went, reached }
  }
  const day = ends('last_24h')
  const week = ends('last_7d')
  return (
    <>
      <h3 className="admin-subhead">Where homepage visits end</h3>
      <p className="admin-dim">
        Signed out. Each visit counts once, at the furthest section it reached. Left = closed or switched away
        from there, as a share of those who got that far. Went on = started a topic, opened a note or logged in.
        Counting began 11 December 2026.
      </p>
      <div className="admin-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Section</th>
              <th>Got this far (24h)</th>
              <th>Left here</th>
              <th>Went on</th>
              <th>Got this far (7 days)</th>
              <th>Left here</th>
              <th>Went on</th>
            </tr>
          </thead>
          <tbody>
            {HOME.map((s, i) => (
              <tr key={s.key}>
                <td>{s.label}</td>
                {[day, week].map((d, j) => (
                  <Fragment key={j}>
                    <td><strong>{d.reached[i]}</strong> <span className="admin-dim">{pct(d.reached[i], d.reached[0])}</span></td>
                    <td>{d.left[i]} <span className="admin-dim">{pct(d.left[i], d.reached[i])}</span></td>
                    <td>{d.went[i]}</td>
                  </Fragment>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="admin-subhead">Pressed on the homepage</h3>
      <div className="admin-scroll">
        <table className="admin-table admin-table-compact">
          <thead>
            <tr>
              <th>Button</th>
              <th>Last 24h</th>
              <th>Prev 24h</th>
              <th>7 days</th>
            </tr>
          </thead>
          <tbody>
            {HOME_PRESSES.map((s) => (
              <tr key={s.name}>
                <td title={s.name}>{s.label}</td>
                <td><strong>{by.get(s.name)?.last_24h ?? 0}</strong></td>
                <td className="admin-dim">{by.get(s.name)?.prev_24h ?? 0}</td>
                <td>{by.get(s.name)?.last_7d ?? 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function FunnelPanel({ data, loading }: { data: AdminPixelsResponse | null; loading: boolean }) {
  if (loading && !data) return <div className="admin-dim">Loading…</div>
  if (!data) return null

  const by = new Map(data.rows.map((r) => [r.name, r]))
  const n = (name: string) => by.get(name)?.last_24h ?? 0
  const prev = (name: string) => by.get(name)?.prev_24h ?? 0
  const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—')

  const clicks = n('signup_click') + n('login_click')
  const returned = n('oauth_new_account') + n('oauth_returning')

  return (
    <>
      <p className="admin-dim">
        Anonymous counters — a name and a count per hour, nothing about who. Last 24 hours,
        with the 24 before them alongside. Visits from a browser you have signed in on, and from
        Claude or another automated browser, are left out.
      </p>
      <p>
        Google round trip: <strong>{clicks}</strong> sent to Google, <strong>{returned}</strong> came
        back signed in ({pct(returned, clicks)}), <strong>{n('oauth_failed')}</strong> failed or
        cancelled.
      </p>

      <h3 className="admin-subhead">Sign-up funnel</h3>
      <div className="admin-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Step</th>
              <th>Last 24h</th>
              <th>From prev</th>
              <th>From top</th>
              <th>Prev 24h</th>
            </tr>
          </thead>
          <tbody>
            {FUNNEL.map((s, i) => (
              <tr key={s.name}>
                <td title={s.name}>{s.label}</td>
                <td><strong>{n(s.name)}</strong></td>
                <td>{i === 0 ? '—' : pct(n(s.name), n(FUNNEL[i - 1].name))}</td>
                <td>{i === 0 ? '—' : pct(n(s.name), n(FUNNEL[0].name))}</td>
                <td className="admin-dim">{prev(s.name)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <HomeDropOff rows={data.rows} />

      <h3 className="admin-subhead">Signed-out reader</h3>
      <div className="admin-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Step</th>
              <th>Last 24h</th>
              <th>From prev</th>
              <th>From top</th>
              <th>Prev 24h</th>
            </tr>
          </thead>
          <tbody>
            {VISITOR_FUNNEL.map((s, i) => (
              <tr key={s.name}>
                <td title={s.name}>{s.label}</td>
                <td><strong>{n(s.name)}</strong></td>
                <td>{i === 0 ? '—' : pct(n(s.name), n(VISITOR_FUNNEL[i - 1].name))}</td>
                <td>{i === 0 ? '—' : pct(n(s.name), n(VISITOR_FUNNEL[0].name))}</td>
                <td className="admin-dim">{prev(s.name)}</td>
              </tr>
            ))}
            {VISITOR_OTHER.map((s) => (
              <tr key={s.name} className="admin-dim">
                <td title={s.name}>{s.label}</td>
                <td><strong>{n(s.name)}</strong></td>
                <td>—</td>
                <td>—</td>
                <td>{prev(s.name)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="admin-subhead">Other checkpoints</h3>
      <div className="admin-scroll">
        <table className="admin-table admin-table-compact">
          <thead>
            <tr>
              <th>Checkpoint</th>
              <th>Last 24h</th>
              <th>Prev 24h</th>
            </tr>
          </thead>
          <tbody>
            {OTHER.map((s) => (
              <tr key={s.name}>
                <td title={s.name}>{s.label}</td>
                <td><strong>{n(s.name)}</strong></td>
                <td className="admin-dim">{prev(s.name)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

export function AdminApp() {
  const [authState, setAuthState] = useState<'checking' | 'denied' | 'ok'>('checking')
  const [tab, setTab] = useState<Tab>('users')
  const [completions, setCompletions] = useState<AdminCompletionsResponse | null>(null)
  const [instances, setInstances] = useState<AdminInstancesResponse | null>(null)
  const [pixels, setPixels] = useState<AdminPixelsResponse | null>(null)
  const [page, setPage] = useState(1)
  const [rows, setRows] = useState<AdminUserRow[]>([])
  const [userSort, setUserSort] = useState<UserSort>({ key: 'joined', dir: 'desc' })
  const [signins, setSignins] = useState<AdminSigninRow[]>([])
  const [counts, setCounts] = useState({ verified: 0, unverified: 0, unknown: 0, approved: 0, pending: 0 })
  // Ids with an approve/revoke request in flight — disables just that row's
  // button rather than blocking the whole table.
  const [busy, setBusy] = useState<Set<string>>(new Set())
  const [spaces, setSpaces] = useState<AdminSpaceRow[]>([])
  const [library, setLibrary] = useState({ spaces: 0, notes: 0 })
  const [demo, setDemo] = useState<{ visits: number; last_visit: string | null }>({ visits: 0, last_visit: null })
  const [usage, setUsage] = useState<AdminUsageResponse | null>(null)
  const [queue, setQueue] = useState<AdminQueueResponse | null>(null)
  const [queueBusy, setQueueBusy] = useState(false)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<AdminUserDetail | null>(null)

  useEffect(() => {
    // Signed-out and signed-in-but-not-owner collapse into one 'denied' state
    // that renders as a plain not-found. Distinguishing them would confirm to
    // a stranger that an admin panel lives at this URL.
    fetchCurrentUser()
      .then((user) => {
        const owner = user?.role === 'owner'
        setAuthState(owner ? 'ok' : 'denied')
        // Only name the panel once we know who's looking. admin.html ships a
        // neutral <title> so the served HTML gives nothing away.
        if (owner) document.title = 'Rabbithole Admin'
      })
      .catch(() => setAuthState('denied'))
  }, [])

  // Reset paging when switching tabs — page 3 of Users is meaningless in Sign-ins.
  useEffect(() => { setPage(1) }, [tab])

  useEffect(() => {
    if (authState !== 'ok') return
    // Quick clicks on the headers can answer out of order; only the latest counts.
    let current = true
    setLoading(true)
    setError(null)
    const request =
      tab === 'retention' || tab === 'visitors' || tab === 'listening'
        ? Promise.resolve() // these panels load their own data
        : tab === 'users'
        ? fetchUsers(page, userSort).then((data) => {
            if (!current) return
            setRows(data.users)
            setTotal(data.total)
          })
        : tab === 'queue'
        ? fetchQueue().then((data) => {
            setQueue(data)
            setTotal(data.rows.length)
          })
        : tab === 'usage'
        ? fetchUsage().then((data) => {
            setUsage(data)
            setTotal(data.models.length)
          })
        : tab === 'funnel'
        ? fetchPixels().then((data) => {
            setPixels(data)
            setTotal(data.rows.length)
          })
        : tab === 'instances'
        ? fetchInstances().then((data) => {
            setInstances(data)
            setTotal(data.recent.length)
          })
        : tab === 'completions'
        ? fetchCompletions().then((data) => {
            setCompletions(data)
            setTotal(data.rows.length)
          })
        : tab === 'spaces'
        ? fetchSpaces().then((data) => {
            setSpaces(data.rows)
            setLibrary(data.library)
            setDemo(data.demo ?? { visits: 0, last_visit: null })
            setTotal(data.rows.length)
          })
        : fetchSignins(page).then((data) => {
            setSignins(data.signins)
            setTotal(data.total)
            setCounts({
              verified: data.verified,
              unverified: data.unverified,
              unknown: data.unknown,
              approved: data.approved,
              pending: data.pending,
            })
          })
    request
      .catch((e) => { if (current) setError(e instanceof Error ? e.message : String(e)) })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [authState, page, tab, userSort])

  // A queue is a live thing; a snapshot of it is out of date by the time it
  // renders. Poll while the tab is open, at the same 5s cadence as the app's
  // own status poll — and keep polling even when it is empty, because the
  // interesting event is work *arriving*.
  useEffect(() => {
    if (authState !== 'ok' || tab !== 'queue') return
    const id = setInterval(() => {
      fetchQueue().then(setQueue).catch(() => {})
    }, 5000)
    return () => clearInterval(id)
  }, [authState, tab])

  // Drafting is driven by the status poll, so with nobody in the app a queued
  // note waits indefinitely. This is the same drainQueue the poll calls.
  const runQueueAction = async (action: () => Promise<unknown>) => {
    setQueueBusy(true)
    setError(null)
    try {
      await action()
      setQueue(await fetchQueue())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setQueueBusy(false)
    }
  }

  const toggleApproval = async (row: AdminSigninRow) => {
    if (row.access_approved && !confirm(
      `Revoke access for ${row.email}?\n\nThey'll keep their cloud vault data, but won't be able to open it until you approve them again.`,
    )) return

    setBusy((b) => new Set(b).add(row.id))
    setError(null)
    try {
      const next = await setApproved(row.id, !row.access_approved)
      // Patch in place rather than refetching the page: a refetch reorders by
      // last_login_at and the row you just clicked can jump away under the cursor.
      setSignins((rows) =>
        rows.map((r) =>
          r.id === row.id
            ? { ...r, access_approved: next.access_approved, access_approved_at: next.access_approved_at }
            : r,
        ),
      )
      setCounts((c) => ({
        ...c,
        approved: c.approved + (next.access_approved ? 1 : -1),
        pending: row.access_requested_at ? c.pending + (next.access_approved ? -1 : 1) : c.pending,
      }))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy((b) => {
        const n = new Set(b)
        n.delete(row.id)
        return n
      })
    }
  }

  /** Optimism would be wrong here: the row is the record of what the
   *  server thinks, and the whole point of the control is to change that. */
  // A new column starts with the end worth seeing: A first for emails, highest
  // or newest first for everything else.
  const sortUsers = (key: UserSortKey) => {
    setPage(1)
    setUserSort((s) =>
      s.key === key
        ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'email' ? 'asc' : 'desc' })
  }

  const togglePlan = async (row: AdminUserRow) => {
    // free -> pro -> max -> free. Max is granted by hand only.
    const next = row.plan_tier === 'free' ? 'pro' : row.plan_tier === 'pro' ? 'max' : 'free'
    setBusy((b) => new Set(b).add(row.id))
    setError(null)
    try {
      const updated = await setPlan(row.id, next)
      setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, plan_tier: updated.planTier } : r)))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy((b) => {
        const n = new Set(b)
        n.delete(row.id)
        return n
      })
    }
  }

  const openDetail = (id: string) => {
    setSelected(null)
    fetchUserDetail(id)
      .then(setSelected)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  if (authState === 'checking') {
    return <div className="admin-shell" />
  }
  if (authState === 'denied') {
    // Deliberately says nothing about an admin panel, whether one exists here,
    // or who may use it. The API is already owner-gated (requireOwner 403s),
    // so this is presentation only — but a page that advertises itself is a
    // pointer for anyone poking at URLs. Owner signs in via the main app.
    return (
      <div className="admin-shell">
        <h1>404</h1>
        <p className="admin-dim">This page could not be found.</p>
        <a className="admin-btn" href="/">Go to Rabbithole</a>
      </div>
    )
  }

  const pageCount = Math.max(1, Math.ceil(total / 20))

  return (
    <div className="admin-shell">
      <h1>Rabbithole Admin</h1>

      <div className="admin-tabs" role="tablist">
        <button
          role="tab"
          aria-selected={tab === 'users'}
          className={`admin-tab${tab === 'users' ? ' admin-tab-active' : ''}`}
          onClick={() => setTab('users')}
        >
          Users
        </button>
        <button
          role="tab"
          aria-selected={tab === 'signins'}
          className={`admin-tab${tab === 'signins' ? ' admin-tab-active' : ''}`}
          onClick={() => setTab('signins')}
        >
          Sign-ins
        </button>
        <button
          role="tab"
          aria-selected={tab === 'spaces'}
          className={`admin-tab${tab === 'spaces' ? ' admin-tab-active' : ''}`}
          onClick={() => setTab('spaces')}
        >
          Vault concepts
        </button>
        <button
          role="tab"
          aria-selected={tab === 'queue'}
          className={`admin-tab${tab === 'queue' ? ' admin-tab-active' : ''}`}
          onClick={() => setTab('queue')}
        >
          Draft queue
          {(queue?.depth.pending ?? 0) + (queue?.depth.running ?? 0) > 0 && (
            <span className="admin-badge">{queue!.depth.pending + queue!.depth.running}</span>
          )}
        </button>
        <button
          role="tab"
          aria-selected={tab === 'usage'}
          className={`admin-tab${tab === 'usage' ? ' admin-tab-active' : ''}`}
          onClick={() => setTab('usage')}
        >
          Model usage
        </button>
        <button
          role="tab"
          aria-selected={tab === 'completions'}
          className={`admin-tab${tab === 'completions' ? ' admin-tab-active' : ''}`}
          onClick={() => setTab('completions')}
        >
          Completions
          {(completions?.rows.length ?? 0) > 0 && (
            <span className="admin-badge">{completions!.rows.length}</span>
          )}
        </button>
        <button
          role="tab"
          aria-selected={tab === 'instances'}
          className={`admin-tab${tab === 'instances' ? ' admin-tab-active' : ''}`}
          onClick={() => setTab('instances')}
        >
          Cold starts
        </button>
        <button
          role="tab"
          aria-selected={tab === 'funnel'}
          className={`admin-tab${tab === 'funnel' ? ' admin-tab-active' : ''}`}
          onClick={() => setTab('funnel')}
        >
          Funnel
        </button>
        <button
          role="tab"
          aria-selected={tab === 'visitors'}
          className={`admin-tab${tab === 'visitors' ? ' admin-tab-active' : ''}`}
          onClick={() => setTab('visitors')}
        >
          Visitors
        </button>
        <button
          role="tab"
          aria-selected={tab === 'listening'}
          className={`admin-tab${tab === 'listening' ? ' admin-tab-active' : ''}`}
          onClick={() => setTab('listening')}
        >
          Listening
        </button>
        <button
          role="tab"
          aria-selected={tab === 'retention'}
          className={`admin-tab${tab === 'retention' ? ' admin-tab-active' : ''}`}
          onClick={() => setTab('retention')}
        >
          Retention
        </button>
      </div>

      {error && <div className="admin-error">{error}</div>}

      {tab === 'retention' ? (
        <RetentionPanel />
      ) : tab === 'visitors' ? (
        <VisitorsPanel />
      ) : tab === 'listening' ? (
        <ListeningPanel />
      ) : tab === 'funnel' ? (
        <FunnelPanel data={pixels} loading={loading} />
      ) : tab === 'instances' ? (
        <InstancesPanel data={instances} loading={loading} />
      ) : tab === 'completions' ? (
        <CompletionsPanel data={completions} loading={loading} />
      ) : tab === 'queue' ? (
        <QueuePanel
          data={queue}
          loading={loading}
          busy={queueBusy}
          onDrain={() => runQueueAction(drainQueueNow)}
          onRetry={() => runQueueAction(retryFailedJobs)}
        />
      ) : tab === 'usage' ? (
        <>
          <p className="admin-dim">
            Our own measured consumption, computed from logged model calls — not read from
            the provider, which exposes no API for it. Limits are transcribed from the
            console for the free tier. RPM and TPM are rolling windows over the last
            minute. RPD is not a window — Gemini resets it at midnight Pacific, so it
            counts calls since that reset{' '}
            {usage?.quotaResetsInSeconds != null && (
              <>({Math.floor(usage.quotaResetsInSeconds / 3600)}h{' '}
              {Math.floor((usage.quotaResetsInSeconds % 3600) / 60)}m until the next one)</>
            )}.
          </p>
          <div className="admin-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Model</th>
                <th>Requests / min</th>
                <th>Tokens / min</th>
                <th>Requests / day</th>
                <th>All time</th>
                <th>Last call</th>
              </tr>
            </thead>
            <tbody>
              {(usage?.models ?? []).map((m) => (
                <tr key={m.model}>
                  <td>
                    {m.model}
                    {m.model === usage?.activeModel && <span className="admin-badge">active</span>}
                    {!m.limits && <div className="admin-subtle">no limits on record</div>}
                  </td>
                  <td><Meter used={m.rpm} limit={m.limits?.rpm} /></td>
                  <td><Meter used={m.tpm} limit={m.limits?.tpm} /></td>
                  <td><Meter used={m.rpd} limit={m.limits?.rpd} /></td>
                  <td>{m.total}</td>
                  <td>{formatDate(m.last_call)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          {!loading && (usage?.models.length ?? 0) === 0 && (
            <p className="admin-dim">No model calls logged yet.</p>
          )}
          {(usage?.modelChain?.length ?? 0) > 0 && (
            <>
              <div className="admin-label" style={{ marginTop: 22 }}>Fallback chain</div>
              <p className="admin-dim">
                Every call tries these in order and moves on when one refuses — not found,
                out of quota, or overloaded. A refused model is benched for as long as that
                failure tends to last. Benching is per server instance, so this shows the
                instance that answered; "skipped today" counts across all of them.
              </p>
              <div className="admin-scroll">
              <table className="admin-table admin-table-compact">
                <thead>
                  <tr><th>#</th><th>Model</th><th>Status</th><th>Requests / day</th><th>Skipped today</th></tr>
                </thead>
                <tbody>
                  {usage!.modelChain!.map((c, i) => {
                    const today = usage!.models.find((m) => m.model === c.model)?.rpd ?? 0
                    return (
                      <tr key={c.model}>
                        <td>{i + 1}</td>
                        <td>{c.model}</td>
                        <td>
                          {c.benchedUntil ? (
                            <span className="admin-pending-count">benched · back {until(c.benchedUntil)}</span>
                          ) : c.model === usage!.activeModel ? (
                            <span className="admin-badge">active</span>
                          ) : (
                            <span className="admin-subtle">standby</span>
                          )}
                        </td>
                        <td><Meter used={today} limit={c.limits?.rpd} /></td>
                        <td>{c.skippedToday || '—'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              </div>
            </>
          )}
          {usage?.queue && (
            <p className="admin-dim" style={{ marginTop: 14 }}>
              Draft queue: <strong>{usage.queue.pending}</strong> waiting ·{' '}
              <strong>{usage.queue.running}</strong> in flight
              {usage.queue.failed > 0 && (
                <>
                  {' '}· <strong className="admin-pending-count">{usage.queue.failed}</strong> given up on
                </>
              )}
            </p>
          )}
          {(usage?.bySource.length ?? 0) > 0 && (
            <>
              <div className="admin-label" style={{ marginTop: 22 }}>What used it (last 24h)</div>
              <div className="admin-scroll">
              <table className="admin-table admin-table-compact">
                <thead><tr><th>Source</th><th>Calls</th></tr></thead>
                <tbody>
                  {usage!.bySource.map((s) => (
                    <tr key={s.source}><td>{s.source}</td><td>{s.calls}</td></tr>
                  ))}
                </tbody>
              </table>
              </div>
            </>
          )}
        </>
      ) : tab === 'spaces' ? (
        <>
          <p className="admin-dim">
            One row per space in a user's vault. A user with none has signed up but never
            generated anything. Reuse corpus: <strong>{library.spaces}</strong> space
            {library.spaces === 1 ? '' : 's'}, <strong>{library.notes}</strong> notes.
          </p>
          <p className="admin-dim">
            Demo page (<code>/demo</code>, no sign-in): <strong>{demo.visits}</strong> visit
            {demo.visits === 1 ? '' : 's'}
            {demo.last_visit ? <> · last {formatDate(demo.last_visit)}</> : null}
          </p>
          <div className="admin-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Live vault</th>
                <th>Notes</th>
                <th>Vault created</th>
                <th>First seen</th>
                <th>Last updated</th>
              </tr>
            </thead>
            <tbody>
              {spaces.map((r, i) => (
                <tr key={`${r.user_id}:${r.space ?? i}`} onClick={() => openDetail(r.user_id)} className="admin-row">
                  <td>
                    {r.email}
                    {r.role === 'owner' && <span className="admin-badge">owner</span>}
                    {!r.access_approved && r.role !== 'owner' && (
                      <div className="admin-subtle">not approved</div>
                    )}
                  </td>
                  <td>
                    {r.space ? (
                      r.space
                    ) : (
                      <span className="admin-pill admin-pill-unknown">no vault yet</span>
                    )}
                  </td>
                  <td>{r.space ? r.note_count : '—'}</td>
                  <td>{formatDate(r.vault_created)}</td>
                  <td title="Oldest surviving note timestamp — notes have no creation date, so editing every note moves this forward.">
                    {formatDate(r.first_seen)}
                  </td>
                  <td>{formatDate(r.last_updated)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          {!loading && spaces.length === 0 && <p className="admin-dim">No users yet.</p>}
        </>
      ) : tab === 'signins' ? (
        <>
          <p className="admin-dim">
            {total} account{total === 1 ? '' : 's'} have signed in ·{' '}
            <strong>{counts.verified}</strong> verified
            {counts.unverified > 0 && <> · <strong>{counts.unverified}</strong> not verified</>}
            {counts.unknown > 0 && <> · <strong>{counts.unknown}</strong> unknown</>}
          </p>
          <p className="admin-dim">
            <strong>{counts.approved}</strong> with access
            {counts.pending > 0 && (
              <> · <strong className="admin-pending-count">{counts.pending}</strong> waiting on you</>
            )}
          </p>
          <div className="admin-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Email</th>
                <th>Email verified</th>
                <th>Access</th>
                <th></th>
                <th>Sign-ins</th>
                <th>Last login</th>
              </tr>
            </thead>
            <tbody>
              {signins.map((u) => (
                <tr key={u.id} onClick={() => openDetail(u.id)} className="admin-row">
                  <td>
                    {u.email}
                    {u.role === 'owner' && <span className="admin-badge">owner</span>}
                    {u.display_name && <div className="admin-subtle">{u.display_name}</div>}
                    {/* Approving starts building this, so it belongs next to
                        the button that does it, not on another screen. */}
                    {!u.access_approved && u.requested_topic && (
                      <div className="admin-subtle">wants: {u.requested_topic}</div>
                    )}
                  </td>
                  <td><VerifiedCell value={u.email_verified} /></td>
                  <td><AccessCell row={u} /></td>
                  <td>
                    {u.role === 'owner' ? (
                      <span className="admin-subtle">always</span>
                    ) : (
                      <button
                        className={`admin-btn admin-btn-sm${u.access_approved ? '' : ' admin-btn-primary'}`}
                        disabled={busy.has(u.id)}
                        /* The row opens a detail overlay; without this the
                           click would do both. */
                        onClick={(e) => { e.stopPropagation(); void toggleApproval(u) }}
                      >
                        {busy.has(u.id) ? '…' : u.access_approved ? 'Revoke' : 'Verify'}
                      </button>
                    )}
                  </td>
                  <td>{u.login_count}</td>
                  <td>{formatDate(u.last_login_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          {!loading && signins.length === 0 && <p className="admin-dim">No sign-ins recorded yet.</p>}
        </>
      ) : (
      <>
      <p className="admin-dim">{total} user{total === 1 ? '' : 's'}</p>
      <div className="admin-scroll">
      <table className="admin-table">
        <thead>
          <tr>
            {USER_COLUMNS.map(({ key, label }) => {
              const dir = userSort.key === key ? userSort.dir : null
              return (
                <th key={key} aria-sort={dir ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button className={'admin-sort' + (dir ? ' is-active' : '')} onClick={() => sortUsers(key)}>
                    {label}
                    <span className="admin-sort-arrow" aria-hidden="true">{dir === 'asc' ? '▲' : '▼'}</span>
                  </button>
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((u) => (
            <tr key={u.id} onClick={() => openDetail(u.id)} className="admin-row">
              <td>{u.email}{u.role === 'owner' && <span className="admin-badge">owner</span>}</td>
              {/* Stops the row click from opening the detail panel behind
                  the toggle — the two are different intentions. */}
              <td onClick={(e) => e.stopPropagation()}>
                <button
                  className={'admin-plan' + (u.plan_tier === 'pro' ? ' is-pro' : u.plan_tier === 'max' ? ' is-max' : '')}
                  disabled={busy.has(u.id)}
                  title={u.plan_tier === 'free' ? 'Switch to pro' : u.plan_tier === 'pro' ? 'Switch to max' : 'Switch to free'}
                  onClick={() => void togglePlan(u)}
                >
                  {u.plan_tier}
                </button>
              </td>
              <td>{u.note_count}</td>
              {/* Out of topics, not out of notes: note_count includes Next
                  Up, _config and templates, which nobody completes, so that
                  denominator would understate every user. */}
              <td>
                {u.reviewed_count}
                {u.topic_count > 0 && (
                  <span className="admin-subtle"> / {u.topic_count}</span>
                )}
              </td>
              <td>{formatBytes(u.storage_bytes)}</td>
              <td>{u.llm_calls_this_month}</td>
              <td>{formatDate(u.created_at)}</td>
              <td>{formatDate(u.last_login_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      </>
      )}
      {loading && <p className="admin-dim">Loading…</p>}

      {/* /spaces returns every row at once — it is one row per space, not per
          note, so it stays small. Showing a pager there would imply pages
          that do not exist. */}
      {tab !== 'spaces' && tab !== 'queue' && tab !== 'completions' && tab !== 'funnel' && (
        <div className="admin-pager">
          <button className="admin-btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</button>
          <span className="admin-dim">Page {page} / {pageCount}</span>
          <button className="admin-btn" disabled={page >= pageCount} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      )}

      {selected && (
        <div className="admin-overlay" onClick={() => setSelected(null)}>
          <div className="admin-panel" onClick={(e) => e.stopPropagation()}>
            <div className="admin-panel-head">
              <strong>{selected.user.email}</strong>
              <button className="admin-btn" onClick={() => setSelected(null)}>Close</button>
            </div>
            <p className="admin-dim">
              Role: {selected.user.role} · Plan: {selected.user.planTier}
              {selected.subscription && ` (${selected.subscription.status})`}
            </p>
            <p className="admin-dim">Joined {formatDate(selected.user.createdAt)} · Last login {formatDate(selected.user.lastLoginAt)}</p>
            <div className="admin-label">Recent activity</div>
            {selected.recentEvents.length === 0 ? (
              <p className="admin-dim">No activity yet.</p>
            ) : (
              <div className="admin-scroll">
              <table className="admin-table admin-table-compact">
                <thead>
                  <tr><th>Event</th><th>Provider</th><th>Model</th><th>Tokens</th><th>Latency</th><th>When</th></tr>
                </thead>
                <tbody>
                  {selected.recentEvents.map((e) => (
                    <tr key={e.id}>
                      <td>{e.event_type}</td>
                      <td>{e.provider ?? '—'}</td>
                      <td>{e.model ?? '—'}</td>
                      <td>{e.input_tokens != null ? `${e.input_tokens}→${e.output_tokens ?? '?'}` : '—'}</td>
                      <td>{e.latency_ms != null ? `${e.latency_ms}ms` : '—'}</td>
                      <td>{formatDate(e.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
