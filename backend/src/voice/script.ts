// What is read out for a note: its title, then its AI Notes as plain speech.
import { withoutImages } from '../notes/image.js'

const SPOKEN: [RegExp, string][] = [
  [/\be\.g\.,?/gi, 'for example,'],
  [/\bi\.e\.,?/gi, 'that is,'],
  [/\bvs\.?(?=\s)/gi, 'versus'],
  [/\betc\.(?=\s+[a-z])/g, 'and so on'],
  [/\s*(?:→|->)\s*/g, ', then '],
  [/\s*←\s*/g, ', from '],
  [/\s*×\s*/g, ' times '],
  [/≈\s*/g, 'about '],
  [/\s&\s/g, ' and '],
  [/\s=\s/g, ' equals '],
  [/\|(\w+)\|/g, '$1'],
  [/\s*>\s*(?=\d)/g, ' more than '],
  [/\s*<\s*(?=\d)/g, ' less than '],
  [/~\s*(?=\d)/g, 'about '],
  [/(^|[\s(])%/g, '$1percent'],
  [/\s+—\s+|—/g, ', '],
]

/** A heading, label or list item with no full stop gets one, or it runs into
 *  the sentence after it. */
const ended = (s: string) => (/[.!?:]["'’”)]?$/.test(s) ? s : s.replace(/[,;]$/, '') + '.')

/** Blank-line separated blocks, recorded one at a time with a breath between
 *  them. Empty if the note has nothing to read. */
export function scriptOf(title: string, raw: string): string {
  const m = raw.match(/^##[ \t]+AI Notes[ \t]*$/im)
  if (!m || m.index == null) return ''
  const rest = raw.slice(m.index + m[0].length)
  const next = rest.search(/^##\s+/m)
  const prose = withoutImages(next === -1 ? rest : rest.slice(0, next))
    .replace(/^```[\s\S]*?^```[ \t]*$/gm, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    // A table read out cell by cell is noise.
    .replace(/^[ \t]*\|.*$/gm, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]|#]+)(?:#[^\]]*)?\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(?<!\\)[*`]+|(?<!\w)_+|_+(?!\w)/g, '')
    .replace(/\\([*_`[\]#])/g, '$1')
  const blocks: string[] = []
  // Headings and "Key points" are carried into the block they introduce.
  let lead = ended(title)
  for (const block of prose.split(/\n[ \t]*\n/)) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^[-*_]{3,}$/.test(l))
    if (!lines.length) continue
    const text = lines
      // A wrapped line joins the one before; a bullet or heading stands alone.
      .reduce<string[]>((out, l) => {
        const own = /^(?:#{1,6}\s+|[-+]\s+|\d+[.)]\s+|>\s*)/.exec(l)
        if (own || !out.length) out.push(own ? l.slice(own[0].length) : l)
        else out[out.length - 1] += ' ' + l
        return out
      }, [])
      .map((l) => ended(SPOKEN.reduce((s, [re, to]) => s.replace(re, to), l).replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim()))
      .filter((l) => /\p{L}/u.test(l))
      .join(' ')
    if (!text) continue
    if (lines.length === 1 && (/^#/.test(lines[0]) || text.length < 40)) {
      lead = `${lead} ${text}`.trim()
      continue
    }
    blocks.push(`${lead} ${text}`.trim())
    lead = ''
  }
  return blocks.join('\n\n')
}
