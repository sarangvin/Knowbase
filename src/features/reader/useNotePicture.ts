// Opening a note that has never been looked at for a picture asks the server
// to find one (backend/src/notes/picture.ts, which has the limits). The server
// stores it in the note, so this happens once per note; the checks here only
// save a request the server would turn down.
import { useEffect } from 'react'
import type { RefObject } from 'react'
import { useVault } from '../../vault/vaultStore'
import { RemoteVaultSource } from '../../vault/remoteSource'
import type { Note } from '../../vault/types'

/** Long enough that flicking past a note does not spend a search on it. */
export const DWELL_MS = 1500

/** Asked for during this visit, so a failed search waits for the next one. */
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

export function useNotePicture(note: Note | undefined, reading: boolean, scrollRef: RefObject<HTMLElement | null>) {
  const own = useVault((s) => !!s.user && s.source instanceof RemoteVaultSource && s.source.mode === 'personal')
  const path = note?.path
  const wanted =
    own &&
    reading &&
    !!note &&
    /^Automated Graph\/[^/]+\/Topics\//.test(note.path) &&
    unpictured(note.raw, note.frontmatter)

  useEffect(() => {
    if (!wanted || !path || asked.has(path)) return
    const timer = setTimeout(async () => {
      asked.add(path)
      const source = useVault.getState().source
      try {
        const res = await fetch('/api/notes/image', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path }),
        })
        const { changed } = (await res.json()) as { changed?: boolean }
        // They may have left for another vault while this was looking.
        if (!changed || useVault.getState().source !== source) return
        const el = scrollRef.current
        const restore = el && useVault.getState().activeNote()?.path === path ? holdPlace(el) : null
        await useVault.getState().refreshNote(path)
        if (restore) requestAnimationFrame(restore)
      } catch {
        // The note is whole without it.
      }
    }, DWELL_MS)
    return () => clearTimeout(timer)
  }, [wanted, path, scrollRef])
}
