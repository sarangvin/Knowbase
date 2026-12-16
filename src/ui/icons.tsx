// Lightweight inline SVG icons (lucide-style, 24px grid, currentColor stroke).
// Shared across all feature panels — import from here rather than adding an icon dep.
import type { SVGProps } from 'react'

type P = SVGProps<SVGSVGElement>
const base = (props: P) => ({
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  ...props,
})

export const ChevronRight = (p: P) => (
  <svg {...base(p)}><path d="m9 18 6-6-6-6" /></svg>
)
export const FileText = (p: P) => (
  <svg {...base(p)}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <path d="M14 2v6h6M9 13h6M9 17h4" />
  </svg>
)
export const Sound = (p: P) => (
  <svg {...base(p)}>
    <path d="M11 5 6 9H3v6h3l5 4z" />
    <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
  </svg>
)
export const Pause = (p: P) => (
  <svg {...base(p)} fill="currentColor" stroke="none"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
)
export const Hash = (p: P) => (
  <svg {...base(p)}><path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18" /></svg>
)
export const Search = (p: P) => (
  <svg {...base(p)}><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
)
export const Highlighter = (p: P) => (
  <svg {...base(p)}>
    <path d="m9 11-6 6v3h9l3-3" />
    <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
  </svg>
)
export const Menu = (p: P) => (
  <svg {...base(p)}><path d="M4 6h16M4 12h16M4 18h16" /></svg>
)
export const PanelLeft = (p: P) => (
  <svg {...base(p)}><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18" /></svg>
)
export const PanelRight = (p: P) => (
  <svg {...base(p)}><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M15 3v18" /></svg>
)
export const ArrowLeft = (p: P) => (
  <svg {...base(p)}><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
)
export const ArrowRight = (p: P) => (
  <svg {...base(p)}><path d="M5 12h14M12 5l7 7-7 7" /></svg>
)
export const Network = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="5" r="2.5" /><circle cx="5" cy="19" r="2.5" /><circle cx="19" cy="19" r="2.5" />
    <path d="M11 7 6.5 17M13 7l4.5 10M7.5 19h9" />
  </svg>
)
export const LinkIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" />
    <path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" />
  </svg>
)
export const List = (p: P) => (
  <svg {...base(p)}><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg>
)
export const X = (p: P) => (
  <svg {...base(p)}><path d="M18 6 6 18M6 6l12 12" /></svg>
)
export const Plus = (p: P) => (
  <svg {...base(p)}><path d="M12 5v14M5 12h14" /></svg>
)
export const Pencil = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
)
export const Layers = (p: P) => (
  <svg {...base(p)}>
    <path d="m12 2 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" />
  </svg>
)
/** Outline, and the filled twin below. A bookmark that only changes colour
 *  is hard to read at 16px against a dark card; the shape carries it. */
export const Bookmark = (p: P) => (
  <svg {...base(p)}>
    <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
  </svg>
)
export const BookmarkFilled = (p: P) => (
  <svg {...base(p)} fill="currentColor">
    <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
  </svg>
)
export const MoreVertical = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="5" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="12" cy="19" r="1.2" />
  </svg>
)
export const Archive = (p: P) => (
  <svg {...base(p)}>
    <path d="M3 4h18v4H3z" /><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" /><path d="M10 12h4" />
  </svg>
)
export const HelpCircle = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="9" /><path d="M9.2 9.2a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4" /><path d="M12 17.5h.01" />
  </svg>
)
export const Settings = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 9 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 9a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z" />
  </svg>
)
export const User = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" />
  </svg>
)
export const Trash = (p: P) => (
  <svg {...base(p)}>
    <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" />
  </svg>
)
export const LogOut = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" />
  </svg>
)
export const Envelope = (p: P) => (
  <svg {...base(p)}>
    <rect x="2" y="4" width="20" height="16" rx="2" /><path d="m2 7 10 6 10-6" />
  </svg>
)
export const Check = (p: P) => (
  <svg {...base(p)}><path d="m20 6-11 11-5-5" /></svg>
)
export const Eye = (p: P) => (
  <svg {...base(p)}><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></svg>
)
export const Folder = (p: P) => (
  <svg {...base(p)}><path d="M4 20a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2Z" /></svg>
)
export const FolderOpen = (p: P) => (
  <svg {...base(p)}><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2" /></svg>
)
export const Command = (p: P) => (
  <svg {...base(p)}><path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3" /></svg>
)
export const Save = (p: P) => (
  <svg {...base(p)}>
    <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
    <path d="M17 21v-8H7v8M7 3v5h8" />
  </svg>
)
export const RotateCw = (p: P) => (
  <svg {...base(p)}><path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" /></svg>
)
export const Home = (p: P) => (
  <svg {...base(p)}><path d="M3 9.5 12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z" /></svg>
)
export const Sparkles = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3l1.9 4.6L18.5 9.5 13.9 11.4 12 16l-1.9-4.6L5.5 9.5l4.6-1.9Z" />
    <path d="M19 14l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8Z" />
  </svg>
)
export const Cloud = (p: P) => (
  <svg {...base(p)}><path d="M17.5 19a4.5 4.5 0 0 0 0-9h-1.1a7 7 0 1 0-12.53 5.63" /><path d="M4 19h13.5" /></svg>
)

