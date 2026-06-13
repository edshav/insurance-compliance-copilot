import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  bootstrapQuestionSchema,
  capturedTraceSchema,
  goldenItemSchema,
  goldenSetFileSchema,
  labelsFileSchema,
  noAnswerItemSchema,
  reportSourceSchema,
} from './schema'
import type {
  BootstrapQuestion,
  CapturedTrace,
  GoldenItem,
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

export function loadGolden(path = goldenPath()): GoldenSetFile<GoldenItem> {
  return goldenSetFileSchema(goldenItemSchema).parse(
    JSON.parse(readFileSync(path, 'utf8')),
  ) as GoldenSetFile<GoldenItem>
}

export function loadNoAnswer(
  path = noAnswerPath(),
): GoldenSetFile<NoAnswerItem> {
  return goldenSetFileSchema(noAnswerItemSchema).parse(
    JSON.parse(readFileSync(path, 'utf8')),
  ) as GoldenSetFile<NoAnswerItem>
}

export function loadSources(path = sourcesPath()): ReportSource[] {
  return z
    .array(reportSourceSchema)
    .parse(JSON.parse(readFileSync(path, 'utf8')))
}

// Minimal shape of a structured citation-tree node (we only need citation + children).
type CitationNode = { citation?: string; children?: CitationNode[] }

/** Every section-level citation string present in the committed structured tree. */
export function loadCorpusCitations(dir = structuredDir()): Set<string> {
  const out = new Set<string>()
  const walk = (node: CitationNode) => {
    if (node.citation) out.add(node.citation)
    node.children?.forEach(walk)
  }
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json') || file === 'manifest.json') continue
    const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
      root: CitationNode
    }
    walk(parsed.root)
  }
  return out
}
