import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { acmeRegister } from '#/artifact'
import type { ClauseDiff } from '#/artifact'
import type { TestDb } from './testdb'
import { startTestDb } from './testdb'
import {
  loadAuditTrail,
  loadRow,
  recordDecision,
  seedRegister,
} from './register-store'

const ACK = acmeRegister.rows.find((r) => r.id === 'ack-timeline')
if (!ACK) throw new Error('seed fixture lost its ack-timeline row')

// A conflict→conforms diff against the seeded ack-timeline row.
const diff: ClauseDiff = {
  artifactId: acmeRegister.artifactId,
  rowId: ACK.id,
  before: { clauseText: ACK.clauseText, status: ACK.status },
  after: {
    clauseText:
      'We acknowledge receipt of a claim within 15 calendar days of notice.',
    status: 'conforms',
  },
  citations: ACK.controllingCitations,
  rationale: '10 CCR § 2695.5(e)(1) allows at most 15 calendar days.',
}

describe('audit trail (integration)', () => {
  let db: TestDb

  beforeAll(async () => {
    db = await startTestDb()
    await seedRegister(db.pool, acmeRegister)
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('reject records an applied=false audit row and leaves the register untouched', async () => {
    const res = await recordDecision(db.pool, { decision: 'reject', diff })
    expect(res.outcome).toBe('recorded')
    if (res.outcome !== 'recorded') return
    expect(res.audit.decision).toBe('reject')
    expect(res.audit.applied).toBe(false)
    expect(res.audit.diff).toEqual(diff) // jsonb round-trips through clauseDiffSchema

    const row = await loadRow(db.pool, acmeRegister.artifactId, ACK.id)
    expect(row?.status).toBe('conflict') // unchanged
    expect(row?.clauseText).toBe(ACK.clauseText)

    const trail = await loadAuditTrail(db.pool, acmeRegister.artifactId, ACK.id)
    expect(trail).toHaveLength(1)
  })

  it('accept writes the register row AND an applied=true audit row atomically', async () => {
    const res = await recordDecision(db.pool, { decision: 'accept', diff })
    expect(res.outcome).toBe('applied')
    if (res.outcome !== 'applied') return
    expect(res.row.status).toBe('conforms')
    expect(res.row.clauseText).toBe(diff.after.clauseText)
    expect(res.audit.decision).toBe('accept')
    expect(res.audit.applied).toBe(true)

    const row = await loadRow(db.pool, acmeRegister.artifactId, ACK.id)
    expect(row?.status).toBe('conforms')
    expect(row?.clauseText).toBe(diff.after.clauseText)
  })

  it('loadAuditTrail returns the row history newest-first and accumulates', async () => {
    const trail = await loadAuditTrail(db.pool, acmeRegister.artifactId, ACK.id)
    expect(trail).toHaveLength(2) // reject, then accept
    expect(trail[0].decision).toBe('accept') // newest first (created_at DESC)
    expect(trail[1].decision).toBe('reject')
  })

  it('a stale accept (before-state no longer matches) writes no audit row', async () => {
    const before = await loadAuditTrail(
      db.pool,
      acmeRegister.artifactId,
      ACK.id,
    )
    const res = await recordDecision(db.pool, { decision: 'accept', diff })
    expect(res).toEqual({ outcome: 'stale' })
    const after = await loadAuditTrail(db.pool, acmeRegister.artifactId, ACK.id)
    expect(after).toHaveLength(before.length) // no new row
  })

  it('a missing-row accept writes no audit row', async () => {
    const res = await recordDecision(db.pool, {
      decision: 'accept',
      diff: { ...diff, rowId: 'nope' },
    })
    expect(res).toEqual({ outcome: 'missing' })
    expect(
      await loadAuditTrail(db.pool, acmeRegister.artifactId, 'nope'),
    ).toHaveLength(0)
  })
})
