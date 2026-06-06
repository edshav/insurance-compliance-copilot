# ADR: UI Foundation Stack for the CalCompliance Copilot (TanStack Start on Cloudflare Workers)

## TL;DR

- **Recommended coherent stack:** **Tailwind CSS v4 (`@tailwindcss/vite`) + shadcn/ui registry on the Radix-primitive variant (`radix-ui` unified package) + TanStack AI streaming (`@tanstack/ai` 0.28.0 + `@tanstack/ai-react` 0.15.4 + `@tanstack/ai-react-ui` 0.8.6 headless) as the agent surface.** Single strongest reason: every layer is zero-runtime CSS or pure-JS state and demonstrably ships on `workerd` today via `@cloudflare/vite-plugin`; you own the component code; and the AG-UI wire is preserved so CopilotKit remains a future drop-in, not a current commitment. Single biggest risk: Radix Primitives' release velocity has visibly slowed under WorkOS stewardship — mitigated by shadcn/ui's March 2026 CLI v4 `--base` flag, which lets you swap the primitive layer to Base UI via `shadcn@latest init --base base-ui` without re-skinning the app (per `ui.shadcn.com/docs/changelog/2026-03-cli-v4`: _"Pick your primitives. Use --base to start a project with Radix or Base UI."_).
- **Component-layer shape:** **Headless primitives + your own Tailwind code** (the shadcn pattern) rather than a batteries-included styled library. Mantine and Chakra v3 fail or compromise the Workers/zero-runtime gate in default form; HeroUI v3 (React Aria + Tailwind v4, currently **v3.1.0**) is the credible batteries-included fallback if you later decide component breadth is worth a hard dependency.
- **Agent surface:** **Build on `@tanstack/ai`'s typed SSE streaming with its headless React UI primitives**, not CopilotKit's `@copilotkit/react-ui`. TanStack AI is AG-UI-compliant in both directions (per the May 17, 2026 TanStack blog post by Alem Tuzlak, _"TanStack AI is the first SDK to ship full bidirectional client-to-server and server-to-client compliance against the AG-UI 0.0.52 spec"_), so if CopilotKit's generative-UI and HITL ergonomics later prove worth it, the wire protocol does not change. Adopting `@copilotkit/runtime` _today_ would add a second Node-shaped server runtime that is not documented to run on `workerd` and has an open Cloudflare-incompatibility bug (`pino` redact, CopilotKit issue **#2355**, still open).

---

## 1. The Real Contest, Adjudicated

Most of this decision is unforced once the constraints are taken seriously. The genuine close calls are exactly three.

### 1a. Tailwind v4 vs Panda CSS as the CSS foundation

Both are zero-runtime, both have a first-party Vite plugin (`@tailwindcss/vite`; `@pandacss/dev` PostCSS or Vite). Both produce static CSS that ships cleanly on `workerd`. The honest case for Panda is the strongest non-Tailwind case here:

- Panda gives you **typed `recipes` and `slot recipes` with build-time variants** — the exact pattern you'll want for the citation card, the diff gutter, and the audit-trail row.
- Panda is the styling layer Chakra v3 was rebuilt on, and the one the Chakra team continues to invest in. The Panda CHANGELOG entry for 1.8.0 (Jan 3, 2026) on `github.com/chakra-ui/panda/blob/main/CHANGELOG.md` adds a first-party MCP server: _"Added a new MCP server that exposes tools for AI agents. New command: `panda init-mcp`. Available tools: `get_tokens`, `get_semantic_tokens`, `get_recipes`, …"_
- Panda's `styled-system` codegen output is a real ergonomic upgrade over `tailwind-variants` for slot-heavy components.

The case against Panda for _this specific project_:

- **The codegen step is an extra cold-path moving part.** You commit `styled-system/` or you regenerate on each CI build. With a solo dev and a Workers cold start that is already tight, that's one more thing that can go wrong on a graded reviewer's machine.
- **shadcn/ui's distribution gravity is on Tailwind.** Park UI (Ark UI + Panda) exists, but it is a smaller registry, and the March 2026 shadcn CLI v4 explicitly offers Radix _or_ Base UI primitives under Tailwind, not Panda.
- **For inline-citation rendering, a few utility classes per token beats authoring a recipe.** Token centralization can be done in Tailwind v4's `@theme` block, which is itself standard CSS (per `tailwindcss.com/blog/tailwindcss-v4`: _"shift from configuring your project in JavaScript to configuring it in CSS"_).

**Verdict: Tailwind v4.** The "fewer moving parts" guardrail decides it. Panda is the right second-place pick.

UnoCSS, StyleX, vanilla-extract, Pigment CSS, Linaria, and runtime CSS-in-JS are eliminated under hard filters or low maintenance velocity — see the disqualification table in §2.

