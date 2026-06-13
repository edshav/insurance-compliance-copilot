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
import { captureTraces, summarizeTraces } from './capture'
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

    const s = summarizeTraces(traces)
    console.log(`captured ${s.total} traces → ${outPath}`)
    console.log(
      `answered=${s.answered} refused=${s.refused} errored=${s.errored} | cheap=${s.cheap} complex=${s.complex}`,
    )
  } finally {
    await pool.end()
  }
}
