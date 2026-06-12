import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { acmeRegister } from '#/artifact'
import type { ClauseDiff } from '#/artifact'
import type { TestDb } from './testdb'
import { startTestDb } from './testdb'
import {
  applyAcceptedDiff,
  loadRegister,
  loadRow,
  seedRegister,
} from './register-store'

const ACK = acmeRegister.rows.find((r) => r.id === 'ack-timeline')
if (!ACK) throw new Error('seed fixture lost its ack-timeline row')

const acceptedDiff: ClauseDiff = {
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

describe('register-store (integration)', () => {
  let db: TestDb

  beforeAll(async () => {
    db = await startTestDb()
    await seedRegister(db.pool, acmeRegister)
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('loadRegister round-trips the seeded fixture, rows in fixture order', async () => {
    const reg = await loadRegister(db.pool, acmeRegister.artifactId)
    expect(reg).toEqual(acmeRegister)
  })

  it('loadRegister returns null for an unknown artifact', async () => {
    expect(await loadRegister(db.pool, 'nope')).toBeNull()
  })

  it('loadRow returns one row; null when missing', async () => {
    expect(await loadRow(db.pool, acmeRegister.artifactId, ACK.id)).toEqual(ACK)
    expect(await loadRow(db.pool, acmeRegister.artifactId, 'nope')).toBeNull()
  })

  it('applyAcceptedDiff writes text + status atomically and returns the row', async () => {
    const res = await applyAcceptedDiff(db.pool, acceptedDiff)
    expect(res.outcome).toBe('applied')
    if (res.outcome !== 'applied') return
    expect(res.row.clauseText).toBe(acceptedDiff.after.clauseText)
    expect(res.row.status).toBe('conforms')
    const reloaded = await loadRow(db.pool, acmeRegister.artifactId, ACK.id)
    expect(reloaded?.clauseText).toBe(acceptedDiff.after.clauseText)
    expect(reloaded?.status).toBe('conforms')
  })

  it('applyAcceptedDiff is stale when the before-state no longer matches (double-accept)', async () => {
    const res = await applyAcceptedDiff(db.pool, acceptedDiff)
    expect(res).toEqual({ outcome: 'stale' })
  })

  it('applyAcceptedDiff is missing for an unknown row', async () => {
    const res = await applyAcceptedDiff(db.pool, {
      ...acceptedDiff,
      rowId: 'nope',
    })
    expect(res).toEqual({ outcome: 'missing' })
  })

  it('re-seeding never clobbers an edited row', async () => {
    await seedRegister(db.pool, acmeRegister)
    const row = await loadRow(db.pool, acmeRegister.artifactId, ACK.id)
    expect(row?.clauseText).toBe(acceptedDiff.after.clauseText)
    const reg = await loadRegister(db.pool, acmeRegister.artifactId)
    expect(reg?.rows.length).toBe(acmeRegister.rows.length)
  })
})
