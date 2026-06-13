import { describe, expect, it } from 'vitest'
import {
  corpusCoverageViolations,
  coveragePolicyViolations,
  crossSetQuestionViolations,
  idUniquenessViolations,
  provenanceRefViolations,
  regressionRefViolations,
} from './golden-checks'
import {
  loadCorpusCitations,
  loadGolden,
  loadNoAnswer,
  loadSources,
  loadTraces,
} from './load'

describe('golden-set integrity + coverage (committed data)', () => {
  const golden = loadGolden().items
  const noAnswer = loadNoAnswer().items
  const corpus = loadCorpusCitations()
  const sourceIds = new Set(loadSources().map((s) => s.id))
  const traceIds = new Set(loadTraces().map((t) => t.traceId))

  it('every requiredCitation exists in the enacted corpus', () => {
    expect(corpusCoverageViolations(golden, corpus)).toEqual([])
  })
  it('ids are unique across both sets', () => {
    expect(idUniquenessViolations(golden, noAnswer)).toEqual([])
  })
  it('no question appears in both sets', () => {
    expect(crossSetQuestionViolations(golden, noAnswer)).toEqual([])
  })
  it('every regressionOf points at a captured trace', () => {
    expect(regressionRefViolations(golden, noAnswer, traceIds)).toEqual([])
  })
  it('every provenance.report is a known source or enacted-text', () => {
    expect(provenanceRefViolations(golden, noAnswer, sourceIds)).toEqual([])
  })
  it('satisfies the coverage policy', () => {
    expect(coveragePolicyViolations(golden)).toEqual([])
  })
})
