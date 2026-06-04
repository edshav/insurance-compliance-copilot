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

## State selection (open — see DECISIONS T6)

Pick **one or two states with a rich public trail** — enough bulletins, market-conduct findings, and complaint dispositions to build a real golden Q&A set. Favor states whose insurance code and regulator publications are cleanly available in full text.

## Ingestion notes

- Carry **section-level citation metadata** through ingestion (title / chapter / section / subsection), so every retrieved chunk and every generated citation can name its exact source.
- Section-aware splitting first, then contextual chunking (see [architecture.md](architecture.md)).

## Fallback

If a multi-state corpus sprawls and the eval set gets noisy, **narrow to one state's claims-handling regulations** — same harness, tighter corpus, golden set drawn from that state's bulletins and market-conduct findings.
