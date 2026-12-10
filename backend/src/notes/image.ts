// One picture for a note, where a picture helps.
//
// Looked for when somebody opens the note (notes/picture.ts, which also has
// the limits), not when it is written: most drafted notes are never opened,
// and this way the notes that already exist get one too. It is stored in the
// note, so a note is only ever looked at once.
//
// Three steps, each allowed to say "no picture":
//   1. A text call reads the note and says whether there is something to see
//      (a thing, a place, or the standard diagram of an idea) and what to
//      look for.
//   2. Wikimedia is asked for freely licensed files: the lead image of the
//      Wikipedia article it named, and a Commons search.
//   3. Gemini looks at the candidates beside the note's own paragraphs,
//      picks the one that teaches something or none of them, writes the
//      caption from what is in the picture, and says which paragraph it
//      belongs under. Choosing on file names alone put a company logo on a
//      note about purchasing.
//
// Real photographs and diagrams rather than generated ones: the free tier
// has no image models, and a made-up octopus in a learning app is worse
// than none.
//
// Stored in the note as one ordinary markdown image, so it travels with the
// note (adoption, the library, export):
//   ![alt](url "caption | author | licence | 960x640")
// The reader draws that title as a caption and credit (NoteFigure in
// src/features/reader/MarkdownView.tsx). The credit links to the file's
// Commons page, which carries the full licence. The frontmatter line
// `image_checked` says the note has been looked at and how it went, so one
// without a picture is not searched for again on every visit, and one whose
// picture the reader deleted does not get it back.
import { and, eq, like } from 'drizzle-orm'
import { db } from '../db/client.js'
import { notes } from '../db/schema.js'
import { meteredGeminiCall } from '../llm/meter.js'
import { SPACE_ROOT } from '../vault/spaces.js'

const UA = 'RabbitholeImages/1.0 (+https://rabbitholelearn.app)'
const FETCH_MS = 6_000
/** The two models with 500 requests a day. Not the rest of the chain: those
 *  have twenty each, which are there for writing notes when these are down,
 *  and a picture can wait for another visit. */
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']
const WISH_MS = 25_000
/** The note is already on screen and readable without it. */
const PICK_MS = 30_000
const MAX_CANDIDATES = 6
const MIN_WIDTH = 500

/** What to look for. */
interface ImageWish {
  article: string
  search: string
}

export type ImageResult =
  | { markdown: string; /** The paragraph it goes under, word for word. */ under: string }
  /** Looked properly and there is none, which is worth remembering. A failure
   *  (model down, Wikimedia unreachable) throws instead, so it is not. */
  | { none: 'nothing-to-see' | 'no-candidates' | 'none-fit' }

interface Candidate {
  file: string
  thumb: string
  width: number
  height: number
  description: string
  artist: string
  licence: string
}

const WISH_SYSTEM = `You decide whether a beginner's study note would be clearer with one picture, and what to
look for in an image library. You are given the subject, the note's title and its text.

A picture helps when there is something to see: an object, a place, an animal, a person at work, a map,
an artwork, a process. It also helps when an abstract idea has a standard diagram that textbooks draw to
explain it: a payoff matrix for the Nash equilibrium, a supply and demand graph for market price, a bell
curve for the normal distribution. It does not help for advice, soft skills or general definitions that
nobody draws.

Respond with ONLY a JSON object, no code fences:
{
  "image": null | {
    "article": string,  // the Wikipedia article most likely to carry that picture as its main image
    "search": string    // 2-4 plain words naming what is IN the picture, not the topic: "payoff matrix", not "Nash equilibrium"
  }
}`

