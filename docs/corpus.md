# Corpus & licensing

## What the corpus is

**State-enacted insurance statutes and regulations** — for example, a state's Unfair Claims Settlement Practices Act and its associated claims-handling regulations. Plus the public trail around them, which is where the golden eval set is mined:

- Department of Insurance **bulletins**
- **Market-conduct exam** findings
- **Consumer-complaint dispositions**

## Why it's clean to use

State-enacted statutes and regulations are **public domain as government edicts** — under the "edicts of government" doctrine (cf. _Georgia v. Public.Resource.Org_), the text of the law carries no copyright. Source from **official state-legislature text or established public-law mirrors**.

## The licensing trap to avoid

**Do not use the NAIC Model Laws compilation as the corpus.** The NAIC's branded compilation is copyrighted ("© NAIC, all rights reserved"). The _enacted_ version of substantially the same content, published by a state, is public domain — use that. The distinction is: a state's enacted code = public domain; a private body's compilation/annotation of model text = copyrighted.

## State selection — RESOLVED: California (see DECISIONS [D12](../DECISIONS.md))

**California, single state for v1.** The corpus is CA's enacted claims-handling law:

- **Statute:** California Insurance Code **§790.03** (Unfair Practices Act); **§790.03(h)** enumerates the unfair claims-settlement practices.
- **Regulations:** **Fair Claims Settlement Practices Regulations, 10 CCR §2695.1–2695.14** (Title 10 → Ch. 5 → Subchapter 7.5) — densely subsection-structured (§2695.3 documentation, §2695.5 communications, §2695.7 settlement standards, §2695.8 auto, §2695.9 property, §2695.11 life & disability, §2695.12 penalties).
- **Public trail (golden-set source):** CA DOI **market-conduct examination reports** (searchable portal, posted from July 2001) that **cite the §790.03 / 10 CCR §2695 sections allegedly violated** — so the ground-truth citations are regulator-authored — plus DOI bulletins/notices, Orders of the Commissioner, and legal opinions.

Chosen because the regulator's published exam trail is already in the `question → answer + cited subsection` shape the golden set needs (D5), and the deep section nesting gives clean citation metadata and exact-term tokens for hybrid retrieval (D3). **New York** (Ins. Law Art. 26 §2601 + Regulation 64 / 11 NYCRR 216 + DFS circular letters) is the designated **deferred** second state — additive on the same harness, not a rewrite.

## Ingestion notes

- Carry **section-level citation metadata** through ingestion (title / chapter / section / subsection), so every retrieved chunk and every generated citation can name its exact source.
- Section-aware splitting first, then contextual chunking (see [architecture.md](architecture.md)).

## Fallback

V1 already takes the single-state path (D12), so the multi-state→one-state narrowing is the default rather than a fallback. If even the full CA set (statute + all of 10 CCR §2695 + the bulletin/exam trail) gets noisy, **narrow further to the core claims-handling provisions** — §790.03(h) + 10 CCR §2695.5 / §2695.7 and the exam findings citing them — same harness, tighter corpus. Conversely, the additive expansion is adding **New York** as the second state.
