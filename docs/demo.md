# Demo walkthrough

A guided tour of the centerpiece loop — _question → cited law → grounded answer → flagged
clause → minimal diff → human approval → audit trail_ — captured from the **live deployment**:

**<https://insurance-compliance-copilot.edshav.workers.dev>**

Every screenshot below is real output from that URL (2026-06-14), running the full pipeline over
real Cloudflare Workers AI adapters routed through the authenticated `icc` AI Gateway — not mockups.
The corpus is California claims-handling law (Ins. Code §790.03 + 10 CCR §2695). You can reproduce
the whole walk by clicking the two seeded example questions on the page.

---

## 1 · The workbench

Ask a question in natural language. Two seeded examples sit below the box — one single-clause
lookup (cheap path) and one cross-section comparison (agentic path).

![The workbench landing page](demo/01-landing.png)

## 2 · A cited answer card

_"Within how many calendar days must an insurer acknowledge notice of a claim?"_

The card leads with the grounded answer, then breaks it into **verified claims**, each carrying the
exact section it cites. The `path: cheap · 1 round` badge shows the **query-complexity gate** routed
this single-clause lookup to the cheap path — one hybrid retrieve + rerank, no agentic loop.

Below the claims, the **Impact view** matches the cited law against the structured **compliance
register** — the rows that link each internal **SOP (standard operating procedure) clause** to the
statute that controls it. It surfaces a real **conflict**: SOP clause §1.2 acknowledges claims
"within 20 calendar days," but 10 CCR § 2695.5(e)(1) requires 15 — and 20 > 15, so the procedure is
out of compliance.

![A cited answer card with claims, citations, and the impact view](demo/02-answer-card.png)

## 3 · Provenance — every claim opens to its source

Each claim expands to the passage it was drawn from, with the **supporting span highlighted** and a
link to the official enacted text (Cornell LII). This is the citation-span verification made
visible: the cited span must actually exist in the source, not merely be well-formed.

![An expanded claim showing the cited passage with the supporting span highlighted](demo/03-claim-provenance.png)

## 4 · Propose a minimal fix (the HITL — human-in-the-loop — diff)

**Propose fix** on the conflict row asks the model for a _minimal_ revision that brings the clause
into conformance. The evidence is **server-grounded** — the controlling law text is fetched by
citation from the indexed corpus, never supplied by the client. The diff card shows:

- the **word-level change** (`within 20` → `immediately, but in no event more than fifteen (15) … later`),
- the `Conflict → Conforms` status transition the change carries,
- a **rationale** and the law it is **grounded in** (10 CCR § 2695.5(e)(1)), and
- **Accept / Reject** — nothing is written until a human decides.

![The proposed-fix diff card with a word-level diff and accept/reject controls](demo/04-diff-card.png)

## 5 · Human approval writes to the register

**Accept** writes the revision through a before-state-checked update (a stale proposal or
double-accept is refused with a 409; **reject writes nothing**). The clause flips to **Conforms**
and the new text is persisted.

![The accepted clause, now conforming, with a write confirmation](demo/05-accepted.png)

## 6 · An audit trail of the decision

Every decision (accept _or_ reject) is appended to a per-row **Decision history** — the change, its
citations, the verdict, and a timestamp — recorded atomically with the write. This is the
append-only record that makes the loop trustworthy.

![The decision history showing the accepted change, citation, and timestamp](demo/06-audit-trail.png)

## 7 · The refuse-if-unsupported guard

_"What minimum capital and surplus reserves must an insurer maintain to stay solvent?"_

Solvency reserves aren't in the claims-handling corpus, so retrieval finds no supporting passage.
Rather than guess, the copilot **refuses** — a first-class "No grounded answer" card that names what
the retrieved law does and doesn't cover. The refuse guard is a centerpiece, scored separately in
the [eval harness](evals.md) on an adversarial no-answer set.

![A first-class refusal card for an out-of-scope question](demo/07-refusal.png)

## 8 · The query-complexity gate + agentic loop

_"Compare the acknowledgement deadline in 2695.5 with the decision deadline in 2695.7."_

A cross-section comparison routes to the **agentic path** — `path: complex · multiple-sections,
comparison`. The "How this answer was assembled" timeline (streamed live over SSE — server-sent
events — while the answer builds) exposes the loop: **Routed → Planned 2 sub-queries → Researching
sources → Generating answer**.

> **Honest caveat.** This particular comparison still **refuses** — a known residual. Error-analysis
> labelled multi-clause / comparison framings as the weak spot ("Cluster-C" is that error-analysis
> failure-mode label — the claim-text↔quote entailment gap):
> retrieval lands single-section lookups at rank ≈1.0 but conceptual comparison framings score much
> lower, so the guard correctly declines rather than stitch an unsupported answer. It's tracked in
> [TECH_DEBT.md](../TECH_DEBT.md) and [DECISIONS.md](../DECISIONS.md) D5; the fix is a claim-text↔quote
> entailment scorer, not prompt-overfitting to one question. The screenshot is included _because_ it
> shows both the gate working and a real, documented limitation.

![The agentic-path provenance timeline and gate signals](demo/08-complex-path.png)

---

## Reproduce it yourself

- **Live:** click the two example chips at <https://insurance-compliance-copilot.edshav.workers.dev>,
  then expand a claim and run **Propose fix → Accept** on a conflict row.
- **MCP:** the read + propose capabilities are also exposed as **MCP** (Model Context Protocol — the
  open standard for exposing tools to AI clients) tools at `POST /api/mcp` — point
  `npx @modelcontextprotocol/inspector` (Transport = Streamable HTTP) at it and drive the same loop
  (`get_compliance_register` → `ask_compliance_question` → `propose_clause_fix`). There is no write
  tool — accept/reject stays a human action.
- **Locally:** `pnpm run db:setup && pnpm dev`, then open <http://localhost:3000> (set `FAKE_AI=1` in
  `.dev.vars` for the offline deterministic adapters). See [local-dev.md](local-dev.md).
