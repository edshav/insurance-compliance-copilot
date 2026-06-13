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
import { captureTraces } from './capture'
import { loadQuestions } from './load'

// CLI entry: `pnpm run eval:capture`
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // nodePool defaults to the local icc-hitl-pg container, so no DATABASE_URL needed.
  const pool = nodePool()
  try {
    // Inside the try so a creds-missing throw from a selector still ends the pool.
    const embedder = selectEmbedder()
    const reranker = selectReranker()
    const generator = selectGenerator()
    const reasoner = selectLoopReasoner()
    const corpusCommit = execSync('git rev-parse --short HEAD')
      .toString()
      .trim()
    const questions = loadQuestions()

    const run = (q: string) =>
      answerQuestion(q, {
        retrieve: (query) => retrieve(pool, { embedder, reranker }, query),
        generate: (query, hits) => generateAnswer(query, hits, { generator }),
        reasoner,
      })

    const traces = await captureTraces(questions, run, {
      capturedAt: new Date().toISOString(),
      corpusCommit,
      adapters: {
        embedder: embedder.id,
        reranker: reranker.id,
        generator: generator.id,
        loopReasoner: reasoner.id,
      },
    })

    const outPath = join(
      process.cwd(),
      'evals',
      'error-analysis',
      'traces.ndjson',
    )
    writeFileSync(
      outPath,
      traces.map((t) => JSON.stringify(t)).join('\n') + '\n',
    )

    const answered = traces.filter((t) => t.answer?.kind === 'answered').length
    const refused = traces.filter((t) => t.answer?.kind === 'refused').length
    const errored = traces.filter((t) => t.error !== undefined).length
    const complex = traces.filter(
      (t) => t.route?.complexity === 'complex',
    ).length
    console.log(`captured ${traces.length} traces → ${outPath}`)
    console.log(
      `answered=${answered} refused=${refused} errored=${errored} | cheap=${traces.length - complex - errored} complex=${complex}`,
    )
  } finally {
    await pool.end()
  }
}
