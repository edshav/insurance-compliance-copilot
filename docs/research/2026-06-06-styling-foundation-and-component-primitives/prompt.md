# RESEARCH TASK: Best CSS styling foundation + accessible component-primitive layer for a

SolidJS / TanStack Start web app deployed on Cloudflare Workers (mid-2026).

## What we're building

An "agent-native review workbench" — the frontend of a citation-grounded regulatory-
compliance copilot over US insurance law. The UI is dense and document-centric, NOT a
marketing site. Its core surfaces are:

- Generative-UI "answer cards": rendered statute/regulation passages + source links +
  an impact view, streamed token-by-token from an LLM.
- A human-in-the-loop diff surface: the agent proposes a minimal diff to a STRUCTURED
  artifact (a compliance-register row / schedule field), which a human accepts/rejects.
- An audit trail of each decision.
  The product's whole pitch is provenance, citation accuracy, diff visibility, and
  reviewability. Accessibility (WAI-ARIA semantics, focus management, keyboard navigation)
  is therefore first-class, not cosmetic: dialogs, comboboxes/listboxes (citation pickers),
  and the diff/accept-reject controls must be correct.

## Locked technical context (do not re-litigate these)

- Framework: TanStack Start on SolidJS (@tanstack/solid-start + @tanstack/solid-router),
  Vite-based, full-document SSR + streaming. TypeScript.
- Agent/streaming layer: TanStack AI (@tanstack/ai + @tanstack/ai-solid).
- Host: Cloudflare Workers (Paid). Every request is a fresh V8 isolate — there is NO
  long-lived process and NO in-process warm state. Cold-path cost matters.
- Repo: single package, single deploy target.
- The scaffolder (`@tanstack/cli create --framework Solid --deployment cloudflare`)
  bundles Tailwind CSS v4 by DEFAULT and provides no flag to opt out.
- Maturity reality: TanStack Start's Solid target and TanStack AI are both PRE-1.0 /
  young. Several mainstream UI/AI libraries have DROPPED SolidJS support. Our stated
  engineering philosophy is "pin exact versions, minimize moving parts, keep the UI
  layer thin," because the credibility of the project depends on a stable build.
- Single developer building this as a portfolio/credibility piece — build velocity and
  a DEFENSIBLE, well-reasoned choice both matter. The decision will be recorded in a
  public, graded architecture-decision log, so the reasoning must withstand scrutiny.

## The decision to make

Pick the best-fit pairing of (1) a CSS/styling foundation and (2) an accessible
component-primitive layer, for THIS project on THIS stack. They are coupled — evaluate
them together, not in isolation.

## Candidates to evaluate (and surface any strong option I've missed)

CSS foundation: - Tailwind CSS v4 (CSS-first @theme config, @tailwindcss/vite, zero-runtime) [the
scaffolder default] - CSS Modules / scoped vanilla CSS (Vite-native) - UnoCSS (atomic, Tailwind-compatible) - Panda CSS (build-time, type-safe tokens + recipes, zero-runtime) - vanilla-extract (typed, zero-runtime CSS-in-TS)
Accessible component primitives for SolidJS: - Kobalte (@kobalte/core) — unstyled accessible primitives, Radix-for-Solid - Ark UI (Solid adapter) + optionally Park UI presets - corvu — Solid UI primitives - solid-aria — React-Aria port for Solid - hand-rolled primitives

## Evaluation criteria — weight by relevance to the constraints above

1. SolidJS support specifically (mid-2026): is it actively maintained FOR SOLID (not
   just React)? Last release date, commit cadence, open-issue health, SolidJS-version
   compatibility. Treat "supports Solid as an afterthought / stale Solid adapter" as a
   serious negative.
2. Edge/zero-runtime fit for Cloudflare Workers: does it ship a runtime styling engine
   into the cold path, or compile to static CSS / minimal behavior JS? SSR-streaming
   compatibility.
3. Accessibility coverage: WAI-ARIA correctness, focus trapping, keyboard nav, for
   dialogs / combobox / listbox / disclosure — the components this workbench needs.
4. Maintainability for DENSE components: how each option handles the "utility-class
   soup" readability concern in complex citation-card and diff components (component
   extraction, recipes/variants, scoped CSS, etc.).
5. Integration risk on the EXACT stack: known issues or breakages with Tailwind v4 +
   Vite + SolidJS + TanStack Start + Cloudflare Workers. Cite real bug reports/threads
   where they exist.
6. Build velocity for a single developer, and lock-in / migration cost if we later
   need to switch.

## Required output

- A ranked recommendation of the single best (CSS foundation × component-primitive)
  PAIRING for this project, with explicit trade-offs.
- A short evidence table per library: SolidJS maintenance status, last release (date),
  zero-runtime? (Y/N), a11y coverage, and a one-line risk note — each with a citation
  (GitHub repo/releases/issues, official docs, or dated discussion).
- Specifically adjudicate: "ratify the scaffolder's Tailwind v4 + add Kobalte" vs. the
  best alternative — is keeping the default the right call, or is there a materially
  better fit given the edge + pre-1.0-Solid + a11y-first constraints?
- A fallback/contingency if the recommended primitive library proves unstable on the
  pre-1.0 Solid target.
- Flag any claim where current evidence is thin or conflicting rather than guessing.
