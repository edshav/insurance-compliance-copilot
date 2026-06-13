// src/evals/eval-delta.ts — capture full + naive over golden+no-answer, score
// both, and write the headline before/after delta. CLI: `pnpm run eval:delta`.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  nodePool,
  selectEmbedder,
  selectGenerator,
  selectLoopReasoner,
  selectReranker,
} from '#/retrieval'
import { computeDelta, runFullPipeline, runNaivePipeline } from './baseline'
import type { Delta } from './baseline'
import { scoreGoldenSet } from './score'
import { FakeJudge } from './judge'
import { loadCorpusText, loadGolden, loadNoAnswer } from './load'
// TASK 7: re-enable once capture-meta.ts exists
// import { writeCaptureMeta } from './capture-meta'
import type { GoldenOutput } from './schema'

const ndjson = (rows: GoldenOutput[]) =>
  rows.map((r) => JSON.stringify(r)).join('\n') + '\n'

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const pool = nodePool()
  try {
    const embedder = selectEmbedder()
    const reranker = selectReranker()
    const generator = selectGenerator()
    const reasoner = selectLoopReasoner()
    const judge = new FakeJudge()
    const corpusText = loadCorpusText()

    const golden = loadGolden().items
    const noAnswer = loadNoAnswer().items
    const items = [
      ...golden.map((g) => ({ id: g.id, question: g.question })),
      ...noAnswer.map((n) => ({ id: n.id, question: n.question })),
    ]

    const full: GoldenOutput[] = []
    const naive: GoldenOutput[] = []
    for (const { id, question } of items) {
      full.push({
        ...(await runFullPipeline(
          pool,
          { embedder, reranker, generator, reasoner },
          question,
        )),
        id,
      })
      naive.push({
        ...(await runNaivePipeline(pool, { embedder, generator }, question)),
        id,
      })
    }

    const dir = join(process.cwd(), 'evals', 'golden')
    writeFileSync(join(dir, 'outputs.ndjson'), ndjson(full))
    writeFileSync(join(dir, 'outputs.naive.ndjson'), ndjson(naive))

    const fullCard = await scoreGoldenSet(full, golden, noAnswer, {
      corpusText,
      judge,
    })
    const naiveCard = await scoreGoldenSet(naive, golden, noAnswer, {
      corpusText,
      judge,
    })
    writeFileSync(
      join(dir, 'scorecard.json'),
      JSON.stringify(fullCard, null, 2) + '\n',
    )
    writeFileSync(
      join(dir, 'scorecard.naive.json'),
      JSON.stringify(naiveCard, null, 2) + '\n',
    )

    const delta: Delta = {
      full: fullCard,
      naive: naiveCard,
      delta: computeDelta(fullCard, naiveCard),
    }
    writeFileSync(
      join(dir, 'delta.json'),
      JSON.stringify(delta, null, 2) + '\n',
    )

    // TASK 7: re-enable once capture-meta.ts exists
    // writeCaptureMeta()

    const d = delta.delta
    console.log(
      `delta (full−naive): recall ${d.retrieval.citationRecall.toFixed(2)} | ` +
        `span ${d.generation.citationValidity.toFixed(2)} fact ${d.generation.factFaithfulness.toFixed(2)} | ` +
        `refusal-precision ${d.refusal.precision.toFixed(2)}`,
    )
  } finally {
    await pool.end()
  }
}
