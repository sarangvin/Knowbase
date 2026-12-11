// Where a visit to the homepage ended: the furthest section they reached, and
// whether they left from there or carried on into the app.
//
// One counter at the end of the visit rather than one per section. It says
// the same thing (everyone who left further down also passed the sections
// above), a quick scroll does not run into the endpoint's per-minute limit,
// and it is one request instead of eight.
import { useEffect } from 'react'
import { pixel } from '../../pixel'

/** Top to bottom, as on the page. Landing.tsx puts these in data-home, and
 *  the admin Funnel reads the counters back in this order. */
export const HOME_SECTIONS = ['hero', 'how', 'recall', 'streak', 'dig', 'compare', 'faq', 'end'] as const

export type HomeSection = (typeof HOME_SECTIONS)[number]

// Per page load, like landing_view, so the two can be compared.
let deepest = 0
let ended = false

function end(how: 'left' | 'went'): void {
  if (ended) return
  ended = true
  pixel(`home_${how}_${HOME_SECTIONS[deepest]}`)
}

/** They pressed something that takes them into the app: not a drop-off. */
export function homeWentOn(): void {
  end('went')
}

const pressed = new Set<string>()

/** A press on something that stays on the page, counted once per visit. */
export function homePressed(name: 'home_start_empty' | 'home_try_cards' | 'home_try_highlight' | 'home_faq_open'): void {
  if (pressed.has(name)) return
  pressed.add(name)
  pixel(name)
}

export function useHomeVisit(root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current
    if (!el) return
    let frame = 0
    const measure = () => {
      frame = 0
      const view = el.getBoundingClientRect()
      const mid = view.top + view.height / 2
      // The last section can be too short to ever get to the middle.
      const atBottom = el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 8
      el.querySelectorAll<HTMLElement>('[data-home]').forEach((s) => {
        const i = HOME_SECTIONS.indexOf(s.dataset.home as HomeSection)
        if (i > deepest && (atBottom || s.getBoundingClientRect().top < mid)) deepest = i
      })
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    // Hidden, not unload: on a phone, switching away is often the last thing
    // a page hears about. Someone who comes back later is still counted once.
    const onHide = () => {
      if (document.visibilityState === 'hidden') end('left')
    }
    const onPageHide = () => end('left')
    el.addEventListener('scroll', onScroll, { passive: true })
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      el.removeEventListener('scroll', onScroll)
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', onPageHide)
      cancelAnimationFrame(frame)
    }
  }, [root])
}
