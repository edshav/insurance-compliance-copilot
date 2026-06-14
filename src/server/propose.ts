import { chunksByCitation, createPool, loadRow } from '#/retrieval'
import { withSpan } from '#/observability'
import { buildProposalResult } from '#/workbench'
import type { CardPassage, ProposalResult } from '#/workbench'
import { buildProposer } from './adapters'
import type { ServiceEnv } from './env'

export type ProposeOutcome =
  | { ok: true; result: ProposalResult }
  | {
      ok: false
      code: 'not_found' | 'not_conflict' | 'law_unindexed'
      message: string
    }

/** Load the conflicted row, fetch its controlling law BY CITATION from the indexed
 *  corpus (server-grounded), run the proposer → a domain ProposalResult, or a
 *  request-state failure. */
export async function proposeForRow(
  cfg: ServiceEnv,
  target: { artifactId: string; rowId: string },
): Promise<ProposeOutcome> {
  return withSpan('propose_clause_fix', async (span) => {
    const proposer = buildProposer(cfg)
    const pool = createPool(cfg.connectionString)
    const outcome: ProposeOutcome = await (async () => {
      try {
        const row = await loadRow(pool, target.artifactId, target.rowId)
        if (row === null) {
          return {
            ok: false,
            code: 'not_found',
            message: 'Unknown register row.',
          }
        }
        if (row.status !== 'conflict') {
          return {
            ok: false,
            code: 'not_conflict',
            message: 'Only a clause in conflict can receive a proposed fix.',
          }
        }
        const lists = await Promise.all(
          row.controllingCitations.map((c) => chunksByCitation(pool, c)),
        )
        const seen = new Set<string>()
        const lawPassages: CardPassage[] = []
        for (const chunk of lists.flat()) {
          if (seen.has(chunk.chunkId)) continue
          seen.add(chunk.chunkId)
          lawPassages.push({
            chunkId: chunk.chunkId,
            citation: chunk.citation,
            heading: chunk.heading,
            text: chunk.body,
            sourceUrl: chunk.source.url,
          })
        }
        if (lawPassages.length === 0) {
          return {
            ok: false,
            code: 'law_unindexed',
            message:
              'The controlling law is not in the index — run `pnpm run index:corpus`.',
          }
        }
        const proposal = await proposer.propose({
          clauseRef: row.clauseRef,
          clauseText: row.clauseText,
          passages: lawPassages,
        })
        return {
          ok: true,
          result: buildProposalResult(
            target.artifactId,
            row,
            proposal,
            lawPassages,
          ),
        }
      } finally {
        await pool.end()
      }
    })()
    span.setAttribute('propose.outcome', outcome.ok ? 'ok' : outcome.code)
    return outcome
  })
}
