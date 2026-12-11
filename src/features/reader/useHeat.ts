import { useEffect, useState } from 'react'
import { useHighlight } from '../highlight/highlightStore'
import type { Heat } from './remarkHeat'

/** The heatmap for a topic note (backend/src/notes/highlight.ts, heatFor). */
export function useHeat(path: string, enabled: boolean): Heat[] | undefined {
  const count = useHighlight((s) => s.count)
  const [got, setGot] = useState<{ path: string; heat: Heat[] }>()
  useEffect(() => {
    if (!enabled) return
    let alive = true
    fetch(`/api/notes/heat?path=${encodeURIComponent(path)}`, { credentials: 'include' })
      .then((r) => (r.ok ? (r.json() as Promise<{ heat: Heat[] }>) : null))
      .then((d) => alive && d && setGot({ path, heat: d.heat }))
      // The note reads fine without its colours.
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [path, enabled, count])
  return enabled && got?.path === path ? got.heat : undefined
}
