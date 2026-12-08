// The homepage's hero picture: a night meadow with the rabbit hole in it, and
// one real note standing on the hill.
//
// Built to a few rules (from the homepage rework, Dec 2026):
//   - Depth in three planes: far (sky, moon, hills), mid (the hill with the
//     burrow, the note standing on it), close (grass that overlaps the rest).
//     The sky moves at its own speed as the page scrolls; the hill and the
//     grass on it move together, so the ground never comes apart.
//   - One light source. The moon is up and to the right, so every rim light
//     is on the right and every shadow falls down and to the left, the note's
//     included.
//   - Something to stand on: the note sits on the ground and casts a shadow
//     on it, instead of floating in a gradient.
//   - One product detail, not a dashboard: a single note, the thing you get.
import { useEffect, useRef, type RefObject } from 'react'
import type { Showcase } from './showcase'

/** Scroll parallax: each [data-depth] layer moves by scrollTop × depth. */
function useParallax(scene: RefObject<HTMLDivElement | null>, scroller: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = scroller.current
    const el = scene.current
    if (!root || !el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const layers = [...el.querySelectorAll<HTMLElement>('[data-depth]')].map((l) => ({ l, d: Number(l.dataset.depth) }))
    // The same test as the CSS that frames the scene for phones.
    const narrow = window.matchMedia('(max-width: 899px)')
    let frame = 0
    const paint = () => {
      frame = 0
      // Gentler on phones, where the scene is only a few hundred pixels tall.
      const k = narrow.matches ? 0.35 : 1
      const y = Math.min(root.scrollTop, 900) * k
      for (const { l, d } of layers) l.style.transform = `translate3d(0, ${(y * d).toFixed(1)}px, 0)`
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(paint)
    }
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      root.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    }
  }, [scene, scroller])
}

/** A few dozen stars, placed the same way on every visit. */
const STARS = Array.from({ length: 46 }, (_, i) => {
  const x = (i * 97.13) % 100
  const y = (i * 53.71) % 58
  const r = i % 7 === 0 ? 1.6 : i % 3 === 0 ? 1.1 : 0.7
  return { x, y, r, delay: (i % 9) * 0.6 }
})

/** Grass blades along the front edge, in clumps, leaning a little either way. */
const BLADES = Array.from({ length: 90 }, (_, i) => {
  const clump = Math.floor(i / 6)
  const x = ((clump * 167) % 1440) + (i % 6) * 9 - 22
  const h = 26 + ((i * 37) % 44)
  const lean = ((i * 29) % 21) - 10
  const base = 712
  return `M${x - 3} ${base} Q ${x + lean * 0.4} ${base - h * 0.6} ${x + lean} ${base - h} Q ${x + lean * 0.3 + 2} ${base - h * 0.55} ${x + 4} ${base} Z`
})