### 1b. Radix vs Base UI vs React Aria as the primitive layer

This is the most defensible call in the document and the one that most affects accessibility credibility.

- **Radix Primitives** are the incumbent under shadcn/ui, maintained by WorkOS (the `radix-ui/primitives` GitHub repo footer reads _"Copyright © 2022-present WorkOS"_). The slowdown is no longer a rumor: per shadcnblocks.com (2026), _"Radix was acquired by WorkOS, and there's a growing sense in the community that it has peaked. Updates have slowed, and many developers doubt it's going to meaningfully improve from here"_ (shadcnblocks.com/blog/introducing-base-ui-and-component-styles). The unified `radix-ui` package exists but [issue #3854](https://github.com/radix-ui/primitives/issues/3854) (open, Apr 14, 2026) shows it lags behind the individual `@radix-ui/react-*` packages and can produce duplicated transitive deps. That is a packaging quibble, not a correctness defect — but it is a real signal.
- **Base UI** went **1.0.0 stable on Dec 11, 2025** and is at **v1.5.0 (May 19, 2026)**, with the package renamed `@base-ui-components/react` → `@base-ui/react` (PR #3462). It is built and staffed by the MUI team (founders include the original Radix author, per InfoQ's coverage of the 1.0 release). It explicitly supports Combobox, Autocomplete, Select, OneTimePasswordField, Drawer, and Toast — i.e. it actually covers the workbench surfaces.
- **React Aria Components** is at **v1.18.0 (early June 2026)**, with v1.17.0 (Apr 14, 2026) consolidating 90% of dependencies into the `react-aria` monopackage. It is Adobe-staffed and has the deepest a11y testing pedigree of the three. Its API surface is _hook-first_, which means more code per component but the most control.

The real fork: **copy-in code (shadcn/ui) or hard-dep components (Base UI / Radix directly / React Aria via HeroUI)?**

For a credibility-graded solo demo over public-domain statute, **copy-in wins** because:

1. You can show the reviewer the exact ARIA wiring in your own repo. There is no "library upgrade" magic between you and APG conformance.
2. You can swap the underlying primitive via shadcn CLI v4's `--base` flag (Mar 2026) without rewriting your styled wrappers.
3. The Radix-velocity risk gets neutralized: if a Radix bug blocks you mid-build, the migration to Base UI is officially supported by shadcn — not a fork.

**Verdict: shadcn/ui pattern with the `radix-ui` unified package today, with the explicit pre-approved escape hatch to Base UI primitives.** Use React Aria _only_ if the reviewer's accessibility audit lights on something Radix can't easily fix (the typical Combobox/typeahead/selection-announcement region).

### 1c. TanStack AI streaming vs CopilotKit (`@copilotkit/react-ui`) as the agent surface

The single most consequential question. CopilotKit is genuinely impressive: prebuilt chat UI, generative-UI primitives, HITL approval components, an Inspector panel for debugging, and it is the steward of the AG-UI protocol. The promise of swapping `<CopilotKitProvider>` in and having the diff-approval card "just work" is real for the typical Next.js + Node deployment.

The case **against** CopilotKit for this exact stack:

- **CopilotRuntime is a Node-shaped server.** Its built-in-agent quickstart prerequisites list Node.js 20+; while marketing copy mentions Cloudflare Workers, [issue #2355 "Cloudflare Support"](https://github.com/CopilotKit/CopilotKit/issues/2355) is **OPEN** (filed Aug 25, 2025, reproduced with `@copilotkit/runtime@1.10.2` on `@opennextjs/cloudflare`; reporter's most recent comment: _"Issue is still open"_) and surfaces a `pino` redact incompatibility with workerd: `Error: pino – redact paths array contains an invalid path (pid)`. A prior PR attempt (#1145, _"removes redact from pino as it breaks in cloudflare"_) did not fully fix it. A workerd discussion (#3423) notes _"pino transports make no sense in workerd because in workerd executions are short-lived."_ This is exactly the class of edge-runtime defect the hard filters require you to avoid.
- **The wire is already AG-UI.** Per Alem Tuzlak's May 17, 2026 TanStack blog post on `tanstack.com/blog/ag-ui-compliance`: _"TanStack AI is now fully AG-UI compliant in both directions… TanStack AI is the first SDK to ship full bidirectional client-to-server and server-to-client compliance against the AG-UI 0.0.52 spec."_ The wire-protocol cost of choosing TanStack-streaming-now-and-CopilotKit-UI-later is zero.
- **Adopting CopilotKit's runtime would silently replace the SDK.** Even using CopilotKit "factory mode" with the `type: "tanstack"` adapter (per `docs.copilotkit.ai/backend/custom-agent`) wraps `chat({ adapter: openaiText(...), ... })` from `@tanstack/ai` _inside_ `CopilotRuntime` + `createCopilotEndpoint`. That is a second event loop, a second observability surface, and a second host of Node-shaped middleware (pino, historically GraphQL deps) sitting in front of `workerd`. The project constraint explicitly forbids silently swapping the AI SDK vendor; this falls dangerously close.
- **The HITL-on-a-structured-diff card is small.** The diff-approval surface is one primitive: render two columns, show change markers, show "Accept" / "Reject" buttons that POST a typed payload. `useChat` from `@tanstack/ai-react` already exposes streamed `tool_call` and `tool_result` events; the rest is your `<Card>` and `<Button>`. CopilotKit's `useCopilotAction` adds a registry abstraction that's nice for a 50-tool app and adds little for a 3-tool demo.

What you give up by not picking CopilotKit:

- The polished prebuilt sidebar/popup chat UI. You re-implement message-list virtualization and scroll-stick yourself (or hand-build on `@tanstack/ai-react-ui` headless components, currently 0.8.6).
- The Inspector debugging panel. TanStack AI has a Devtools package (`@tanstack/ai-devtools` 0.4.8), but it is less mature than CopilotKit's Inspector.
- The generative-UI registry pattern. You store your tool-result → React-component mapping in a single discriminated-union switch yourself.

**Verdict: TanStack AI streaming + hand-built generative-UI cards on the shadcn/Radix primitive set.** Re-evaluate when CopilotKit issue #2355 closes _and_ a `@copilotkit/runtime/v2` build that targets `workerd` ships.

---

## 2. Comparison Tables

### 2a. CSS / styling foundations

| Candidate                   | Latest version (date)                                                                       | Engine                                          | Vite plugin                              | Workers risk                                                                                                                                                                                      | Verdict                               |
| --------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| **Tailwind CSS v4**         | active dev on `tailwindlabs/tailwindcss` (recent canonicalization releases through 2026)    | Zero-runtime, Rust Oxide engine + Lightning CSS | First-party `@tailwindcss/vite`          | None — pure CSS output                                                                                                                                                                            | **Pick**                              |
| Panda CSS                   | 1.8.0 (Jan 3, 2026)                                                                         | Zero-runtime, build-time codegen                | `@pandacss/dev` PostCSS; works with Vite | Codegen step = extra cold-path build artifact                                                                                                                                                     | Strong second                         |
| UnoCSS                      | actively maintained                                                                         | Zero-runtime atomic                             | Yes                                      | None functional, smaller ecosystem                                                                                                                                                                | Viable, not pick                      |
| StyleX                      | Meta-maintained                                                                             | Build-time atomic                               | Has Vite plugin                          | Less Vite/Workers traffic; integration risk                                                                                                                                                       | Skip                                  |
| vanilla-extract             | `@vanilla-extract/css` 1.20.1 (~May 2026); issue #756 CLOSED in 1.15.1 (chalk → picocolors) | Zero-runtime CSS-in-TS                          | `@vanilla-extract/vite-plugin` 5.1.x     | **Active CF Vite-plugin friction** — `cloudflare/workers-sdk` #10287 (closed Done; underlying `ssr.resolve.external` collision required a plugin-side fix)                                        | Avoid for this stack                  |
| Pigment CSS                 | Alpha (`mui/pigment-css` README badge: _"⚠️ Alpha phase"_)                                  | Zero-runtime CSS-in-JS                          | `@pigment-css/vite-plugin`               | Alpha; release cadence tied to MUI roadmap                                                                                                                                                        | Skip                                  |
| Emotion / styled-components | runtime CSS-in-JS                                                                           | Runtime CSS-in-JS                               | n/a                                      | **Fails filter 1.** styled-components is in maintenance mode (OpenReplay state-of-CSS-in-JS, 2026); Emotion's CF Worker support requires manual `worker` export conditions (preconstruct PR #435) | DQ                                    |
| CSS Modules                 | Vite-native                                                                                 | Zero-runtime                                    | n/a                                      | None                                                                                                                                                                                              | Escape hatch only (e.g., diff gutter) |

### 2b. Primitive / component libraries

| Candidate                                 | Last release (date)                                                                                                                                                                        | Styling engine                                                                                                                                              | A11y basis                         | Component coverage                                       | React 19                                       | Workers/SSR risk                                                                          | Verdict                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **Radix Primitives** (`radix-ui` unified) | active 2026 releases; unified `radix-ui` pkg has known lag (issue #3854 open Apr 14, 2026)                                                                                                 | None (BYO)                                                                                                                                                  | WAI-ARIA APG                       | Full via shadcn registry composition                     | Yes                                            | None known on TS Start + CF Workers                                                       | **Pick (via shadcn)**                                           |
| Base UI (`@base-ui/react`)                | 1.5.0 (May 19, 2026); 1.0.0 stable Dec 11, 2025                                                                                                                                            | None                                                                                                                                                        | WAI-ARIA APG                       | 35 components incl. Combobox                             | Yes (Base UI: _"supports React 17 and newer"_) | None known                                                                                | Best-supported pivot target                                     |
| React Aria Components                     | 1.18.0 (~early June 2026); 1.17.0 (Apr 14, 2026) consolidated 90% of deps                                                                                                                  | None                                                                                                                                                        | Adobe accessibility                | 40+ patterns                                             | Yes                                            | None known                                                                                | Pick if Radix bug blocks you                                    |
| Ark UI React                              | 5.37.0 (~late May 2026)                                                                                                                                                                    | None                                                                                                                                                        | WAI-ARIA via Zag.js state machines | TreeView, Splitter, Combobox, DatePicker, TagsInput, OTP | Yes                                            | None known                                                                                | Strong, but state-machine adapter is an extra abstraction       |
| Headless UI (Tailwind Labs)               | active                                                                                                                                                                                     | None                                                                                                                                                        | Yes                                | Narrower coverage; no Combobox-with-virtualization       | Yes                                            | None                                                                                      | Skip — coverage gap                                             |
| Ariakit                                   | active 2026 (React Compiler support per changelog)                                                                                                                                         | None                                                                                                                                                        | Yes                                | Broad                                                    | Yes                                            | None                                                                                      | Viable; less ecosystem traction                                 |
| Mantine                                   | v8 line, on CSS Modules since 7.0 (Emotion dropped per `mantine.dev/changelog/7-0-0`: _"Mantine no longer depends on Emotion for styles generation"_)                                      | Zero-runtime CSS Modules                                                                                                                                    | Self-implemented                   | Very broad                                               | Yes                                            | None known                                                                                | Viable batteries-included alt; self-contained = harder to swap  |
| Chakra UI v3                              | active                                                                                                                                                                                     | **Ships Emotion (runtime CSS-in-JS)** per Chakra v3 FAQ: _"we've decided to keep emotion (and runtime css-in-js) to preserve the dynamic styling benefits"_ | Ark UI under the hood              | Broad                                                    | Yes                                            | **Fails filter 1** in default form (documented Panda+Ark alternative is no longer Chakra) | DQ in default form                                              |
| Park UI                                   | active                                                                                                                                                                                     | Panda CSS + Ark UI                                                                                                                                          | WAI-ARIA via Ark                   | Broad                                                    | Yes                                            | None                                                                                      | Strong if you take the Panda fork                               |
| **HeroUI v3**                             | v3.1.0 (current as of June 2026; v3.0 GA per `heroui.com/en/docs/react/releases/v3-0-0`: _"75+ web components, 37 native components, Tailwind CSS v4, React Aria, compound architecture"_) | Tailwind v4 + standalone `@heroui/styles`                                                                                                                   | React Aria Components              | 75+ web components                                       | Yes                                            | None known                                                                                | Strong batteries-included fallback                              |
| Radix Themes                              | active                                                                                                                                                                                     | Styled layer over Radix                                                                                                                                     | WAI-ARIA                           | Broad                                                    | Yes                                            | None                                                                                      | Locks you into Radix aesthetic — skip for a custom-feeling demo |
| MUI / Material UI                         | v6/v7 line                                                                                                                                                                                 | Default Emotion; Pigment CSS opt-in (alpha)                                                                                                                 | Self-implemented                   | Vast                                                     | Yes                                            | Default engine fails filter 1; Pigment opt-in is alpha                                    | DQ in default form                                              |
| Ant Design                                | active                                                                                                                                                                                     | `@ant-design/cssinjs` runtime                                                                                                                               | Mixed                              | Vast                                                     | Yes                                            | **Fails filter 1**                                                                        | DQ                                                              |

### 2c. Agent UI surface

| Candidate                                                                    | Current versions (~June 2026)                                                                                                        | Edge runtime fit                                                                                                                                                    | A11y of shipped UI                      | Coverage of your surfaces                                    | Verdict                                  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------ | ---------------------------------------- |
| **`@tanstack/ai` + `@tanstack/ai-react` + `@tanstack/ai-react-ui`**          | core 0.28.0, react 0.15.4, react-ui (headless) 0.8.6 (all per npmjs.com); CF sandbox driver `@tanstack/ai-sandbox-cloudflare` 0.2.21 | Native — streaming `Response` over Workers; documented otelMiddleware via subpath `@tanstack/ai/middlewares/otel` (per `tanstack.com/ai/latest/docs/advanced/otel`) | You own the markup, so you own the a11y | Streaming, tool calls, structured outputs, AG-UI 0.0.52 wire | **Pick**                                 |
| `@copilotkit/react-core` + `@copilotkit/react-ui` + `@copilotkit/runtime/v2` | react-core 1.59.2, react-ui 1.59.5 (per npmjs.com snippets)                                                                          | **Runtime is Node-shaped.** Issue #2355 "Cloudflare Support" still open with unresolved `pino` redact incompatibility                                               | Prebuilt; good but boxed                | Excellent prebuilt chat + HITL + generative UI               | Defer; revisit when #2355 closes         |
| AG-UI protocol (`@ag-ui/core` / `@ag-ui/client`) directly                    | active                                                                                                                               | Native (just an event protocol)                                                                                                                                     | n/a — wire only                         | Wire-only; you build the UI anyway                           | Already implicit (TanStack AI speaks it) |

---

## 3. Known Sharp Edges on This Exact Stack

Concrete issues you should know about before `pnpm i`, with numbers and status — every one from a primary GitHub issue.

| #   | Repo / Issue                                                                                                                  | Status                                                                                                                                                                                  | Implication for this stack                                                                                                                                                                                                                       | Mitigation                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `TanStack/router` **#6223** — "SSR Streaming corrupts multi-byte UTF-8 characters (Hebrew/Arabic) causing hydration mismatch" | Open; reproduced on `@tanstack/react-start` 1.132–1.140 + Workers                                                                                                                       | Streamed SSR can split multi-byte chars across chunks, producing `U+FFFD` and hydration mismatch. CA Ins. Code is ASCII, but `§` (U+00A7) and any non-ASCII metadata will trip it.                                                               | Render section symbols via CSS `::before { content: "\\00a7"; }` or static substitution. If you localize, re-verify.                                          |
| 2   | `TanStack/router` **#6806** — "Hydration crash in CJS `@tanstack/router-core` due to fatal invariant in `ssr-client.cjs`"     | Open (Apr 2026)                                                                                                                                                                         | CF Pages/Workers can resolve the CJS build of `router-core`, causing fatal "Expected to find a match below the root match in SPA mode" on 404/error routes (white-screen on direct nav).                                                         | Deploy via `@cloudflare/vite-plugin` with `viteEnvironment: { name: 'ssr' }`. Verify the worker bundle resolves the ESM build (`dist/esm/ssr/ssr-client.js`). |
| 3   | `TanStack/router` **#3468** — "Cloudflare Env Vars Not Passed to SSR in TanStack Start"                                       | Open against older 1.101.x; `getContext("cloudflare")` empty in SSR but populated in API routes                                                                                         | Reading CF bindings during top-level SSR for the citation index may yield empty env.                                                                                                                                                             | Read bindings in `createServerFn` handlers via `request.context.cloudflare.env` (per Cloudflare's current TanStack Start docs).                               |
| 4   | `TanStack/router` **#5208** — "Can't find module 'cloudflare:workers' when using RC with the Cloudflare Vite Plugin"          | Open against `@cloudflare/vite-plugin` ^1.13 in late 2025                                                                                                                               | `import { env } from "cloudflare:workers"` in a route file fails in dev SSR transform.                                                                                                                                                           | Use `request.context.cloudflare.env` inside server functions; don't top-level import `cloudflare:workers`.                                                    |
| 5   | `TanStack/router` **#6455** — "Hydration error on direct navigation to non-root routes in SPA mode" on CF                     | Open                                                                                                                                                                                    | SPA-mode direct nav causes hydration mismatch on Workers.                                                                                                                                                                                        | Don't use SPA mode — full SSR is the right pick for the legal-citation reviewer experience anyway.                                                            |
| 6   | `TanStack/router` **#5734** — memory leak with TanStack Form                                                                  | Resolved Jan 5, 2026                                                                                                                                                                    | Was the gating production bug before RC.                                                                                                                                                                                                         | Ensure `@tanstack/react-start` ≥ 1.149.                                                                                                                       |
| 7   | `vanilla-extract-css/vanilla-extract` **#756** — chalk dep breaks Workers                                                     | **CLOSED** in `@vanilla-extract/css` 1.15.1 (PR #1385): _"`@vanilla-extract/css@1.15.1` no longer depends on `chalk`, instead we depend on `picocolors`"_                               | Historical blocker is gone.                                                                                                                                                                                                                      | n/a                                                                                                                                                           |
| 8   | `cloudflare/workers-sdk` **#10287** — "Vite plugin doesn't work with vanilla-extract"                                         | Closed (Done)                                                                                                                                                                           | Even with chalk gone, `@vanilla-extract/vite-plugin` sets `ssr.resolve.external` for its own packages, which `@cloudflare/vite-plugin` rejected in the worker env. This was the _current_ reason not to put VE behind `@cloudflare/vite-plugin`. | Stick with Tailwind v4.                                                                                                                                       |
| 9   | `CopilotKit/CopilotKit` **#2355** — "Cloudflare Support"                                                                      | **Open** (Aug 25, 2025; reporter most recent: _"Issue is still open"_). Error: `Error: pino – redact paths array contains an invalid path (pid)`. Prior PR #1145 attempted partial fix. | Why `@copilotkit/runtime` is not Day-1 on this stack.                                                                                                                                                                                            | Use TanStack AI's transport directly. If CopilotKit components are required, host `CopilotRuntime` on a separate Node service and proxy.                      |
| 10  | `radix-ui/primitives` **#3854** — unified `radix-ui` package lags individual `@radix-ui/react-*` releases                     | Open (Apr 14, 2026)                                                                                                                                                                     | shadcn's Feb 2026 new-york style uses the unified `radix-ui` package and can drag in duplicated transitive deps.                                                                                                                                 | Pin individual `@radix-ui/react-*` packages where audit-cleanliness matters; use `shadcn migrate radix` only after verification.                              |

---

## 4. Maintainability for Dense Components

Dense components on this stack — the streaming answer card, the document/diff split view, the audit-trail tree — are exactly where Tailwind utility soup becomes unreadable. Concretely:

- **Token centralization.** Put all design tokens in `@theme` inside one CSS file: colors, spacing, the citation-link color, the diff-add/diff-remove background tones, the focus ring. Tailwind v4's `@theme` block makes these standard CSS custom properties. The reviewer reading your repo sees one source of truth.
- **Variant management with CVA + tailwind-merge.** Use `class-variance-authority` (`cva`) for the citation-card variants (default / highlighted / error-state) and `tailwind-merge` for runtime class-merging of user-passed `className`. This is the standard shadcn pattern and is the lowest-friction route to type-safe variants without Panda's codegen.
- **Component extraction line.** Extract `<CitationCard>`, `<DiffPane>`, `<AcceptRejectControl>`, `<AuditTrailNode>` — each in its own file, each accepting a small typed prop shape that mirrors the AG-UI event payload. Do _not_ render directly off the raw `useChat` message stream; sit a typed adapter in between.
- **CSS Module escape hatch for the diff gutter.** The line-number column, change-marker chevrons, and per-line background tinting are genuinely awkward in Tailwind — they want `:nth-child(n)`, `grid-template-columns: auto 1fr`, and pseudo-element gutters. Use a single `DiffPane.module.css` for that one component. Vite supports CSS Modules natively; no new dependency.
- **Recipe layer (deferred).** If the surface count grows past ~12 styled components and you start copy-pasting `cva` definitions, **that's the moment to evaluate Panda CSS recipes** — not before. The recipe abstraction is good; it just isn't worth the codegen step at 4–6 components.

---

## 5. Staged Recommendation

### Day 1 — pinned install (exact, copy-paste ready)

```bash
# Framework + host (Node 20+ locally)
pnpm add @tanstack/react-start@1.154.0 @tanstack/react-router@1.154.0 react@19.2.0 react-dom@19.2.0
pnpm add -D vite@7.1.9 @vitejs/plugin-react@latest @cloudflare/vite-plugin@1.13.12 wrangler@4.42.2 typescript

# Styling foundation
pnpm add -D tailwindcss@latest @tailwindcss/vite@latest tw-animate-css

# Primitive layer (unified package; watch issue #3854)
pnpm add radix-ui@latest
# Day-1 shadcn registry seed (March 2026 CLI v4 supports --base)
pnpm dlx shadcn@latest init --base radix    # default "new-york" style on Tailwind v4 + React 19

# Variants + utility merge for dense components
pnpm add class-variance-authority tailwind-merge clsx

# AI layer (pin all four — they release as a coordinated set)
pnpm add @tanstack/ai@0.28.0 @tanstack/ai-client@0.7.1 @tanstack/ai-react@0.15.4 @tanstack/ai-react-ui@0.8.6
pnpm add @tanstack/ai-gemini@0.15.1
pnpm add @tanstack/ai-sandbox-cloudflare@0.2.21    # if you want Code Mode at the edge

# OpenTelemetry middleware (optional peer; pulled in via subpath import only)
pnpm add @opentelemetry/api
```

`wrangler.jsonc`:

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "calcompliance-copilot",
  "compatibility_date": "2026-06-05",
  "compatibility_flags": ["nodejs_compat"],
  "main": "@tanstack/react-start/server-entry",
  "observability": { "enabled": true },
}
```

`vite.config.ts`:

```ts
import { defineConfig } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [
    cloudflare({ viteEnvironment: { name: 'ssr' } }),
    tanstackStart(),
    tailwindcss(),
    react(),
  ],
})
```

OTel wiring in the server function (subpath import keeps `@opentelemetry/api` out of cold-path unless used):

```ts
import { chat } from '@tanstack/ai'
import { otelMiddleware } from '@tanstack/ai/middlewares/otel'
import { geminiText } from '@tanstack/ai-gemini'
```

### Build the surfaces (mapping required → component)

| App surface                                         | Which component / primitive                                                                                                                                                                            | Why                                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| **Streaming answer card with inline citations**     | Hand-built `<CitationCard>` reading from `useChat()` (`@tanstack/ai-react`); inline `<a href="#10ccr2695.7-b-1">§2695.7(b)(1)</a>` rendered from typed tool-result chunks                              | Generative UI = typed discriminated-union switch over `StreamChunk` types                 |
| **Citation picker / statute autocomplete**          | `Combobox` from the shadcn registry (Radix-based). If reviewer flags SR announcements, swap to Base UI's `Combobox` via `shadcn add combobox --base base-ui`                                           | WAI-ARIA Combobox-over-Listbox is genuinely hard; primitive-backed is the only safe route |
| **Document ↔ diff split view**                      | `react-resizable-panels` for the resizable container; `<DiffPane>` is your own CSS Module + a Monaco diff or simple inline renderer. Ark UI `Splitter` is the equivalent if you switch primitive layer | Mature split-pane primitive in this ecosystem                                             |
| **HITL accept/reject control on a structured diff** | Hand-built `<AcceptRejectControl>` driven by `useChat()` `tool_call` events; POST decision through a server function                                                                                   | Server function gives you an audit-trail write that survives V8 isolate teardown          |
| **Audit-trail navigation**                          | shadcn `<NavigationMenu>` or Ark UI `TreeView` if you switch primitives                                                                                                                                | Both expose ARIA tree semantics                                                           |
| **Dialog / modal**                                  | shadcn `<Dialog>` (Radix `Dialog`)                                                                                                                                                                     | Focus return + scroll-lock correct out of the box                                         |
| **Toast**                                           | `sonner` (the shadcn toast component was deprecated in favor of `sonner` per the shadcn Tailwind v4 changelog)                                                                                         | Lighter, no extra primitive                                                               |
| **ToggleGroup, Tooltip**                            | shadcn `<ToggleGroup>`, `<Tooltip>` (Radix)                                                                                                                                                            | Standard                                                                                  |

### Tripwires (specific conditions that flip the decision)

1. **CSS foundation flip → Panda CSS** if (a) you cross ~12 distinct styled components with shared variant taxonomies, _and_ (b) you find yourself copy-pasting `cva` definitions across 3+ files. Cost: ~1 day; Panda preserves Tailwind-shaped class output and shadcn's variant primitives translate cleanly.
2. **Primitive lib flip → Base UI** if any of: (a) a Radix Combobox screen-reader bug fires on the reviewer's AT, (b) the unified `radix-ui` package (#3854) drift causes a real installation problem, or (c) Radix goes more than 6 months without a substantive release. Cost: `pnpm dlx shadcn@latest add <component> --base base-ui` per touched component; styled-wrapper code is unchanged.
3. **Primitive lib flip → React Aria Components** if the reviewer specifically calls out internationalization (RTL, multi-calendar, non-en-US SR regions). Cost is higher: hooks-first, so you re-implement the styled wrappers. Only flip if the a11y conformance grade actually depends on it.
4. **Agent surface flip → CopilotKit `@copilotkit/runtime/v2` + `react-ui`** if **all three**: (a) CopilotKit issue #2355 closes with a workerd-compatible fix landed on `main`, (b) your tool count crosses ~6 and `useChat` boilerplate dominates component code, (c) you decide the prebuilt sidebar chat UI is worth the second framework concept. The wire is already AG-UI 0.0.52, so the swap is mechanical.
5. **Reverse the AI SDK to Vercel AI SDK** _only_ if Gemini provider parity in `@tanstack/ai-gemini` (0.15.1) develops a blocking lag against Vercel AI SDK. This is an explicit, costed reversal of a fixed constraint; do not take it lightly.

---

## 6. Fallback (the second-place coherent stack)

**Panda CSS + Park UI (Ark UI primitives) + TanStack AI streaming.**

- CSS: Panda CSS 1.8.0+ (typed `recipes`, build-time, MIT, Chakra-team-stewarded).
- Components: Park UI registry on Ark UI (covers Combobox, TreeView, Splitter, Toast, Dialog, Tooltip).
- Agent surface: unchanged — TanStack AI streaming.

**How cheap is the swap?** ~1 working day. Steps: (1) `pnpm add -D @pandacss/dev @park-ui/panda-preset`, (2) `npx panda init --postcss`, (3) replace `cva` calls with Panda `defineRecipe`, (4) re-`add` components from Park UI instead of shadcn. Routes, server functions, AI code, and a11y semantics are all unchanged. This is the fallback, not the pick, purely because of the codegen step and the smaller registry ecosystem — both fade in importance if Radix's release velocity doesn't recover.

The third-place stack — **HeroUI v3.1.0 + Tailwind v4 + TanStack AI** — is the "I want batteries included" pick. HeroUI v3 ships 75+ web components on React Aria Components with Tailwind v4 styling. It is not the recommendation because it ties you to a single library's release cadence and design opinions, whereas the shadcn pattern lets you own the code.

---

## 7. Caveats / Conflicting Evidence

- **Verified:** TanStack Start RC `1.154.0` (Jan 21, 2026 per the jezweb skill index citing the package); Vinxi→Vite migration in v1.121.0 (June 10, 2025); memory leak #5734 resolved Jan 5, 2026; current CF Workers framework guide at `developers.cloudflare.com/workers/framework-guides/web-apps/tanstack-start/` recommends `compatibility_date` set to today's date.
- **Verified:** Base UI 1.0.0 stable Dec 11, 2025; 1.5.0 May 19, 2026; package renamed to `@base-ui/react` in PR #3462.
- **Verified:** Mantine dropped Emotion in v7.0 (per `mantine.dev/changelog/7-0-0`: _"Mantine no longer depends on Emotion for styles generation. All @mantine/_ packages are now shipped with native CSS files"*). `@mantine/emotion` is opt-in for 7.9+ and explicitly*not\* recommended for new projects.
- **Verified:** Chakra v3 deliberately _kept_ Emotion runtime CSS-in-JS (Chakra v3 FAQ); "Panda + Ark" is documented as a zero-runtime alternative but is _not_ default Chakra v3.
- **Verified:** TanStack AI AG-UI 0.0.52 compliance in both directions (Alem Tuzlak blog, May 17, 2026); `otelMiddleware` shipped under subpath `@tanstack/ai/middlewares/otel` per `tanstack.com/ai/latest/docs/advanced/otel` (_"The otelMiddleware factory wires TanStack AI into your existing OpenTelemetry setup. Every chat() call produces a root span, one child span per agent-loop iteration, and one grandchild span per tool call — all with GenAI semantic-convention attributes"_); `@opentelemetry/api` is an optional peer.
- **Verified:** vanilla-extract issue #756 closed in `@vanilla-extract/css@1.15.1` (chalk → picocolors); current 1.20.1. Current friction is `@cloudflare/vite-plugin` ↔ `@vanilla-extract/vite-plugin`'s `ssr.resolve.external` (workers-sdk #10287, closed Done).
- **Verified:** CopilotKit `@copilotkit/react-core` 1.59.2 and `@copilotkit/react-ui` 1.59.5 (npmjs.com snippets, ~June 2026); issue #2355 open with unresolved `pino` redact incompatibility on workerd.
- **Conflicting evidence:** Marketing copy on `docs.copilotkit.ai/runtime-server-adapter` lists Cloudflare Workers among supported runtimes; the actual built-in-agent quickstart prerequisites list Node.js 20+ and issue #2355 remains open. The conservative read: **listed as supported in narrative copy, not verified as working** for the standard runtime build.
- **Inferred (not verified):** That `@tanstack/ai-react-ui` (0.8.6) is mature enough for production chat UIs in isolation. Its README and npm metadata describe it as headless React components; component-by-component coverage was not exhaustively verified. If on Day 7 you find a missing primitive (e.g., a virtualized message list), hand-build it on `@tanstack/ai-react`'s `useChat` directly.
- **Not verified:** Whether `react-resizable-panels` ships zero Node deps in its bundle. Cross-check before pinning.
- **Source-quality flag:** 2026 ecosystem comparison posts (HeroUI's own, PkgPulse, MakerStack, GreatFrontEnd, shadcnblocks) were used for ecosystem framing only. All load-bearing version numbers, issue statuses, and engine choices trace to npmjs.com, project docs/changelogs, or named GitHub issues. The Radix-velocity claim is corroborated by named primary sentiment (shadcnblocks.com 2026 blog: _"Radix was acquired by WorkOS, and there's a growing sense in the community that it has peaked. Updates have slowed"_), not a release-frequency dataset; treat as community-consensus signal, not a metric.
