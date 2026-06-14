import { trace } from '@opentelemetry/api'
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Chunk } from '#/shared'
import { acmeRegister } from '#/artifact'
import {
  FakeEmbedder,
  recordDecision,
  seedRegister,
  upsertChunks,
} from '#/retrieval'
import type { TestDb } from '../retrieval/store/testdb'
import { startTestDb } from '../retrieval/store/testdb'
import type { ServiceEnv } from './env'
import { runAnswer } from './answer'
import { proposeForRow } from './propose'
import { readRegister } from './register'
import { readAudit } from './audit'

// One indexed chunk at 10 CCR § 2695.5(e)(1) — ack-timeline's controlling law,
// containing "15 calendar days" so the FakeDiffProposer rewrites the clause's "20".
const ackLaw: Chunk = {
  id: '10ccr-2695.5-e.1',
  anchor: {
    path: {
      jurisdiction: 'CA',
      instrument: '10 CCR',
      section: '2695.5',
      subsectionPath: ['e', '1'],
    },
    citation: '10 CCR § 2695.5(e)(1)',
  },
  contextPrefix: '10 CCR § 2695.5; subsection (e)(1):',
  segments: [
    {
      citation: '10 CCR § 2695.5(e)(1)',
      role: 'anchor',
      text: 'acknowledge no later than fifteen (15) calendar days',
    },
  ],
  text: 'acknowledge no later than fifteen (15) calendar days',
  embeddingInput:
    '10 CCR § 2695.5(e)(1): acknowledge no later than fifteen (15) calendar days',
  charCount: 51,
  source: {
    url: 'https://law.test/2695.5',
    retrievedDate: '2026-06-12',
    instrument: '10 CCR',
    sectionLabel: '§ 2695.5',
    sourceDocVersion: '1',
  },
}

// Capture the span tree emitted by the services under test. The global provider
// makes withSpan(...) emit real spans; without one it is behaviorally inert.
const spanExporter = new InMemorySpanExporter()

describe('src/server services (integration)', () => {
  let db: TestDb
  let cfg: ServiceEnv

  beforeAll(async () => {
    trace.setGlobalTracerProvider(
      new BasicTracerProvider({
        spanProcessors: [new SimpleSpanProcessor(spanExporter)],
      }),
    )
    db = await startTestDb()
    cfg = { ai: {} as never, connectionString: db.connectionString, fake: true }
    await seedRegister(db.pool, acmeRegister)
    const embedder = new FakeEmbedder()
    const vectors = await embedder.embed([ackLaw.embeddingInput], 'document')
    await upsertChunks(db.pool, [ackLaw], {
      embedder: embedder.id,
      dim: embedder.dim,
      vectors,
    })
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
    trace.disable()
  })

  it('readRegister returns the seeded register; not_found for an unknown id', async () => {
    const ok = await readRegister(cfg, acmeRegister.artifactId)
    expect(ok.ok).toBe(true)
    if (ok.ok)
      expect(ok.register.rows.map((r) => r.id)).toContain('ack-timeline')
    const miss = await readRegister(cfg, 'nope')
    expect(miss).toEqual({
      ok: false,
      code: 'not_found',
      message: expect.stringContaining('not seeded'),
    })
  })

  it('proposeForRow: proposed for a conflict row with indexed law', async () => {
    const out = await proposeForRow(cfg, {
      artifactId: acmeRegister.artifactId,
      rowId: 'ack-timeline',
    })
    expect(out.ok).toBe(true)
    if (out.ok && out.result.kind === 'proposed') {
      expect(out.result.diff.after.clauseText).toContain('15')
      expect(out.result.diff.after.status).toBe('conforms')
    } else {
      throw new Error('expected a proposed result')
    }
  })

  it('proposeForRow: not_conflict / not_found / law_unindexed', async () => {
    expect(
      (
        await proposeForRow(cfg, {
          artifactId: acmeRegister.artifactId,
          rowId: 'comms-response',
        })
      ).ok,
    ).toBe(false)
    expect(
      await proposeForRow(cfg, {
        artifactId: acmeRegister.artifactId,
        rowId: 'comms-response',
      }),
    ).toMatchObject({ code: 'not_conflict' })
    expect(
      await proposeForRow(cfg, {
        artifactId: acmeRegister.artifactId,
        rowId: 'nope',
      }),
    ).toMatchObject({ code: 'not_found' })
    // denial-basis is a conflict row whose law (2695.7(b)(1), 790.03(h)(13)) is NOT indexed.
    expect(
      await proposeForRow(cfg, {
        artifactId: acmeRegister.artifactId,
        rowId: 'denial-basis',
      }),
    ).toMatchObject({ code: 'law_unindexed' })
  })

  it('runAnswer returns a well-formed AnswerResult over the indexed+seeded store', async () => {
    const result = await runAnswer(cfg, 'How many days to acknowledge a claim?')
    expect(['answered', 'refused']).toContain(result.kind)
    expect(result.question).toBe('How many days to acknowledge a claim?')
    expect(result.route).toBeDefined()
    if (result.kind === 'answered') {
      expect(result.artifactId).toBe(acmeRegister.artifactId)
      expect(Array.isArray(result.impact)).toBe(true)
    }
  })

  it('runAnswer emits the invoke_agent span tree (classify_complexity, retrieve, generate)', async () => {
    spanExporter.reset()
    await runAnswer(cfg, 'How many days to acknowledge a claim?')
    const names = spanExporter.getFinishedSpans().map((s) => s.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'invoke_agent',
        'classify_complexity',
        'retrieve',
        'generate',
      ]),
    )
  })

  it('readAudit is empty before a decision and records after', async () => {
    expect(
      await readAudit(cfg, {
        artifactId: acmeRegister.artifactId,
        rowId: 'denial-basis',
      }),
    ).toEqual([])
    const denial = acmeRegister.rows.find((r) => r.id === 'denial-basis')!
    await recordDecision(db.pool, {
      decision: 'reject',
      diff: {
        artifactId: acmeRegister.artifactId,
        rowId: 'denial-basis',
        before: { clauseText: denial.clauseText, status: 'conflict' },
        after: {
          clauseText: `${denial.clauseText} (revised)`,
          status: 'conforms',
        },
        citations: denial.controllingCitations,
        rationale: 'test reject',
      },
    })
    const trail = await readAudit(cfg, {
      artifactId: acmeRegister.artifactId,
      rowId: 'denial-basis',
    })
    expect(trail).toHaveLength(1)
    expect(trail[0].decision).toBe('reject')
  })
})
