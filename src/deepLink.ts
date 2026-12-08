// `/?note=<path>&from=email_next` — the links in the onboarding emails.
//
// Read once at boot and kept in sessionStorage, because a reader who is
// signed out goes through Google first and comes back to a bare `/`. The
// note is opened as soon as their own vault is loaded and has it.
import { pixel } from './pixel'
import { useVault } from './vault/vaultStore'

const KEY = 'rabbithole.deepLink'

export function captureDeepLink(): void {
  try {
    const q = new URLSearchParams(location.search)
    const note = q.get('note')
    const from = q.get('from')
    if (from === 'email_ready') pixel('email_click_ready')
    if (from === 'email_next') pixel('email_click_next')
    if (note) sessionStorage.setItem(KEY, note)
    // `read` stays in the address bar: the preview is a page of its own, so
    // Back returns to wherever they came from (the homepage, usually) and a
    // reload of a bare `/` is the homepage. Keeping it in sessionStorage
    // instead used to lock the tab on the preview until it was closed.
    if (note || from) {
      q.delete('note')
      q.delete('from')
      const rest = q.toString()
      history.replaceState(history.state, '', location.pathname + (rest ? `?${rest}` : ''))
    }
  } catch {
    // Storage blocked: the link still opens the app, just not that note.
  }
}

/** Open the captured note if the loaded vault has it. True if it did. */
export function openDeepLink(): boolean {
  let path: string | null = null
  try {
    path = sessionStorage.getItem(KEY)
  } catch {
    return false
  }
  if (!path) return false
  const { getNote, openView } = useVault.getState()
  if (!getNote(path)) return false
  sessionStorage.removeItem(KEY)
  openView({ kind: 'note', path })
  return true
}

/** `/?read=<Collection>`: a library collection to preview signed out. */
export function readLink(): string | null {
  return new URLSearchParams(location.search).get('read')
}

export function clearReadLink(): void {
  const q = new URLSearchParams(location.search)
  if (!q.has('read')) return
  q.delete('read')
  const rest = q.toString()
  history.replaceState(history.state, '', location.pathname + (rest ? `?${rest}` : ''))
}

const PREVIEWED_KEY = 'rabbithole.previewed'

/** The notes read without an account, by collection, so signing in keeps the
 *  place: they are marked read in the new copy and it opens on the next one.
 *  localStorage, so it survives the trip through Google and a visit the
 *  next day. */
export function markPreviewed(space: string, titles: string[]): void {
  try {
    localStorage.setItem(PREVIEWED_KEY, JSON.stringify({ space, titles, at: Date.now() }))
  } catch {
    // they may see one twice; nothing worse
  }
}

export function previewedTitles(space?: string): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PREVIEWED_KEY) ?? 'null') as { space?: string; titles?: unknown } | null
    if (!raw || !Array.isArray(raw.titles)) return []
    if (space && raw.space !== space) return []
    return raw.titles.filter((t): t is string => typeof t === 'string')
  } catch {
    return []
  }
}

export function clearPreviewed(): void {
  try {
    localStorage.removeItem(PREVIEWED_KEY)
  } catch {
    // nothing to clear
  }
}