function cleanWish(v: unknown): ImageWish | null {
  const o = (v ?? {}) as { article?: unknown; search?: unknown }
  const s = (x: unknown) => (typeof x === 'string' ? x.replace(/[\n|#<>[\]{}]/g, ' ').trim().slice(0, 100) : '')
  const wish = { article: s(o.article), search: s(o.search) }
  return wish.article || wish.search ? wish : null
}

/** The note without its picture. For anything that shows a note's text to a
 *  model under a character limit: the line is mostly URL. */
export function withoutImages(md: string): string {
  return md.replace(/^!\[[^\]\n]*\]\([^\n]*\)[ \t]*\n?/gm, '').replace(/\n{3,}/g, '\n\n')
}

/** The file name in a Wikimedia URL, for telling two pictures apart. Files
 *  are served from upload. and their thumbnails from thumb.wikimedia.org. */
function fileOf(url: string): string | null {
  const m = url.match(/(?:upload|thumb)\.wikimedia\.org\/wikipedia\/commons\/(?:thumb\/)?\w\/\w\w\/([^/\s")]+)/)
  return m ? decodeURIComponent(m[1]).replace(/_/g, ' ') : null
}

/** Files already used in this collection, so two notes do not share one. */
export async function imagesUsed(vaultId: string, space: string): Promise<string[]> {
  const rows = await db
    .select({ content: notes.content })
    .from(notes)
    .where(
      and(
        eq(notes.vaultId, vaultId),
        like(notes.path, `${SPACE_ROOT}${space.replace(/[\\%_]/g, '\\$&')}/%`),
        like(notes.content, '%.wikimedia.org/wikipedia/commons/%'),
      ),
    )
  return rows.flatMap((r) =>
    (r.content.match(/https:\/\/(?:upload|thumb)\.wikimedia\.org[^\s")]+/g) ?? []).map(fileOf).filter((f): f is string => !!f),
  )
}

// ── in the note ───────────────────────────────────────────────────────────

/** Already has a picture, or has been looked at and has none. */
export function imageSettled(raw: string): boolean {
  return /^---\r?\n(?:(?!---).*\r?\n)*?image_checked:/.test(raw) || /^!\[[^\n]*\]\(https:\/\/(?:upload|thumb)\.wikimedia\.org\//m.test(raw)
}

/** The prose paragraphs of AI Notes, which are what a picture can go under:
 *  not the key points, headings, quotes or tables. */
export function paragraphsOf(raw: string): string[] {
  const m = raw.match(/^##[ \t]+AI Notes[ \t]*$/im)
  if (!m || m.index == null) return []
  const rest = raw.slice(m.index + m[0].length)
  const next = rest.search(/^##\s+/m)
  return (next === -1 ? rest : rest.slice(0, next))
    .split(/\*\*Key points\*\*/i)[0]
    .split(/\n[ \t]*\n/)
    .map((p) => p.trim())
    .filter((p) => p && !/^(#|[-*+]\s|\d+[.)]\s|>|\||!\[|```|<!--)/.test(p))
}

/** What an earlier look at this note came to, to copy into somebody else's
 *  copy of it. `index` is the paragraph the picture is under, counted from 0.
 *  Null if it has never been looked at. */
export function storedImage(raw: string): { markdown: string; index: number } | { none: 'none-fit' } | null {
  if (!imageSettled(raw)) return null
  const m = raw.match(/^!\[[^\n]*\]\(https:\/\/(?:upload|thumb)\.wikimedia\.org\/[^\n]*$/m)
  if (!m || m.index == null) return { none: 'none-fit' }
  return { markdown: m[0].trim(), index: Math.max(0, paragraphsOf(raw.slice(0, m.index)).length - 1) }
}

/** Write the result into the note. Null if the paragraph it belongs under is
 *  no longer there as it was: somebody edited the note meanwhile. */
export function writeImage(raw: string, result: ImageResult, day: string): string | null {
  let out = raw
  if ('markdown' in result) {
    const at = out.indexOf(result.under)
    if (at === -1) return null
    const end = at + result.under.length
    out = `${out.slice(0, end)}\n\n${result.markdown}${out.slice(end)}`
  }
  const how = 'markdown' in result ? 'found' : result.none
  return out.replace(/^---(\r?\n)/, (_m, nl: string) => `---${nl}image_checked: ${day} ${how}${nl}`)
}

// ── candidates ────────────────────────────────────────────────────────────

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(FETCH_MS) })
  if (!res.ok) throw new Error(`Wikimedia answered ${res.status}`)
  return (await res.json()) as T
}

interface FilePage {
  title: string
  index?: number
  imageinfo?: {
    thumburl?: string
    thumbwidth?: number
    thumbheight?: number
    width: number
    height: number
    mime: string
    extmetadata?: Record<string, { value?: unknown } | undefined>
  }[]
}

const INFO =
  'prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=960&iiextmetadatalanguage=en' +
  '&iiextmetadatafilter=LicenseShortName|Artist|ImageDescription|Restrictions'

/** Extmetadata values are HTML fragments. */
function text(v: unknown, max: number): string {
  return String(v ?? '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&\w+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim()
}

/** A paper's whole author list is longer than the caption: the first name
 *  and "et al.", with the rest on the file's page. */
function shortCredit(s: string): string {
  if (s.length <= 60) return s
  const first = s.split(/,|;| and /)[0].trim()
  return first.length <= 50 ? `${first} et al.` : `${first.slice(0, 50).trim()}…`
}

/** Free to show with a credit, changes or not. Everything on Commons should
 *  be, but the licence has to be one we can name in that credit. */
const FREE = /^(public domain|pd\b|cc0|no restrictions|cc[ -]by([ -]sa)?[ -]\d)/i

function toCandidate(p: FilePage): Candidate | null {
  const i = p.imageinfo?.[0]
  if (!i?.thumburl || !i.thumbwidth || !i.thumbheight) return null
  if (!/^image\/(jpeg|png|webp|svg\+xml)$/.test(i.mime)) return null
  if (i.mime !== 'image/svg+xml' && i.width < MIN_WIDTH) return null
  const ratio = i.width / i.height
  if (ratio < 0.5 || ratio > 3) return null
  const meta = i.extmetadata ?? {}
  const licence = text(meta.LicenseShortName?.value, 40)
  // Library records carry life dates and roles: "Johnston, Frances, 1864-1952, lecturer".
  const artist = shortCredit(text(meta.Artist?.value, 300)
    .replace(/,? \(?\d{4}\s?[-–].*$/, '')
    // Some credit a profile by its address alone; the name in it is enough.
    .replace(/^https?:\/\/\S*?([^/\s]+)\/?(\s.*)?$/, '$1'))
  if (!FREE.test(licence)) return null
  if (/^cc[ -]by/i.test(licence) && !artist) return null
  if (/trademark/i.test(String(meta.Restrictions?.value ?? ''))) return null
  return {
    file: p.title.replace(/^File:/, ''),
    thumb: i.thumburl.split('?')[0],
    width: i.thumbwidth,
    height: i.thumbheight,
    description: text(meta.ImageDescription?.value, 300),
    artist,
    licence,
  }
}

async function files(query: string): Promise<Candidate[]> {
  const d = await getJson<{ query?: { pages?: Record<string, FilePage> } }>(
    `https://commons.wikimedia.org/w/api.php?action=query&format=json&${INFO}&${query}`,
  )
  return Object.values(d.query?.pages ?? {})
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map(toCandidate)
    .filter((c): c is Candidate => !!c)
}

/** The article's own lead image: an editor already chose it to show this. */
async function leadImage(article: string): Promise<Candidate[]> {
  if (!article) return []
  const d = await getJson<{ query?: { pages?: Record<string, { pageimage?: string }> } }>(
    `https://en.wikipedia.org/w/api.php?action=query&format=json&redirects=1&prop=pageimages&piprop=name&pilicense=free&titles=${encodeURIComponent(article)}`,
  )
  const name = Object.values(d.query?.pages ?? {})[0]?.pageimage
  return name ? files(`titles=${encodeURIComponent(`File:${name}`)}`) : []
}

async function searchCommons(words: string): Promise<Candidate[]> {
  if (!words) return []
  return files(
    `generator=search&gsrnamespace=6&gsrlimit=12&gsrsearch=${encodeURIComponent(`${words} filetype:bitmap|drawing`)}`,
  )
}

// ── the look ──────────────────────────────────────────────────────────────

const PICK_SYSTEM = `You choose one picture for a beginner's study note, or none. You are shown the note's paragraphs,
numbered, and some candidate pictures, numbered, each with the description its uploader gave.

Pick a picture only if it clearly shows the specific thing the note explains, so that looking at it
teaches the reader something the words alone do not. Otherwise pick none: no picture is better than a
loosely related one. Reject logos, portraits of people the note is not about, book covers, title pages,
text-heavy scans, charts or labels that are unreadable or not in English, stock-style decoration, blurry
or cluttered pictures, and anything gory or sexual. Reject a scan where the subject is a small part of
the frame, with wide borders, mounts or page edges around it. Reject a photograph or artwork with blank
white or black bars down its sides or along its top and bottom; take a clean copy of the same thing
instead if there is one. (A diagram drawn on a plain white background is fine.) Between two that fit, take the clearer one
that reads well at phone size. Reject a picture that contradicts the note.

Respond with ONLY a JSON object, no code fences:
{
  "pick": number | null,      // the candidate's number
  "caption": string,          // one sentence, at most 20 words: what the reader is looking at, tied to the note.
                              // Only what the picture or its description supports; no invented names, dates or places.
  "alt": string,              // at most 12 words, for someone who cannot see it
  "after_paragraph": number   // the paragraph that talks about what is shown; the picture goes under it
}`

async function thumbnail(c: Candidate): Promise<{ mimeType: string; data: string } | null> {
  try {
    // 500px is one of the sizes Wikimedia keeps ready; a picture narrower
    // than the 960 asked for comes as the original and has no such path.
    const res = await fetch(c.thumb.replace(/\/960px-/, '/500px-'), {
      headers: { 'user-agent': UA },
      signal: AbortSignal.timeout(FETCH_MS),
    })
    const mimeType = res.headers.get('content-type')?.split(';')[0] ?? ''
    if (!res.ok || !/^image\/(jpeg|png|webp)$/.test(mimeType)) return null
    const buf = Buffer.from(await res.arrayBuffer())
    return buf.length > 2_000_000 ? null : { mimeType, data: buf.toString('base64') }
  } catch {
    return null
  }
}

/** One table cell of the image's title: no quote to end it, no bar to split
 *  it, nothing markdown would read as an escape. */
function field(s: string): string {
  return s.replace(/["“”]/g, "'").replace(/[|\\\n]/g, ' ').replace(/\s+/g, ' ').trim()
}

function toMarkdown(c: Candidate, caption: string, alt: string): string {
  const url = c.thumb.replace(/\(/g, '%28').replace(/\)/g, '%29')
  const title = [caption, c.artist || 'Wikimedia Commons', c.licence, `${c.width}x${c.height}`].map(field).join(' | ')
  return `![${field(alt || caption).replace(/[[\]]/g, '')}](${url} "${title}")`
}

const fenced = (raw: string) => raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')

export async function findNoteImage(o: {
  apiKey: string
  title: string
  space: string
  paragraphs: string[]
  avoid: string[]
  userId?: string
}): Promise<ImageResult> {
  const wish = cleanWish(
    (
      JSON.parse(
        fenced(
          await meteredGeminiCall(
            o.apiKey,
            WISH_SYSTEM,
            `Subject: ${o.space}\nNote: ${o.title}\n\n${o.paragraphs.join('\n\n').slice(0, 3000)}`,
            { userId: o.userId, source: 'note-image-wish', models: MODELS, timeoutMs: WISH_MS },
          ),
        ),
      ) as { image?: unknown }
    ).image,
  )
  if (!wish) return { none: 'nothing-to-see' }

  // Either place failing still leaves the other; both failing is not "none".
  const asked = await Promise.allSettled([leadImage(wish.article), searchCommons(wish.search)])
  const found = asked.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
  const failed = asked.find((r) => r.status === 'rejected')
  if (found.length === 0 && failed) throw failed.reason

  const seen = new Set(o.avoid)
  const candidates: Candidate[] = []
  for (const c of found) {
    const key = c.file.replace(/_/g, ' ')
    if (seen.has(key)) continue
    seen.add(key)
    candidates.push(c)
  }
  if (candidates.length === 0) return { none: 'no-candidates' }
  const shown = (await Promise.all(
    candidates.slice(0, MAX_CANDIDATES).map(async (c) => ({ c, img: await thumbnail(c) })),
  )).flatMap(({ c, img }) => (img ? [{ c, img }] : []))
  if (shown.length === 0) throw new Error('No candidate picture could be fetched')

  const raw = await meteredGeminiCall(
    o.apiKey,
    PICK_SYSTEM,
    `Subject: ${o.space}
Note: ${o.title}

${o.paragraphs.map((p, i) => `Paragraph ${i + 1}: ${p}`).join('\n\n')}

Candidates, in the order the pictures are attached:
${shown.map(({ c }, i) => `${i + 1}. ${c.file}${c.description ? ` — ${c.description}` : ''}`).join('\n')}`,
    { userId: o.userId, source: 'note-image', models: MODELS, timeoutMs: PICK_MS, images: shown.map((s) => s.img) },
  )
  const a = JSON.parse(fenced(raw)) as { pick?: unknown; caption?: unknown; alt?: unknown; after_paragraph?: unknown }
  const picked = typeof a.pick === 'number' ? shown[a.pick - 1]?.c : undefined
  const caption = typeof a.caption === 'string' ? a.caption.trim().slice(0, 200) : ''
  if (!picked || !caption) return { none: 'none-fit' }
  const after = typeof a.after_paragraph === 'number' ? Math.round(a.after_paragraph) : 1
  return {
    markdown: toMarkdown(picked, caption, typeof a.alt === 'string' ? a.alt.slice(0, 120) : ''),
    under: o.paragraphs[Math.min(Math.max(after, 1), o.paragraphs.length) - 1],
  }
}
