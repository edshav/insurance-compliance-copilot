import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  bootstrapQuestionSchema,
  capturedTraceSchema,
  labelsFileSchema,
} from './schema'
import type { BootstrapQuestion, CapturedTrace, LabelsFile } from './schema'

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
