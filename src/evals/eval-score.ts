import { execSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  answerQuestion,
  generateAnswer,
  nodePool,
  retrieve,
  selectEmbedder,
  selectGenerator,
  selectLoopReasoner,
  selectReranker,
} from '#/retrieval'
import type { GroundedAnswer } from '#/retrieval'
import { scoreGoldenSet } from './score'
import { FakeJudge } from './judge'
import type { GoldenOutput } from './schema'
import { loadCorpusText, loadGolden, loadNoAnswer } from './load'

/** Project the pipeline answer into the GoldenOutput answer shape (flatten the
 *  answered text to `text`, mirroring capture.ts). */
function projectAnswer(a: GroundedAnswer): GoldenOutput['answer'] {
  if (a.kind === 'refused')
    return { kind: 'refused', reason: a.reason, detail: a.detail }
  return { kind: 'answered', text: a.answer, claims: a.claims }
}

// CLI entry: `pnpm run eval:score`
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

    const golden = loadGolden().items
    const noAnswer = loadNoAnswer().items
    const all = [
      ...golden.map((g) => ({ id: g.id, question: g.question })),
      ...noAnswer.map((n) => ({ id: n.id, question: n.question })),
    ]

    const run = (q: string) =>
      answerQuestion(q, {
        retrieve: (query) => retrieve(pool, { embedder, reranker }, query),
        generate: (query, hits) => generateAnswer(query, hits, { generator }),
        reasoner,
      })

    const outputs: GoldenOutput[] = []
    for (const { id, question } of all) {
      const r = await run(question)
      outputs.push({
        id,
        question,
        answer: projectAnswer(r.answer),
        passages: r.passages,
        route: { ...r.route, iterations: r.iterations },
      })
    }

    const outPath = join(process.cwd(), 'evals', 'golden', 'outputs.ndjson')
    writeFileSync(
      outPath,
      outputs.map((o) => JSON.stringify(o)).join('\n') + '\n',
    )

    const card = await scoreGoldenSet(outputs, golden, noAnswer, {
      corpusText: loadCorpusText(),
      judge: new FakeJudge(),
    })
    const cardPath = join(process.cwd(), 'evals', 'golden', 'scorecard.json')
    writeFileSync(cardPath, JSON.stringify(card, null, 2) + '\n')

    const commit = execSync('git rev-parse --short HEAD').toString().trim()
    console.log(`scored ${outputs.length} outputs @ ${commit} → ${cardPath}`)
    console.log(
      `retrieval: recall ${card.retrieval.citationRecall.toFixed(2)} mrr ${card.retrieval.citationMrr.toFixed(2)} | ` +
        `generation: span ${card.generation.citationValidity.toFixed(2)} cite ${card.generation.citationAccuracy.toFixed(2)} fact ${card.generation.factFaithfulness.toFixed(2)} sem ${card.generation.semanticFaithfulness.toFixed(2)} (${card.judge}) | ` +
        `refusal: precision ${card.refusal.precision.toFixed(2)} recall ${card.refusal.recall.toFixed(2)}`,
    )
  } finally {
    await pool.end()
  }
}
