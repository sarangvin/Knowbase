// Opening a note that has never been looked at for a picture asks the server
// to find one (backend/src/notes/picture.ts, which has the limits). The server
// stores it in the note, so this happens once per note; the checks here only
// save a request the server would turn down.
//
// Then the same for the note Next Up would open after it, so its picture is
// there by the time they have read this one.
import { useEffect } from 'react'
import type { RefObject } from 'react'
import { useVault } from '../../vault/vaultStore'
import { RemoteVaultSource } from '../../vault/remoteSource'
import { computeNextUp, spaceOfPath } from '../automated-graph/engine'

/** Long enough that flicking past a note does not spend a search on it. */
export const DWELL_MS = 1500

/** Asked for during this visit. */
const asked = new Set<string>()

const BLOCKS = 'p, li, h2, h3, blockquote, table, pre'

/** Keep the line being read where it is while a picture is put in above it.
 *  Chrome does this itself; Safari does not. Found again by its text, because
 *  the elements are not the same ones after the note is drawn again. */
export function holdPlace(scroller: HTMLElement): () => void {
  const top = scroller.getBoundingClientRect().top
  const line = [...scroller.querySelectorAll(BLOCKS)].find((e) => e.getBoundingClientRect().bottom > top)
  if (!line || scroller.scrollTop === 0) return () => {}
  const text = line.textContent
  const was = line.getBoundingClientRect().top
  return () => {
    const now = [...scroller.querySelectorAll(BLOCKS)].find((e) => e.textContent === text)
    if (now) scroller.scrollTop += now.getBoundingClientRect().top - was
  }
}

const HAS_IMAGE = /^!\[[^\n]*\]\(https:\/\/(upload|thumb)\.wikimedia\.org\//m

/** Never looked at: no picture, and no record of there being none. */
export function unpictured(raw: string, frontmatter: Record<string, unknown>): boolean {
  return !frontmatter.pending && !frontmatter.image_checked && !HAS_IMAGE.test(raw)
}

/** The topic Next Up would open after this one. Worked out here because the
 *  finish control only does so on a phone, where the next note shows under
 *  the one being swiped. */
export function nextAfter(path: string): string | undefined {
  const { index } = useVault.getState()
  const space = spaceOfPath(path)
  if (!index || !space) return undefined
  return computeNextUp(index, space).ranked.find((t) => t.path !== path && !t.pending)?.path
}

const isTopic = (path: string) => /^Automated Graph\/[^/]+\/Topics\//.test(path)

async function ask(path: string, scroller: HTMLElement | null): Promise<void> {
  const { source, getNote, refreshNote } = useVault.getState()
  const note = getNote(path)
  if (!note || asked.has(path) || !unpictured(note.raw, note.frontmatter)) return
  asked.add(path)
  try {
    const res = await fetch('/api/notes/image', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    })
    const { changed } = (await res.json()) as { changed?: boolean }
    // They may have left for another vault while this was looking.
    if (useVault.getState().source !== source) return
    if (!changed) {
      // Asked for ahead of time and not found: worth one more try when they
      // do open it. The open note waits for another visit.
      if (useVault.getState().activeNote()?.path !== path) asked.delete(path)
      return
    }
    const restore = scroller && useVault.getState().activeNote()?.path === path ? holdPlace(scroller) : null
    await refreshNote(path)
    if (restore) requestAnimationFrame(restore)
  } catch {
    // The note is whole without it.
  }
}

export function useNotePicture(
  path: string | undefined,
  reading: boolean,
  scrollRef: RefObject<HTMLElement | null>,
) {
  const own = useVault((s) => !!s.user && s.source instanceof RemoteVaultSource && s.source.mode === 'personal')
  useEffect(() => {
    if (!own || !reading || !path || !isTopic(path)) return
    let left = false
    const timer = setTimeout(async () => {
      // One at a time, the note being read first.
      await ask(path, scrollRef.current)
      const next = left ? undefined : nextAfter(path)
      if (next) await ask(next, scrollRef.current)
    }, DWELL_MS)
    return () => {
      left = true
      clearTimeout(timer)
    }
  }, [own, reading, path, scrollRef])
}
