// Rule checks for what Next Up would open after a note (automated-graph/engine.ts).
//   npx tsx scripts/next-up-rules.mts
import { computeNextUp } from '../src/features/automated-graph/engine.ts'

let failed = 0
const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const at = (t: string) => `Automated Graph/Chess/Topics/${t}.md`
type Fm = { needs?: string[]; read?: boolean; interest?: number; pending?: boolean }
function index(topics: Record<string, Fm>) {
  const notes = new Map(
    Object.entries(topics).map(([title, t]) => [
      at(title),
      {
        path: at(title), title, body: '', raw: '', tags: [],
        frontmatter: {
          space: 'Chess', status: 'frontier', interest: t.interest ?? 3, confidence: 0,
          prerequisites: (t.needs ?? []).map((n) => `[[${n}]]`),
          ...(t.read && { last_reviewed: '2026-01-01' }), ...(t.pending && { pending: true }),
        },
      },
    ]),
  )
  return { notes, nameToPath: new Map(Object.keys(topics).map((t) => [t.toLowerCase(), at(t)])) } as never
}
const after = (topics: Record<string, Fm>, path: string) => computeNextUp(index(topics), 'Chess', at(path)).ranked.map((t) => t.title)

check('a note that needs the open one comes next', after({ A: {}, B: { needs: ['A'] } }, 'A'), ['B'])
check('what it unlocks is ranked with the rest', after({ A: {}, B: { needs: ['A'], interest: 5 }, C: { interest: 1 } }, 'A'), ['B', 'C'])
check('one waiting on another note too stays locked', after({ A: {}, B: {}, C: { needs: ['A', 'B'], interest: 5 } }, 'A'), ['B'])
check('the open note itself is not next', after({ A: { interest: 5 }, B: {} }, 'A'), ['B'])
check('without one, nothing changes', computeNextUp(index({ A: {}, B: { needs: ['A'] } }), 'Chess').ranked.map((t) => t.title), ['A'])
process.exit(failed ? 1 : 0)