export function HeroScene({ s, scroller }: { s: Showcase; scroller: RefObject<HTMLElement | null> }) {
  const scene = useRef<HTMLDivElement>(null)
  useParallax(scene, scroller)

  return (
    <div className="hs" ref={scene} aria-hidden="true">
      {/* far: sky, stars, moon, distant hills */}
      <div className="hs-layer hs-far" data-depth="0.35">
        <svg viewBox="0 0 1440 760" preserveAspectRatio="xMidYMax slice">
          <defs>
            <radialGradient id="hs-moonglow" cx="0.5" cy="0.5" r="0.5">
              <stop offset="0" stopColor="#f7a06a" stopOpacity="0.14" />
              <stop offset="1" stopColor="#f7a06a" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="hs-farhill" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#1f2b18" />
              <stop offset="1" stopColor="#2a3d20" />
            </linearGradient>
          </defs>
          {STARS.map((st, i) => (
            <circle
              key={i}
              className="hs-star"
              cx={`${st.x}%`}
              cy={`${st.y}%`}
              r={st.r}
              style={{ animationDelay: `${st.delay}s` }}
            />
          ))}
          <circle cx="1180" cy="150" r="150" fill="url(#hs-moonglow)" />
          <circle cx="1180" cy="150" r="46" fill="#fbeadf" />
          <circle cx="1166" cy="140" r="9" fill="#eed6c6" />
          <circle cx="1194" cy="166" r="6" fill="#eed6c6" />
          <path d="M0 520 C 220 440 380 470 560 500 C 760 535 900 430 1120 450 C 1260 462 1360 500 1440 490 L1440 760 L0 760 Z" fill="url(#hs-farhill)" />
        </svg>
      </div>

      {/* mid: the hill with the burrow, the rabbit, and the note standing on it */}
      <div className="hs-layer hs-mid" data-depth="0.15">
        <svg viewBox="0 0 1440 760" preserveAspectRatio="xMidYMax slice">
          <defs>
            <linearGradient id="hs-hill" x1="0" y1="0" x2="1" y2="0.4">
              <stop offset="0" stopColor="#24361b" />
              <stop offset="1" stopColor="#3b5528" />
            </linearGradient>
            <radialGradient id="hs-hole" cx="0.5" cy="0.35" r="0.6">
              <stop offset="0" stopColor="#0c0907" />
              <stop offset="1" stopColor="#1a1411" />
            </radialGradient>
          </defs>
          <path d="M-20 620 C 200 560 420 540 640 560 C 880 582 1080 540 1460 600 L1460 760 L-20 760 Z" fill="url(#hs-hill)" />
          {/* moonlit rim along the hill's top edge, right side brighter */}
          <path d="M640 560 C 880 582 1080 540 1460 600" fill="none" stroke="#9aab45" strokeOpacity="0.55" strokeWidth="2" />
          {/* the burrow */}
          <ellipse cx="650" cy="596" rx="92" ry="24" fill="url(#hs-hole)" />
          <path d="M560 598 C 584 578 716 578 742 598" fill="none" stroke="#5b4a3f" strokeWidth="3" strokeLinecap="round" />
          {/* the rabbit at its edge, looking up at the moon: shadow falls left */}
          <g className="hs-rabbit" transform="translate(780 604)">
            <ellipse cx="-30" cy="2" rx="52" ry="7" fill="#000" opacity="0.45" />
            <ellipse cx="0" cy="-26" rx="30" ry="27" fill="#1d1816" />
            <ellipse cx="22" cy="-58" rx="17" ry="15" fill="#1d1816" />
            <ellipse cx="-28" cy="-14" rx="9" ry="8" fill="#1d1816" />
            <g className="hs-ears">
              <ellipse cx="18" cy="-92" rx="5.5" ry="24" fill="#1d1816" transform="rotate(-8 18 -70)" />
              <ellipse cx="29" cy="-90" rx="5.5" ry="23" fill="#1d1816" transform="rotate(14 29 -70)" />
              <path d="M33 -110 C 37 -100 37 -82 34 -70" fill="none" stroke="#fbeadf" strokeOpacity="0.6" strokeWidth="1.6" strokeLinecap="round" />
            </g>
            {/* moonlight on the right-hand edges */}
            <path d="M30 -48 C 38 -54 40 -64 34 -70" fill="none" stroke="#fbeadf" strokeOpacity="0.55" strokeWidth="1.8" strokeLinecap="round" />
            <path d="M22 -40 C 32 -30 32 -12 22 -1" fill="none" stroke="#fbeadf" strokeOpacity="0.5" strokeWidth="2" strokeLinecap="round" />
            <circle cx="30" cy="-61" r="2" fill="#fbeadf" />
          </g>
        </svg>
      </div>

      {/* close: grass that overlaps everything behind it */}
      <div className="hs-layer hs-close" data-depth="0.15">
        <svg viewBox="0 0 1440 760" preserveAspectRatio="xMidYMax slice">
          <path d="M-20 760 L -20 712 C 300 700 600 718 900 708 C 1100 702 1300 712 1460 706 L1460 760 Z" fill="#162211" />
          {BLADES.map((b, i) => (
            <path key={i} d={b} fill="#162211" />
          ))}
        </svg>
      </div>

      {/* the note, standing on the hill (in front of mid, behind close) */}
      <div className="hs-note-wrap" data-depth="0.15">
        <div className="hs-note">
          <div className="hs-note-eyebrow">{s.collection} · 4 min read</div>
          <div className="hs-note-title">{s.note.title}</div>
          <p>{s.note.body}</p>
          <div className="hs-note-next">
            <span>Up next</span> {s.path[3]}
          </div>
        </div>
        <div className="hs-note-shadow" />
      </div>
    </div>
  )
}
