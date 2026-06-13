import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { corpusDocumentSchema, formatCitation, parseCitation } from '#/shared'
import type { CorpusNode } from '#/shared'
import { z } from 'zod'
import {
  bootstrapQuestionSchema,
  capturedTraceSchema,
  goldenItemSchema,
  goldenOutputSchema,
  goldenSetFileSchema,
  labelsFileSchema,
  noAnswerItemSchema,
  reportSourceSchema,
} from './schema'
import type {
  BootstrapQuestion,
  CapturedTrace,
  GoldenItem,
  GoldenOutput,
  GoldenSetFile,
  LabelsFile,
  NoAnswerItem,
  ReportSource,
} from './schema'

// Default paths are lazy params (evaluated at call time, not module load) so
// this module has no top-level process.cwd() side effect.
const questionsPath = () =>
  join(process.cwd(), 'evals', 'error-analysis', 'questions.json')
const labelsPath = () =>
  join(process.cwd(), 'evals', 'error-analysis', 'labels.json')
const tracesPath = () =>
  join(process.cwd(), 'evals', 'error-analysis', 'traces.ndjson')

export function loadQuestions(path = questionsPath()): BootstrapQuestion[] {
  return z
    .array(bootstrapQuestionSchema)
    .parse(JSON.parse(readFileSync(path, 'utf8')))
}

export function loadLabels(path = labelsPath()): LabelsFile {
  return labelsFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
}

export function loadTraces(path = tracesPath()): CapturedTrace[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => capturedTraceSchema.parse(JSON.parse(line)))
}

const goldenPath = () => join(process.cwd(), 'evals', 'golden', 'golden.json')
const noAnswerPath = () =>
  join(process.cwd(), 'evals', 'golden', 'no-answer.json')
const sourcesPath = () => join(process.cwd(), 'evals', 'golden', 'sources.json')
const structuredDir = () => join(process.cwd(), 'corpus', 'ca', 'structured')

// One parse+cast site for both golden-set files — the cast re-labels an
// already-validated value (Zod's generic factory loses the precise item type).
function loadGoldenSetFile<T extends z.ZodTypeAny>(
  item: T,
  path: string,
): GoldenSetFile<z.infer<T>> {
  return goldenSetFileSchema(item).parse(
    JSON.parse(readFileSync(path, 'utf8')),
  ) as GoldenSetFile<z.infer<T>>
}

export function loadGolden(path = goldenPath()): GoldenSetFile<GoldenItem> {
  return loadGoldenSetFile(goldenItemSchema, path)
}

export function loadNoAnswer(
  path = noAnswerPath(),
): GoldenSetFile<NoAnswerItem> {
  return loadGoldenSetFile(noAnswerItemSchema, path)
}

export function loadSources(path = sourcesPath()): ReportSource[] {
  return z
    .array(reportSourceSchema)
    .parse(JSON.parse(readFileSync(path, 'utf8')))
}

/**
 * Every section-level citation → the enacted text of that node CONCATENATED with
 * all its descendants, so a claim that cites a section resolves to the full
 * prose under it (a subsection quote is found even when the claim cites the
 * parent). Keys are canonicalized through the citation model so lookups by a
 * scorer's canonical citation always hit. Node-only (reads corpus/ca/structured).
 */
export function loadCorpusText(dir = structuredDir()): Map<string, string> {
  const out = new Map<string, string>()
  const subtreeText = (node: CorpusNode): string =>
    [node.text, ...node.children.map(subtreeText)].join('\n')
  const walk = (node: CorpusNode) => {
    const key = formatCitation(parseCitation(node.citation))
    out.set(key, subtreeText(node))
    node.children.forEach(walk)
  }
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json') || file === 'manifest.json') continue
    const { root } = corpusDocumentSchema.parse(
      JSON.parse(readFileSync(join(dir, file), 'utf8')),
    )
    walk(root)
  }
  return out
}

/**
 * Every section-level citation string present in the committed structured tree.
 * Parses through corpusDocumentSchema (the same shape ingest validates), so a
 * malformed or non-tree .json fails loudly here instead of crashing the walk.
 */
export function loadCorpusCitations(dir = structuredDir()): Set<string> {
  const out = new Set<string>()
  const walk = (node: CorpusNode) => {
    out.add(node.citation)
    node.children.forEach(walk)
  }
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json') || file === 'manifest.json') continue
    const { root } = corpusDocumentSchema.parse(
      JSON.parse(readFileSync(join(dir, file), 'utf8')),
    )
    walk(root)
  }
  return out
}

const goldenOutputsPath = () =>
  join(process.cwd(), 'evals', 'golden', 'outputs.ndjson')

export function loadGoldenOutputs(path = goldenOutputsPath()): GoldenOutput[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => goldenOutputSchema.parse(JSON.parse(line)))
}
