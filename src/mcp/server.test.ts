import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { acmeRegister } from '#/artifact'
import type { AnswerResult, ProposalResult } from '#/workbench'
import type { AuditRecord, ComplianceRegister } from '#/artifact'
import type { ProposeOutcome, RegisterOutcome } from '#/server'
import type { McpServices } from './services'
import { buildMcpServer } from './server'

const answered: AnswerResult = {
  kind: 'answered',
  question: 'q',
  answer: 'Acknowledge within 15 days.',
  claims: [
    {
      text: 'Acknowledge within 15 days.',
      citation: '10 CCR § 2695.5(e)(1)',
      quote: 'fifteen',
      chunkId: 'c1',
    },
  ],
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)(1)',
      heading: null,
      text: 'fifteen (15) calendar days',
      sourceUrl: 'https://law.test/x',
    },
  ],
  impact: [
    {
      rowId: 'ack-timeline',
      clauseRef: '§1.2',
      clauseText: '...20...',
      status: 'conflict',
      matches: [],
    },
  ],
  artifactId: acmeRegister.artifactId,
  route: { complexity: 'cheap', signals: [], iterations: 1 },
}

const proposed: ProposalResult = {
  kind: 'proposed',
  clauseRef: '§1.2',
  diff: {
    artifactId: acmeRegister.artifactId,
    rowId: 'ack-timeline',
    before: { clauseText: '...20...', status: 'conflict' },
    after: { clauseText: '...15...', status: 'conforms' },
    citations: [
      {
        jurisdiction: 'CA',
        instrument: '10 CCR',
        section: '2695.5',
        subsectionPath: ['e', '1'],
      },
    ],
    rationale: '15 days max.',
  },
  citations: [
    { citation: '10 CCR § 2695.5(e)(1)', sourceUrl: 'https://law.test/x' },
  ],
  lawPassages: [],
}

function fakeServices(over: Partial<McpServices> = {}): McpServices {
  return {
    ask: async () => answered,
    register: async (): Promise<RegisterOutcome> => ({
      ok: true,
      register: acmeRegister as ComplianceRegister,
    }),
    propose: async (): Promise<ProposeOutcome> => ({
      ok: true,
      result: proposed,
    }),
    audit: async (): Promise<AuditRecord[]> => [],
    ...over,
  }
}

async function connect(services: McpServices): Promise<Client> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  await buildMcpServer(services).connect(serverT)
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(clientT)
  return client
}

describe('buildMcpServer (in-memory protocol)', () => {
  let client: Client
  beforeEach(async () => {
    client = await connect(fakeServices())
  })

  it('lists exactly the four read + propose tools (no decide/write tool)', async () => {
    const { tools } = await client.listTools()
    const names = tools.map((t) => t.name).sort()
    expect(names).toEqual([
      'ask_compliance_question',
      'get_audit_trail',
      'get_compliance_register',
      'propose_clause_fix',
    ])
    expect(names).not.toContain('decide')
  })

  it('ask_compliance_question returns the AnswerResult as structuredContent + a text summary', async () => {
    const res = await client.callTool({
      name: 'ask_compliance_question',
      arguments: { question: 'How many days?' },
    })
    expect(res.structuredContent).toEqual(answered)
    expect((res.content as { type: string; text: string }[])[0].text).toContain(
      'Acknowledge within 15 days.',
    )
    expect(res.isError).toBeFalsy()
  })

  it('rejects a missing/oversized question via the input schema', async () => {
    const res = await client.callTool({
      name: 'ask_compliance_question',
      arguments: {},
    })
    expect(res.isError).toBe(true)
  })

  it('get_compliance_register defaults artifactId to the seeded register', async () => {
    let received: string | undefined
    const c = await connect(
      fakeServices({
        register: async (id) => {
          received = id
          return { ok: true, register: acmeRegister as ComplianceRegister }
        },
      }),
    )
    await c.callTool({ name: 'get_compliance_register', arguments: {} })
    expect(received).toBe(acmeRegister.artifactId)
  })

  it('propose_clause_fix maps a not_conflict outcome to an isError result', async () => {
    const c = await connect(
      fakeServices({
        propose: async () => ({
          ok: false,
          code: 'not_conflict',
          message: 'Only a clause in conflict can receive a proposed fix.',
        }),
      }),
    )
    const res = await c.callTool({
      name: 'propose_clause_fix',
      arguments: { artifactId: 'a', rowId: 'r' },
    })
    expect(res.isError).toBe(true)
    expect((res.content as { type: string; text: string }[])[0].text).toContain(
      'conflict',
    )
  })

  it('propose_clause_fix returns the ProposalResult as structuredContent', async () => {
    const res = await client.callTool({
      name: 'propose_clause_fix',
      arguments: { artifactId: 'a', rowId: 'ack-timeline' },
    })
    expect(res.structuredContent).toEqual(proposed)
    expect(
      (res.structuredContent as ProposalResult & { textDiff?: unknown })
        .textDiff,
    ).toBeUndefined()
  })

  it('get_audit_trail wraps the records array as structuredContent', async () => {
    const res = await client.callTool({
      name: 'get_audit_trail',
      arguments: { artifactId: 'a', rowId: 'r' },
    })
    expect(res.structuredContent).toEqual({ records: [] })
  })
})
