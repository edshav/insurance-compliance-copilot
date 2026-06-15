# Architecture

Four layers. The shape was validated against mid-2026 best practice before any framework was chosen; this document is the engineering rationale, and [DECISIONS.md](../DECISIONS.md) is the decision log.

```mermaid
flowchart TB
    corpus["Regulatory corpus<br/>CA Ins. Code §790.03 + 10 CCR §2695"]

    subgraph L1["① Retrieval"]
        direction TB
        ingest["Ingest · section-aware split<br/>· contextual chunking"]
        index["Index · embed → pgvector<br/>+ BM25 / Postgres FTS"]
        retrieve["Hybrid retrieve · dense + sparse<br/>· RRF fuse → rerank"]
        generate["Generate w/ section citations<br/>· refuse-if-unsupported guard"]
        ingest --> index --> retrieve --> generate
        generate -.->|"agentic loop, gated by complexity"| retrieve
    end

    corpus --> ingest

    subgraph L2["② Evals"]
        gate["Golden Q&A → faithfulness +<br/>citation accuracy → CI gate<br/>· error-analysis-first"]
    end

    subgraph L3["③ Agent / Copilot UI"]
        cards["Generative-UI answer cards<br/>· HITL accept/reject of a diff<br/>· tools: MCP · stream: SSE"]
    end

    generate --> cards
    generate --> gate

    obs["④ Observability<br/>OTel GenAI spans → Langfuse"]
    L1 -.->|traced| obs
    L3 -.->|traced| obs
```

<details>
<summary>Plain-text version (for terminal / CLI readers)</summary>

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
        │  tools: MCP · stream: SSE      │      │  CI quality gate           │
        └────────────────────────────────┘      └────────────────────────────┘

        everything traced: span-based, OpenTelemetry GenAI conventions
        (invoke_agent → chat → execute_tool, + retriever/reranker spans)
```

</details>

## Layer 1 — Retrieval

The load-bearing layer, and the one whose shape is locked up front (retrofit = rewrite).

- **Contextual chunking** — prepend a short section context to each chunk before embedding, so a chunk retrieved in isolation still carries which statute/section/subsection it belongs to. Critical for citation fidelity.
- **Hybrid retrieval** — dense vector similarity **and** BM25/lexical, fused via Reciprocal Rank Fusion. Statute codes and policy-clause tokens need exact-term matching that pure vector search misses; hybrid specifically outperforms vector-only in legal/regulatory text. _(Landed: `retrieve()` in `src/retrieval/retrieve` fuses `denseSearch` + `sparseSearch` via RRF on rank, then reranks (`@cf/baai/bge-reranker-base`, with a deterministic fake for CI); the cheap path of the gate — the agentic loop, citations, and refuse guard are later slices.)_
- **Reranking** — a reranker over the fused candidate set. Honest expectation: a _small incremental_ gain on top of contextual + hybrid, not the main lever.
- **Citations + refuse guard** — every answer threads section-level citations; when retrieval doesn't support an answer, the system refuses rather than guessing.
- **Agentic retrieval loop** — retrieval is a tool the agent invokes: it can rewrite/decompose the query, retrieve again, and self-check whether what it has is sufficient before answering. **Gate the agentic path by query complexity** so simple single-clause lookups don't pay the 3–10× token/latency cost: single-clause / single-entity lookups take the cheap path (one hybrid retrieve + rerank, **no loop, no rewrite**); multi-clause, cross-reference, or sufficiency-uncertain queries escalate to the loop. A lightweight TF-IDF/SVM classifier suffices (legal queries route well). Full routing rule in [DECISIONS.md](../DECISIONS.md) D3. _(Landed: `src/retrieval/loop` — a pure heuristic `classifyComplexity` gate routes single-clause queries to the cheap path and multi-section / cross-reference / comparison queries to `answerQuestion`, an orchestrated loop that decomposes the query, accumulates deduped passages, self-checks sufficiency, and re-retrieves follow-ups (bounded by max-iterations + a no-progress guard) before the unchanged refuse-guarded generate. The loop runs on the orchestrated substrate with a swappable `LoopReasoner` (fake / Workers AI); the Gemini tool-calling substrate is the M3 swap, D18.)_
- **Rejected:** GraphRAG for this corpus (evidence didn't hold up; hybrid covers the exact-match need).

## Layer 2 — Evals

See [evals.md](evals.md). Offline golden-set + faithfulness/citation + CI gate, built **after** error-analysis on real traces. The online/production tier is deferred (additive).

## Layer 3 — Agent / Copilot UI

- Generative-UI answer cards (cited passage + source links + impact view).
- HITL: the agent proposes a diff to a structured artifact; a human accepts/rejects before any write.
- **Protocol altitude is explicit:** tools/data exposed via **MCP**; the agent↔user surface streams pipeline step events (route → plan → retrieve → assess → generate → verify) over a hand-built fetch-native SSE endpoint (`POST /api/answer/stream`), delivering the verified card whole on completion — **no `@tanstack/ai` dependency** (verify-then-emit, not token streaming; see [DECISIONS.md](../DECISIONS.md) D28, refining D17). `@tanstack/ai` + `useChat()` remain the deferred path (AG-UI-compliant drop-in; see D9/D16/D17). A **single tool-calling agent** is the right altitude — multi-_protocol_ (MCP remains the one standardized protocol), not multi-_agent_.

## Layer 4 — Observability

- Span-based, hierarchical tracing (`invoke_agent → chat → execute_tool`) over the **OpenTelemetry GenAI semantic conventions** (vendor-neutral). As built, this hierarchy is **hand-instrumented** in `src/observability` (root per request → child per pipeline stage → grandchild per tool/retrieval call) and exported to **Langfuse** OTLP — see [DECISIONS.md](../DECISIONS.md) D27 and [observability.md](./observability.md) for the implemented detail. TanStack AI's `otelMiddleware` is an **additive drop-in** for when the TanStack AI surface lands (D9/D17/D27 lineage): it emits the same conventions natively and layers on without reworking the hand-instrumented spans. The vendor _backend_ stays open (T5).
- Retrieval and reranking get **their own spans**, carrying retriever metadata (chunk id, similarity/rerank score, document version) so retrieval quality is debuggable from traces.
- **Token-usage / cost spans** — _not_ captured as built: the `RawGeneration` type drops the Workers AI usage block, so `gen_ai.usage.*` attributes aren't emitted (`gen_ai.response.refused` stands in as the per-generation outcome signal). Capturing `gen_ai.usage.*` once the generation path surfaces token counts is a near-free additive step that would make per-query cost visible from traces and pair with the complexity gate's cost story — see [observability.md](./observability.md).
- **Spec caveat:** the OTel GenAI semantic conventions are still in **Development / experimental** status as of mid-2026 (agent/framework spans especially). **Pin the semconv version** and set `OTEL_SEMCONV_STABILITY_OPT_IN`; treat attribute names as subject to change. A managed risk, not a blocker.

## Phase-1 core vs. deferred

| Build now (core)             | Deferred (additive, not a rewrite)              |
| ---------------------------- | ----------------------------------------------- |
| Full retrieval pipeline (L1) | Online/production eval tier + feedback flywheel |
| Offline evals + CI gate (L2) | Guardrail spans                                 |
| Generative UI + HITL (L3)    | Context / memory management                     |
| Span-based OTel tracing (L4) | Semantic caching · A2A                          |

The deferred items are documented in [DECISIONS.md](../DECISIONS.md) so the gaps read as deliberate scope.
