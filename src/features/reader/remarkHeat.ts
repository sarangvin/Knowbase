// Remark plugin: colour the words readers have made notes from, by how many
// did. Runs after remarkWikiLink, so a phrase the reader has already turned
// into a link of their own is coloured inside the link.
//
// Each phrase is coloured where it first appears, which is the place the
// highlighter links (findPhrase in backend/src/notes/highlight.ts). It can
// run across bold or italic words, so a paragraph's text is matched as one
// string and the colour then laid over the text nodes it is made of.

export interface Heat {
  phrase: string
  /** Above 0, and 1 for the note's most used phrase. */
  heat: number
}

interface MdNode {
  type: string
  depth?: number
  value?: string
  children?: MdNode[]
  data?: unknown
}

function textNodes(node: MdNode, out: MdNode[] = []): MdNode[] {
  if (node.type === 'text') out.push(node)
  node.children?.forEach((c) => textNodes(c, out))
  return out
}

function paragraphs(node: MdNode, out: MdNode[] = []): MdNode[] {
  if (node.type === 'paragraph' || node.type === 'tableCell') out.push(node)
  else node.children?.forEach((c) => paragraphs(c, out))
  return out
}

function span(value: string, heat: number): MdNode {
  if (!heat) return { type: 'text', value }
  return {
    type: 'heat',
    data: { hName: 'span', hProperties: { className: ['heat'], style: `--heat: ${Math.round(heat * 100)}%` } },
    children: [{ type: 'text', value }],
  }
}

/** Only the AI Notes, when the text has that heading: it is the one section
 *  that is highlighted from. */
function aiNotes(tree: MdNode): MdNode[] {
  const all = tree.children ?? []
  const isH2 = (n: MdNode) => n.type === 'heading' && n.depth === 2
  const from = all.findIndex((n) => isH2(n) && textNodes(n).map((t) => t.value).join('').trim() === 'AI Notes')
  if (from === -1) return all
  const to = all.findIndex((n, i) => i > from && isH2(n))
  return all.slice(from + 1, to === -1 ? undefined : to)
}

export function remarkHeat(heat?: Heat[]) {
  return (tree: MdNode) => {
    if (!heat?.length) return
    const left = new Map(
      heat.map((h) => [
        new RegExp(h.phrase.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'i'),
        h.heat,
      ]),
    )
    for (const p of aiNotes(tree).flatMap((n) => paragraphs(n))) {
      const nodes = textNodes(p)
      const text = nodes.map((n) => n.value ?? '').join('')
      // Heat per character. Where phrases overlap, the hotter one shows.
      const at = new Array<number>(text.length).fill(0)
      for (const [re, h] of left) {
        const m = re.exec(text)
        if (!m) continue
        left.delete(re)
        for (let i = m.index; i < m.index + m[0].length; i++) at[i] = Math.max(at[i], h)
      }
      let offset = 0
      const replaced = new Map<MdNode, MdNode[]>()
      for (const n of nodes) {
        const value = n.value ?? ''
        const parts: MdNode[] = []
        for (let i = 0; i < value.length; ) {
          let j = i + 1
          while (j < value.length && at[offset + j] === at[offset + i]) j++
          parts.push(span(value.slice(i, j), at[offset + i]))
          i = j
        }
        if (parts.some((x) => x.type === 'heat')) replaced.set(n, parts)
        offset += value.length
      }
      if (replaced.size) splice(p, replaced)
    }
  }
}

function splice(node: MdNode, replaced: Map<MdNode, MdNode[]>): void {
  node.children = node.children?.flatMap((c) => {
    const parts = replaced.get(c)
    if (parts) return parts
    splice(c, replaced)
    return [c]
  })
}
