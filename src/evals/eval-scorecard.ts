// src/evals/eval-scorecard.ts — deterministic diagnostic: re-score the FROZEN
// capture (no pipeline, no secrets) into the layered Scorecard, print the
// per-layer breakdown, write scorecard.gate.json + the GitHub job summary.
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { FakeJudge } from './judge'
import {
  loadCorpusText,
  loadGolden,
  loadGoldenOutputs,
  loadNoAnswer,
} from './load'
import { scoreGoldenSet } from './score'
import type { Scorecard } from './score'

/** One-line per-layer breakdown for the CI job summary. */
export function formatScorecardSummary(c: Scorecard): string {
  return (
    `retrieval recall ${c.retrieval.citationRecall.toFixed(2)} mrr ${c.retrieval.citationMrr.toFixed(2)} | ` +
    `generation span ${c.generation.citationValidity.toFixed(2)} cite ${c.generation.citationAccuracy.toFixed(2)} ` +
    `fact ${c.generation.factFaithfulness.toFixed(2)} sem ${c.generation.semanticFaithfulness.toFixed(2)} | ` +
    `refusal precision ${c.refusal.precision.toFixed(2)} recall ${c.refusal.recall.toFixed(2)} | ` +
    `over-refused ${c.counts.overRefused} should-have-refused ${c.counts.shouldHaveRefused}`
  )
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const card = await scoreGoldenSet(
    loadGoldenOutputs(),
    loadGolden().items,
    loadNoAnswer().items,
    { corpusText: loadCorpusText(), judge: new FakeJudge() },
  )
  const dir = join(process.cwd(), 'evals', 'golden')
  writeFileSync(
    join(dir, 'scorecard.gate.json'),
    JSON.stringify(card, null, 2) + '\n',
  )
  const summary = formatScorecardSummary(card)
  console.log(summary)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Golden-set scorecard\n\n\`\`\`\n${summary}\n\`\`\`\n`,
    )
  }
}