export const GraduationCap = (p: P) => (
  <svg {...base(p)}>
    <path d="M22 10 12 5 2 10l10 5 10-5Z" /><path d="M6 12v5c0 1 2.5 3 6 3s6-2 6-3v-5" />
  </svg>
)

/* ── Rabbit-hole set ────────────────────────────────────────────────────────
   Hand-drawn on the same 24px grid as everything above. The rabbit has to
   survive being rendered at 16px in the nav bar, which is why it is ears +
   head + a nose dash and nothing else: eyes and whiskers turn to mush at that
   size and only make the silhouette harder to read. ───────────────────────── */

export const Rabbit = (p: P) => (
  <svg {...base(p)}>
    <ellipse cx="8.8" cy="7.4" rx="2" ry="4.8" transform="rotate(-15 8.8 7.4)" />
    <ellipse cx="15.2" cy="7.4" rx="2" ry="4.8" transform="rotate(15 15.2 7.4)" />
    <circle cx="12" cy="16" r="5" />
    <path d="M10.6 16.2h2.8" />
  </svg>
)

/* Filled companion to <Rabbit>, for logo-sized marks where an outline at
   34px+ looks thin and unconfident. */
export const RabbitSolid = (p: P) => (
  <svg {...base(p)} fill="currentColor" stroke="none">
    <ellipse cx="8.8" cy="7.4" rx="2" ry="4.8" transform="rotate(-15 8.8 7.4)" />
    <ellipse cx="15.2" cy="7.4" rx="2" ry="4.8" transform="rotate(15 15.2 7.4)" />
    <circle cx="12" cy="16" r="5" />
  </svg>
)

export const Carrot = (p: P) => (
  <svg {...base(p)}>
    {/* Upright and only slightly tilted. Drawn on the diagonal — the way most
        carrot glyphs are — the body and its leaves kept crossing each other
        and the whole thing read as an arrow at 16px.

        Widened from an 8.8-unit body, which made it the runt of the bottom
        nav: measured ink of 12.5x17.8 against 18x16 for Folder and 18x20
        for Layers, about two thirds their area. Same stroke weight and the
        same tilt, just a carrot that fills its box — 15.5x19.7 now, which
        sits between Folder and Layers rather than under both. */}
    <g transform="rotate(-14 12 13)">
      <path d="M6.2 9.6h11.6L12 21.2z" />
      <path d="M12 9.6V3.8M12 9.6 7.9 5M12 9.6 16.1 5" />
    </g>
  </svg>
)

/* A hole seen at an angle: three rings receding, the innermost closed. Used
   for "down a level" / the burrow itself. */
export const Burrow = (p: P) => (
  <svg {...base(p)}>
    <ellipse cx="12" cy="13" rx="9" ry="5.5" />
    <ellipse cx="12" cy="14" rx="5.5" ry="3.3" />
    <ellipse cx="12" cy="15" rx="2" ry="1.2" />
  </svg>
)

/* NOTE: index.css carries a filled copy of this path as a mask data-URI for
   the empty-state watermark. Change one, change the other. */
export const Paw = (p: P) => (
  <svg {...base(p)}>
    <ellipse cx="6.6" cy="10.2" rx="1.8" ry="2.4" transform="rotate(-24 6.6 10.2)" />
    <ellipse cx="10" cy="6.9" rx="1.8" ry="2.4" transform="rotate(-8 10 6.9)" />
    <ellipse cx="14" cy="6.9" rx="1.8" ry="2.4" transform="rotate(8 14 6.9)" />
    <ellipse cx="17.4" cy="10.2" rx="1.8" ry="2.4" transform="rotate(24 17.4 10.2)" />
    <path d="M12 12.5c3.3 0 5.5 2.2 5.5 4.6 0 2-1.6 3.4-3.4 3.4-1 0-1.5-.4-2.1-.4s-1.1.4-2.1.4c-1.8 0-3.4-1.4-3.4-3.4 0-2.4 2.2-4.6 5.5-4.6Z" />
  </svg>
)
export const Flame = (p: P) => (
  <svg {...base(p)}><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z" /></svg>
)
export const Snowflake = (p: P) => (
  <svg {...base(p)}><path d="M12 2v20M2 12h20M4.93 4.93l14.14 14.14M19.07 4.93 4.93 19.07" /><path d="m9 4 3 3 3-3M9 20l3-3 3 3M4 9l3 3-3 3M20 9l-3 3 3 3" /></svg>
)
export const Lock = (p: P) => (
  <svg {...base(p)}><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
)
export const Star = (p: P) => (
  <svg {...base(p)}><path d="m12 2.5 2.9 6.2 6.6.8-4.9 4.6 1.3 6.6L12 17.4l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8Z" /></svg>
)
