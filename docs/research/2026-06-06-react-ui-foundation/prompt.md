# Research prompt — React UI foundation, component layer, and agent‑UI surface for an agent‑native compliance workbench (TanStack Start · React · Cloudflare Workers)

> Paste everything below the line into a fresh claude.ai research/deep‑research chat. It is self‑contained — it encodes the project constraints, the candidate field, and the weighted criteria so the run can't drift into generic, off‑stack, or Next.js‑on‑Node advice. The deliverable is an ADR‑grade report I will fold into `DECISIONS.md` as a new honest decision entry.

---

## Role

You are a senior front‑end architect advising a **solo developer** building a credibility‑first demo. The output of this research will be cited in a _graded, kept‑honest architecture decision log_, so every load‑bearing claim must be backed by a **dated primary source** (official docs, GitHub issue/PR with number, changelog, or npm), and you must **verify current (2026) versions and maintenance status yourself** rather than trusting training data. Where evidence conflicts, say so.

## The decision to make

I'm choosing the UI foundation for a **TanStack Start (React)** app deployed to **Cloudflare Workers**, from scratch. I need a coherent recommendation across **three interlocking sub‑decisions**:

1. **CSS / styling foundation** — _fully open, no incumbent._ Evaluate every option on equal footing.
2. **Component layer shape** — the real fork: **(A) unstyled/headless accessible primitives + the chosen CSS foundation**, _or_ **(B) a batteries‑included styled component library**. Recommend the shape **and** the specific library.
3. **Agent ↔ user UI surface** — for the generative‑UI answer cards + human‑in‑the‑loop diff approval: **build on TanStack AI's typed SSE streaming**, _or_ **adopt AG‑UI + CopilotKit's React components**?

These three interlock — do **not** pick three independent winners. Recommend a **coherent stack**. (Examples of how they couple: shadcn/ui = Radix primitives + Tailwind; Park UI / Chakra v3 = Ark UI + Panda CSS; Mantine = self‑contained components + CSS Modules. A CopilotKit surface implies different generative‑UI ergonomics than hand‑building cards on a primitive lib.)

## Project context (fixed — treat as constraints, not open questions)

- **What it is:** a citation‑grounded regulatory‑compliance copilot over public‑domain US insurance law (California: Ins. Code §790.03 + 10 CCR §2695). The centerpiece loop is _question → cited law → grounded answer → flagged clause → minimal **diff to a structured compliance artifact** → human accept/reject → audit trail._ It's a RAG + evals backend plus an **agent‑native review workbench** UI.
- **Framework (fixed):** **TanStack Start on React** (`@tanstack/react-start` + `@tanstack/react-router`) — Vite‑based, full‑document SSR + streaming + server functions. Not Next.js. Do **not** assume Next.js‑specific or App‑Router/RSC behavior unless you verify TanStack Start (React) actually supports it.
- **Host (fixed):** **Cloudflare Workers** (`workerd` runtime, via `@cloudflare/vite-plugin`, `nodejs_compat`). **Every request is a fresh V8 isolate — there is no long‑lived Node process and no in‑process state.** This is the single most discriminating constraint (see hard filters).
- **AI layer (fixed vendor):** the project's AI SDK is **TanStack AI** (`@tanstack/ai` + `@tanstack/ai-react` `useChat`‑style hooks), provider‑agnostic, talking to **Google Gemini** (full agentic loop) + co‑located **Cloudflare Workers AI** (cheap path), with **MCP** as the one standardized tool protocol (provider‑routed) and OpenTelemetry GenAI tracing via TanStack AI's `otelMiddleware`. **Do not silently swap the AI SDK vendor.** Sub‑decision (3) is about the _surface_ (AG‑UI/CopilotKit vs TanStack AI streaming), not replacing TanStack AI — unless you find a compelling, evidence‑backed reason, in which case state it as an explicit reversal **with its cost**.
- **Philosophy (fixed):** _pin exact versions, minimize moving parts._ Fewer abstraction layers in the cold path beat more components. Accessibility is **first‑class** — a reviewer of the decision log will probe for WAI‑ARIA APG violations, so proven a11y conformance is load‑bearing, not nice‑to‑have. Reversibility matters: prefer choices where a later swap of one layer doesn't force a rewrite of the others.

## The actual UI surfaces this app must build (ground every recommendation in these)

