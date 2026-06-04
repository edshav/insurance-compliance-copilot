# D10 De-Risk Spike — TanStack Start (Solid) → Cloudflare Workers

**Date:** 2026-06-04
**Status:** Design approved — ready for implementation plan
**Decision under test:** [DECISIONS.md](../../../DECISIONS.md) D10 (and, by dependency, D9)

---

## Why this exists

D9 locks the framework stack as **TanStack Start on SolidJS** + TanStack AI; D10 locks the host as **Cloudflare Workers**. Both decisions flag the same unverified seam: the official Cloudflare framework guide and TanStack's hosting docs are **React-flavored**, and **no documentation stitches the Solid target to Cloudflare Workers**. D10 mandates a throwaway spike before committing the real build to this host.

This is that spike. It validates exactly one thing and then is discarded.

## The one assumption under test

> **TanStack Start on SolidJS deploys to live Cloudflare Workers with working SSR and SSE token streaming.**

- **Pass** → D9/D10 stack confirmed; proceed to the real scaffold.
- **Fail** → D9/D10 fall back to TanStack Start + **React** (per D9's stated revisit trigger), which _also_ restores Cloudflare's documented happy-path. A fail here is cheap and is the entire point of the gate.

## Locked parameters (from brainstorming)

| Parameter     | Decision                                                                                              | Rationale                                                                                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Scope**     | Minimal viability — SSR + one streamed `env.AI` call                                                  | Isolates the single stack-flipping risk; keeps the throwaway genuinely throwaway.                                                                             |
| **Execution** | **Live deploy** to a public `*.workers.dev` URL via `wrangler deploy`                                 | Matches D10's literal "deploy spike"; proves the upload + edge-execution step, not just a local build. Free Cloudflare tier covers the one test call.         |
| **Location**  | **Approach A** — sibling throwaway dir `../insurance-compliance-copilot-d10-spike/`, outside the repo | Keeps the repo literally "docs-only, pre-scaffold" until the real scaffold. Durable output is the _verdict_, recorded in DECISIONS.md; the code is discarded. |

## Grounded reality (verified against current docs, 2026-06-04)

- **Cloudflare's `npm create cloudflare ... --framework=tanstack-start` is React-only.** Not usable for Solid. Confirmed against `developers.cloudflare.com/workers/framework-guides/web-apps/tanstack-start/`.
- **Solid is a first-class TanStack Start target** with its own server entry: `createServerEntry` from `@tanstack/solid-start/server-entry`, and a Solid vite plugin entry `@tanstack/solid-start/plugin/vite`.
- **The Cloudflare integration must be hand-assembled** onto a Solid scaffold: `@cloudflare/vite-plugin` (`cloudflare({ viteEnvironment: { name: "ssr" } })`), `wrangler.jsonc` with `compatibility_flags: ["nodejs_compat"]` and `main` pointing at the Solid server entry, and the `AI` binding.
- **Bindings** are read via `import { env } from "cloudflare:workers"` inside a server function (`createServerFn().handler(...)`), e.g. `env.AI`.

The exact `create-start-app` Solid/non-interactive flags, the precise `main` target (package entry vs. a local `src/server.ts`), the `ai` binding syntax in `wrangler.jsonc`, and the Workers AI text model id are **resolved as explicit verification steps during execution** (see Procedure), not assumed here.

## What gets built (deliberately tiny)

1. A TanStack Start **Solid** app scaffolded via `create-start-app`.
2. One route that **SSRs** a trivial page (server-rendered HTML, hydrates under Solid).
3. One **server function / route** that calls **`env.AI`** with a small Workers AI text model, `stream: true`, and pipes the tokens back over **SSE**.
4. The page consumes that stream and renders tokens **incrementally as they arrive** (proves streaming survives the edge — not a buffered blob).
5. Hand-assembled Cloudflare config: `@cloudflare/vite-plugin`, `wrangler.jsonc` (`nodejs_compat`, `compatibility_date: 2026-06-04`, `observability.enabled: true`, `AI` binding), Solid `src/server.ts`, and `dev`/`build`/`deploy`/`cf-typegen` scripts.

## Procedure (the spike, end to end)

1. **Resolve scaffold flags** — `create-start-app --help` to find the Solid template + any non-interactive flag. If none works headlessly, hand off the single scaffold command to the user (see Handoff).
2. **Scaffold** the Solid app into `../insurance-compliance-copilot-d10-spike/`.
3. **Hand-assemble Cloudflare integration** — add `@cloudflare/vite-plugin` + `wrangler`; write the Solid vite config; write `src/server.ts` with `createServerEntry`; write `wrangler.jsonc` (entrypoint, `nodejs_compat`, AI binding); add scripts.
4. **Add the demo** — SSR route + the streaming `env.AI` server function + the incremental-render client.
5. **Local smoke check** — `vite build` succeeds; optionally `wrangler dev --remote` to catch errors before deploying.
6. **Deploy** — `wrangler deploy`; capture the `*.workers.dev` URL.
7. **Verify** in the browser (see Acceptance criteria); watch `wrangler tail` for runtime errors.
8. **Record & dispose** (see Disposition).

## Acceptance criteria (all must hold to pass)

- [ ] `create-start-app` produces a **Solid** (not React) project that builds clean.
- [ ] `wrangler deploy` succeeds and returns a public `*.workers.dev` URL.
- [ ] The URL returns **server-rendered HTML** — view-source shows real content, not an empty hydration shell.
- [ ] The `env.AI` call **streams tokens visibly** — incremental arrival in the browser, not one buffered response.
- [ ] **No `nodejs_compat` / runtime errors** in `wrangler tail` during the request.

## Prerequisites & handoff points

These need the user; the spike pauses cleanly at each:

- **`wrangler login` is interactive** (browser OAuth) and cannot be completed headlessly. The user runs `wrangler login`, or provides a `CLOUDFLARE_API_TOKEN` env var. Hard pause before any `wrangler deploy`/`--remote`.
- **`create-start-app` may be interactive** (framework/add-on prompts). If no clean non-interactive flag exists, the user runs the single scaffold command; the spike resumes from the generated project.
- **Cloudflare account with Workers AI enabled** — free tier covers the single test call.

## Disposition & verdict recording

- **On pass:** append a result note to D10 in [DECISIONS.md](../../../DECISIONS.md) — verdict, exact package versions, and the working `wrangler.jsonc` + `src/server.ts` + vite-config snippets (so the real scaffold carries the _knowledge_ forward). Then `rm -rf` the sibling spike dir.
- **On fail:** record the _failure mode_ under D10/D9 and trigger the **React fallback** decision. Carry forward what broke so the fallback isn't re-litigated.

Either outcome advances the project. The spike's only durable artifact is the recorded verdict; the code is discarded by design.

## Out of scope (YAGNI — these belong to the real scaffold, not a throwaway)

- Postgres / Hyperdrive / `pg` reachability.
- TanStack AI `chat()`, Gemini, or AI Gateway (the spike uses the **raw `env.AI` binding** only).
- The real corpus, retrieval pipeline, agent loop, evals, or any domain logic.
- Styling, routing beyond the one demo route, automated tests (verification is the manual browser + `wrangler tail` check).

## Risks & what a failure means

| Failure surface                                            | If it breaks                          | Meaning                                                                                                    |
| ---------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Solid scaffold won't build under `@cloudflare/vite-plugin` | Build step fails                      | Solid vite integration immature on Workers → lean React fallback                                           |
| `main`/server-entry won't resolve on Workers               | Deploy or cold request fails          | Solid server-entry not Workers-compatible → React fallback                                                 |
| SSR returns empty shell                                    | View-source shows no content          | Streaming SSR not wired for Solid-on-Workers → investigate or fall back                                    |
| `env.AI` stream buffers or errors                          | No incremental tokens / runtime error | Binding or streaming broken at edge → investigate (binding is first-party, so likely config, not platform) |

A clean pass on all five acceptance criteria closes the D10 gate and unblocks the real scaffold.
