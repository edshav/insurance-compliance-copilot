import type { CorpusDocument, CorpusNode } from '#/shared'

function emit(node: CorpusNode, isRoot: boolean, out: Array<string>): void {
  if (isRoot) {
    out.push(node.heading ? `${node.label}. ${node.heading}` : `${node.label}.`)
    if (node.text) out.push(node.text)
  } else {
    const textLines = node.text === '' ? [] : node.text.split('\n')
    const first =
      textLines.length > 0 ? `${node.label} ${textLines[0]}` : node.label
    out.push(first)
    for (const line of textLines.slice(1)) out.push(line)
  }
  for (const child of node.children) emit(child, false, out)
}

export function serializeDocument(doc: CorpusDocument): string {
  const out: Array<string> = []
  emit(doc.root, true, out)
  return out.join('\n')
}