- **Streaming answer card** — renders LLM tokens incrementally with **inline section‑level citations** (clickable through to the exact statute subsection, e.g. `10 CCR §2695.7(b)(1)`). This is generative UI: structured tool results rendered as cards, not just a chat bubble.
- **Citation picker / statute autocomplete** — a **Combobox over a Listbox** for searching/selecting CA Ins. Code §790.03 + 10 CCR §2695 sections. Full keyboard + screen‑reader correctness required.
- **Document ↔ diff split view** — **resizable panes** showing the source artifact next to the agent‑proposed **diff** (line gutters, change markers).
- **Human‑in‑the‑loop accept/reject control** — on the proposed diff to a _structured_ artifact (a register row / a schedule field — not loose prose). Maps to the audit trail.
- **Audit‑trail navigation** — a list/tree/nav of past proposals + their accept/reject + citations.
- **Supporting primitives** — Dialog/modal (focus management), Toast (write confirmations), Toggle/ToggleGroup, Tooltip.

So the component set the winner must cover well: **Combobox/Listbox, Dialog, NavigationMenu (or Tree), ToggleGroup, Toast, Tooltip, Resizable split pane**, plus a clean path to **hand‑built generative‑UI cards** and a **diff view**.

## Hard filters (a candidate that fails any of these is disqualified or must carry an explicit, cited mitigation)

1. **Edge‑runtime safe on Cloudflare Workers.** Must compile to **zero‑runtime / build‑time CSS** (or otherwise be proven safe on `workerd`). **Runtime CSS‑in‑JS (Emotion, styled‑components, Ant's `@ant-design/cssinjs`, etc.) is a strong negative** — verify which engine each _current_ version actually uses (several libraries have migrated; some haven't). **No Node‑only transitive deps in the worker bundle** — a known example of this class of problem is vanilla‑extract pulling `chalk` → `os`/`tty` into the bundle; check for it on every candidate and cite issues.
2. **SSR + streaming correct on TanStack Start (React) + Workers.** Server‑renders and hydrates cleanly through `workerd`; supports streamed SSR. Cite any known TanStack‑Start/React + Cloudflare SSR breakage (open or closed) per candidate.
3. **WAI‑ARIA APG conformance** for the interactive components above (especially Combobox/Listbox keyboarding, Dialog return‑focus + scroll‑lock, ToggleGroup semantics). Headless‑but‑accessible counts; "looks accessible" does not.
4. **React 19 compatible** (verify) and actively maintained.

## Candidate field (seed list — verify current status, add anything strong I've missed, disqualify with reasons)

**CSS / styling foundations:**

