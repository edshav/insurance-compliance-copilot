import { formatCitation } from '#/shared'
import type { CorpusDocument, CorpusNode, SectionMeta } from '#/shared'
import { classifyMarker } from './markers'

const HEADER_RE = /^§\s(\S+?)\.(?:\s(.*))?$/

interface Frame {
  node: CorpusNode
  rank: number
}

function makeNode(
  meta: SectionMeta,
  label: string,
  subsectionPath: Array<string>,
  text: string,
): CorpusNode {
  const path = {
    jurisdiction: 'CA' as const,
    instrument: meta.instrument,
    section: meta.section,
    subsectionPath,
  }
  return { label, path, citation: formatCitation(path), text, children: [] }
}

export function parseSection(
  rawText: string,
  meta: SectionMeta,
): CorpusDocument {
  // Strip the file-final newline(s) before splitting: a POSIX trailing '\n'
  // would otherwise yield a final '' line that appends a spurious '\n' to the
  // last node's text. Mirrors normalizeForCompare's `\n+$` trailing-newline rule.
  const lines = rawText.replace(/\n+$/, '').split('\n')
  const header = lines[0].match(HEADER_RE)
  if (!header)
    throw new Error(
      `Section ${meta.section}: first line is not a "§ <section>." header: ${JSON.stringify(lines[0])}`,
    )

  const root = makeNode(meta, `§ ${header[1]}`, [], '')
  // `(header[2] || '')` not `header[2]?.trim()`: the capture group is typed
  // `string`, but an optional group is `undefined` at runtime, so guard with `||`.
  const heading = (header[2] || '').trim()
  if (heading) root.heading = heading

  const stack: Array<Frame> = [{ node: root, rank: 0 }]

  for (const line of lines.slice(1)) {
    const marker = classifyMarker(line)
    if (marker) {
      while (stack.length > 1 && stack[stack.length - 1].rank >= marker.rank)
        stack.pop()
      const parent = stack[stack.length - 1].node
      const node = makeNode(
        meta,
        marker.label,
        [...parent.path.subsectionPath, marker.token],
        marker.rest,
      )
      parent.children.push(node)
      stack.push({ node, rank: marker.rank })
    } else {
      const current = stack[stack.length - 1].node
      current.text = current.text ? `${current.text}\n${line}` : line
    }
  }

  return {
    source: {
      url: meta.url,
      retrievedDate: meta.retrievedDate,
      instrument: meta.instrument,
      sectionLabel: `§ ${meta.section}`,
      sourceDocVersion: meta.sourceDocVersion,
    },
    root,
  }
}
