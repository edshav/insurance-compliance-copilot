# Architecture

Four layers. The shape was validated against mid-2026 best practice before any framework was chosen; this document is the engineering rationale, and [DECISIONS.md](../DECISIONS.md) is the decision log.

```text
                          ┌────────────────────────────────────────────┐
   regulatory corpus ───► │ INGEST                                     │
   (state statutes/regs)  │  parse → section-aware split →             │
                          │  CONTEXTUAL CHUNKING (prepend section ctx) │
                          └───────────────┬────────────────────────────┘
                                          ▼
                          ┌────────────────────────────────────────────┐
                          │ INDEX                                      │
                          │  embed → vector store (pgvector)           │
                          │  + BM25 / lexical index                    │
                          └───────────────┬────────────────────────────┘
                                          ▼
   ┌──────────────────────── AGENTIC RETRIEVAL LOOP ─────────────────────────┐
   │  decide what/when to retrieve · rewrite query · self-check sufficiency  │
   │                                                                         │
   │   hybrid retrieve (dense + sparse) → RRF fuse → RERANK → top passages   │
   │                              │                                          │
   │                              ▼                                          │
   │   generate answer w/ section-level CITATIONS → refuse-if-unsupported    │
   └─────────────────────────────┬───────────────────────────────────────────┘
                                 ▼
        ┌────────────────────────────────┐      ┌────────────────────────────┐
        │ AGENT / COPILOT UI             │      │ EVALS                      │
        │  generative-UI answer cards    │      │  golden Q&A → faithfulness │
        │  HITL accept/reject of a diff  │      │  + citation accuracy →     │
        │  tools: MCP · UI: AG-UI        │      │  CI quality gate           │
        └────────────────────────────────┘      └────────────────────────────┘

        everything traced: span-based, OpenTelemetry GenAI conventions
        (invoke_agent → chat → execute_tool, + retriever/reranker spans)
```

## Layer 1 — Retrieval

The load-bearing layer, and the one whose shape is locked up front (retrofit = rewrite).

- **Contextual chunking** — prepend a short section context to each chunk before embedding, so a chunk retrieved in isolation still carries which statute/section/subsection it belongs to. Critical for citation fidelity.
- **Hybrid retrieval** — dense vector similarity **and** BM25/lexical, fused via Reciprocal Rank Fusion. Statute codes and policy-clause tokens need exact-term matching that pure vector search misses; hybrid specifically outperforms vector-only in legal/regulatory text.
- **Reranking** — a reranker over the fused candidate set. Honest expectation: a _small incremental_ gain on top of contextual + hybrid, not the main lever.
- **Citations + refuse guard** — every answer threads section-level citations; when retrieval doesn't support an answer, the system refuses rather than guessing.
- **Agentic retrieval loop** — retrieval is a tool the agent invokes: it can rewrite/decompose the query, retrieve again, and self-check whether what it has is sufficient before answering. **Gate the agentic path by query complexity** so simple single-clause lookups don't pay the 3–10× token/latency cost.
- **Rejected:** GraphRAG for this corpus (evidence didn't hold up; hybrid covers the exact-match need).

## Layer 2 — Evals

See [evals.md](evals.md). Offline golden-set + faithfulness/citation + CI gate, built **after** error-analysis on real traces. The online/production tier is deferred (additive).

## Layer 3 — Agent / Copilot UI

- Generative-UI answer cards (cited passage + source links + impact view).
- HITL: the agent proposes a diff to a structured artifact; a human accepts/rejects before any write.
- **Protocol altitude is explicit:** tools/data exposed via **MCP**; the agent↔user surface via **AG-UI**. A **single tool-calling agent** is the right altitude — multi-_protocol_, not multi-_agent_.

## Layer 4 — Observability

- Span-based, hierarchical tracing (`invoke_agent → chat → execute_tool`) over the **OpenTelemetry GenAI semantic conventions** (vendor-neutral).
- Retrieval and reranking get **their own spans**, carrying retriever metadata (chunk id, similarity/rerank score, document version) so retrieval quality is debuggable from traces.

## Phase-1 core vs. deferred

| Build now (core)             | Deferred (additive, not a rewrite)              |
| ---------------------------- | ----------------------------------------------- |
| Full retrieval pipeline (L1) | Online/production eval tier + feedback flywheel |
| Offline evals + CI gate (L2) | Guardrail spans                                 |
| Generative UI + HITL (L3)    | Context / memory management                     |
| Span-based OTel tracing (L4) | Semantic caching · A2A                          |

The deferred items are documented in [DECISIONS.md](../DECISIONS.md) so the gaps read as deliberate scope.
