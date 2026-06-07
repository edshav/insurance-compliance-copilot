import { formatCitation } from '#/shared'
import type {
  Chunk,
  ChunkDocument,
  ChunkSegment,
  CitationPath,
  CorpusDocument,
  CorpusNode,
  Instrument,
} from '#/shared'
import { renderContextPrefix } from './contextual-prefix'

function instrumentSlug(instrument: Instrument): string {
  return instrument === 'Ins. Code' ? 'inscode' : '10ccr'
}

// Tokens are '-'-free by construction (the instrument slug, a numeric section
// like "2695.4", and single-char/digit subsection markers — see markers.ts),
// so this hyphen-join yields a collision-free, unique id.
function chunkId(path: CitationPath): string {
  return [
    instrumentSlug(path.instrument),
    path.section,
    ...path.subsectionPath,
  ].join('-')
}

function makeChunk(
  leaf: CorpusNode,
  ancestors: Array<CorpusNode>,
  heading: string | undefined,
  source: CorpusDocument['source'],
): Chunk {
  if (leaf.text === '') {
    throw new Error(
      `Chunk anchor ${leaf.citation} has empty text — cannot build a chunk`,
    )
  }
  if (leaf.citation !== formatCitation(leaf.path)) {
    throw new Error(
      `Chunk anchor citation "${leaf.citation}" does not match formatCitation(path)`,
    )
  }

  const segments: Array<ChunkSegment> = []
  for (const ancestor of ancestors) {
    if (ancestor.text !== '') {
      segments.push({
        citation: ancestor.citation,
        role: 'chapeau',
        text: ancestor.text,
      })
    }
  }
  segments.push({ citation: leaf.citation, role: 'anchor', text: leaf.text })

  // `text` is a display/embedding convenience; `segments` is the provenance
  // source of truth (each piece keeps its own citation). Downstream
  // citation-span checks should read `segments`, not re-split `text`.
  const text = segments.map((s) => s.text).join('\n')
  const contextPrefix = renderContextPrefix(leaf.path, heading)

  const chunk: Chunk = {
    id: chunkId(leaf.path),
    anchor: { path: leaf.path, citation: leaf.citation },
    contextPrefix,
    segments,
    text,
    embeddingInput: `${contextPrefix}\n${text}`,
    charCount: text.length,
    source,
  }
  if (heading !== undefined) chunk.heading = heading
  return chunk
}

export function chunkDocument(doc: CorpusDocument): ChunkDocument {
  const chunks: Array<Chunk> = []
  const heading = doc.root.heading

  function visit(node: CorpusNode, ancestors: Array<CorpusNode>): void {
    if (node.children.length === 0) {
      chunks.push(makeChunk(node, ancestors, heading, doc.source))
      return
    }
    const next = [...ancestors, node]
    for (const child of node.children) visit(child, next)
  }

  visit(doc.root, [])
  return { source: doc.source, chunks }
}
