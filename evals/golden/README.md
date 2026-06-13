# Golden Q&A set + adversarial no-answer set

The credibility anchor of M3. Two tool-neutral JSON sets, scored separately by the
later metrics + Promptfoo slices:

- `golden.json` — answerable items (`question → referenceAnswer + requiredCitations + expectedFacts`).
- `no-answer.json` — adversarial items where the correct behavior is to refuse.
- `sources.json` — the CA DOI market-conduct exam reports mined for regulator-authored
  citations (URLs + sha256; the raw PDFs/text under `sources/` are gitignored).

## Sourcing

Citations are **regulator-authored** (mined from real CA DOI market-conduct documents
via `pnpm run eval:mine` — `curl` + `gs -sDEVICE=txtwrite`, deterministic, no LLM
paraphrase). Answer **values** are read from the enacted text in `corpus/ca/structured/`.
The report establishes _which_ section controls; the law supplies the precise answer.

Two documents back the answerable set, both citing `CIC §790.03(h)` + `10 CCR §2695`:

- `mcr-fair-plan-2022` — a CA DOI market-conduct examination report (property/fire
  claims), ~139 finding lines across §2695.3/.5/.7/.9 and §790.03(h).
- `doi-access-osc-auto-claims` — a CA DOI Order to Show Cause & Accusation (auto
  claims), pairing each `CIC §790.03(h)(N)` with its specific `CCR §2695.N`, including
  the §2695.8 auto-settlement standards.

The no-answer set needs **no** report — its items are deliberately outside the corpus.

## Provenance + audit status

`curatedBy: "agent"`, `humanAudited: false`. This set is **agent-mined** via deterministic
extraction + the `validate:golden` self-consistency checks. Unlike `evals/error-analysis/labels.json`
(AI-drafted, then **human-reviewed-and-attested** — `labeler: "human"`), the golden set's
fidelity audit is **deferred**: a human should spot-check that `referenceAnswer` / `expectedFacts`
values match the enacted text and that findings aren't fabricated, then flip `humanAudited: true`
(and record who/when here). The automated suite checks self-consistency, never fidelity.

## Coverage (this build)

- Answerable items: 32 · no-answer items: 12
- Report-backed: 31 / 32 (97%) · enacted-text-only: 1 / 32
- Category split: single-section 23 · multi-section 6 (floor 6) · register-clause 3
- Core spine covered: §2695.3, §2695.5, §2695.7, §2695.12, Cal. Ins. Code §790.03(h)
- Section-spread: no top-level section exceeds ⅓ of citation-touches (§2695.7 is the densest)
- No-answer spread: other-state 2, federal 2, different-domain 5, numeric-calc 2, not-in-corpus 1
- Regression seeds included: g-ack-timeline, g-penalties-tieback, g-full-timeline-overview,
  g-reg-ack-20-days (answerable) · na-ny-reg-64, na-fraud-log (no-answer)

`pnpm run validate:golden` enforces these structurally (CI-safe, no DB).