- Tailwind CSS v4 (`@tailwindcss/vite`, Oxide, zero‑runtime utility)
- Panda CSS (build‑time codegen, zero‑runtime, type‑safe recipes/patterns)
- StyleX (Meta; atomic, build‑time, type‑safe) — verify Vite/TanStack‑Start/Workers integration maturity
- vanilla‑extract (zero‑runtime CSS‑in‑TS) — verify the `chalk`/Node‑dep‑in‑bundle Workers problem on current versions
- CSS Modules (Vite‑native, zero‑runtime) — viable as foundation _and/or_ escape hatch
- UnoCSS (atomic, Tailwind‑compatible presets)
- Pigment CSS (MUI's zero‑runtime engine) — verify status/stability
- Linaria — verify maintenance
- Runtime CSS‑in‑JS (Emotion / styled‑components) — include only to evaluate against filter 1

**Headless / unstyled accessible primitives (React):**

- Radix UI Primitives (`radix-ui`) — verify current **maintenance/stewardship** and release cadence
- React Aria Components (`react-aria-components`, Adobe)
- Base UI (`@base-ui-components/react`, the Radix + MUI team effort) — verify version / stability (was early)
- Ark UI React (`@ark-ui/react`, Zag.js state machines) — broad set incl. TreeView/Splitter/DatePicker/TagsInput
- Headless UI (`@headlessui/react`, Tailwind Labs) — verify component coverage (Combobox?)

**The shadcn/ui pattern** — copy‑in components you _own_ (not a dependency), built on a primitive lib + Tailwind. Verify current state: Tailwind v4 + React 19 support, and whether non‑Radix registries (React Aria / Base UI) exist. Evaluate as its own option (the "you own the code" tradeoff cuts both ways for a solo dev).

**Batteries‑included styled component libraries:**

- Mantine (verify it's on CSS Modules + CSS vars now, Emotion dropped) — very broad: tables, dates, forms, notifications, spotlight
- Chakra UI v3 (verify it's rebuilt on Ark UI + Panda, zero‑runtime)
- Park UI (Ark UI + Panda design‑system layer)
- HeroUI (formerly NextUI; Tailwind + React Aria under the hood) — verify Tailwind v4 status
- Radix Themes (styled layer over Radix)
- MUI / Material UI — verify default engine (Emotion vs Pigment) against filter 1
- Ant Design — verify runtime CSS‑in‑JS against filter 1

**Agent ↔ user UI surface:**

- **TanStack AI on React** (`@tanstack/ai` + `@tanstack/ai-react`) — typed SSE streaming, tool calling, `otelMiddleware` tracing. Generative‑UI cards + HITL would be hand‑built on the chosen component lib.
- **AG‑UI protocol** (`@ag-ui/core` / `@ag-ui/client`) **+ CopilotKit React** (`@copilotkit/react-core`, `@copilotkit/react-ui`) — prebuilt + headless agent UI, **generative UI** (render tool calls), and **HITL** primitives, plus a standardized agent‑UI protocol. Verify: how it coexists with **TanStack AI / Gemini / MCP / Workers** (does adopting it imply replacing or wrapping TanStack AI? what runs on the edge vs needs a runtime?), and whether its HITL/generative‑UI primitives genuinely beat hand‑building the diff‑approval card on a primitive lib.

## Weighted evaluation criteria (apply in roughly this order)

1. **Cloudflare Workers edge correctness** (zero‑runtime CSS, no Node‑only bundle deps, fresh‑isolate cold‑path cost) — _gating._
2. **TanStack Start (React) SSR + streaming correctness** — _gating._
3. **WAI‑ARIA / a11y conformance** for the specific components above — _load‑bearing (graded)._
4. **Coverage of the actual workbench surfaces** + fit for **streaming generative‑UI cards** and the **diff/split view**.
5. **Maintenance health** — last release date, cadence, issue tracker, stewardship, React 19 support.
6. **Minimize moving parts** — codegen steps, runtime weight, abstraction layers (e.g. state‑machine adapter vs direct), dep count. Fewer is better.
7. **Bundle size / cold‑start cost** at the edge.
8. **Reversibility** — can one layer be swapped later without forcing the others (e.g. CSS foundation independent of primitives)?
9. **Design quality / theming ergonomics** (dark mode, design tokens, polish) — secondary, but it _is_ a demo.

## Required deliverable shape (match this structure — it mirrors how we write decision entries)

1. **TL;DR** — the recommended **coherent stack** as one line: _CSS foundation + component‑layer shape & library + agent‑UI surface_, plus the single strongest reason and the single biggest risk.
2. **The real contest, adjudicated.** Identify the _actual_ close call(s) (e.g. primitives‑vs‑component‑library; Radix vs React Aria vs Base UI vs Ark UI; TanStack AI streaming vs CopilotKit) and slow down there with an honest for/against. Don't pad the obvious eliminations.
3. **Comparison tables** with, per candidate: **last release (date)**, **styling engine (runtime vs zero‑runtime)**, **a11y basis**, **component coverage vs the list above**, **Workers/SSR risk**.
4. **"Known sharp edges on this exact stack"** — a table of concrete issues (with **GitHub issue/PR numbers + open/closed status + the implication**) for the recommended stack: TanStack Start (React) + Cloudflare Workers + the chosen CSS + primitives + agent surface. This is where real CF‑Workers SSR breaks tend to hide — find them.
5. **Maintainability for dense components** — concretely, how to keep the citation cards / diff view from becoming unmaintainable (token centralization, component extraction, variant management e.g. `cva`/`tailwind-variants`/Panda recipes, where a CSS Module escape hatch is right for the diff‑gutter math).
6. **Staged recommendation** — _Day‑1 install_ (exact packages, pinned), _build the surfaces_ (which component for each surface above), and _tripwires that flip the decision_ (the specific conditions under which you'd switch CSS foundation, primitive lib, or agent surface).
7. **Fallback** — the second‑choice stack and how cheap the swap is.
8. **Caveats / conflicting evidence** — anything you couldn't fully verify; where sources disagreed.

## Anti‑drift guardrails

- The framework is **TanStack Start on React deployed to Cloudflare Workers (`workerd`)** — not Next.js, not a Node server, not Vite‑SPA. Reject or flag anything that only works on Next.js/Node or assumes RSC unless TanStack Start (React) verifiably supports it.
- The project's AI SDK is **TanStack AI**; refer to it by that name. The agent‑UI sub‑decision is about the _surface_, not replacing the SDK (unless you make an explicit, costed case).
- It's a **solo dev** building a **credibility‑graded** artifact: favor **proven a11y + fewer moving parts** over breadth or novelty. A library you can file a bug against and that ships beats a broader one that's stalled.
- **Cite primary sources, dated, with version/issue numbers.** Distinguish "verified" from "inferred." Don't borrow benchmark/marketing claims as fact.
