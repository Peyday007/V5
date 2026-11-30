# The agent toolkit: what a new agent or research worker reuses

Start here when building a worker, an agent or a research routine for Brain. Every
row names one owner. Extend it; do not add a second one (CLAUDE.md rule 6).

## Execution surface and authentication (verified 2026-11-30)

- **Surface:** Claude Code on the web (cloud container, `environment_kind:
  anthropic_cloud`), driving production Brain through the `cloud_brain` MCP server as
  a WORKER principal. Local Claude Code reads the same repository settings.
- **Authentication:** `claude auth status` → `authMethod: oauth_token`,
  `apiProvider: firstParty` (the Claude subscription). `ANTHROPIC_API_KEY`,
  `ANTHROPIC_AUTH_TOKEN`, Bedrock and Vertex are unset. Nothing in this toolkit calls a
  paid Claude API, and no external evaluation framework is pointed at the subscription.
- **Separately deployed workers** (the free lane, the GPU) use their own authorized
  backends (`laneConfig`, `runpodConfig`), never the subscription credential.

## What already existed (reused, not rebuilt)

| function | owner |
|---|---|
| open a public page by the first legitimate route (direct, connector, browser, archive, sitemap, Firecrawl) | `server/services/sources/access.ts` `readSource` |
| refuse private addresses, cap size and redirects, PDF and HTML text | `server/services/sources/fetchForWorker.ts` |
| document conversion (PDF via pdfjs, DOCX via mammoth, OCR) | `server/services/documents/` |
| conditional reads of datasets (ETag, Last-Modified, hash) | `server/services/feeds/access.ts`, `knowledge/acquire.ts` |
| watched pages a decision waits on, with diffs | `server/services/feeds/watch.ts` (§65) |
| research only what the archive does not answer; shared validated findings | `research/coverageGate.ts`, `repos/sharedFindings.ts` (§13, §31) |
| evidence passages from registered documents | `brain_search_evidence` → `documents/retrieval.ts` |
| the evidence gate, claims, verification by another principal | `research/sources.ts`, `brain_submit_claims`, PLAN/RESEARCH_VERIFY |
| work queue, leases, bins, dispatch | `repos/workQueue.ts`, `services/bins/` |
| evaluation | `bench/` suites, §111 evolution experiments, §125 rehearsal |
| GPU lifecycle, rate ceiling, idle stop, balance floor | `server/services/cheap/runpod*.ts` (§121) |

## What this toolkit added (§126)

| component | what it does | input → output | tests |
|---|---|---|---|
| `server/services/sources/snapshots.ts` `readSourceSaved` | saved, reused, refreshed reads; in-flight join; provenance | URL + options → `SourceFetch` + `saved` | `tests/sourceSnapshots.test.ts` |
| `server/repos/sourceSnapshots.ts` | `source_snapshots` rows (migration 165 / pg 156) | — | same |
| `server/services/sources/excerpts.ts` | `excerptsFor`, `figuresIn`, `filterFigures`, `compareFigures` | text + question → excerpts, figures, divergence | same |
| `brain_fetch_source` (`server/mcp/sourceTools.ts`) | batch of ≤ 8, `query`, `max_age_hours`, figure filters | MCP call → sources + `figuresCompared` + `reads` | same |
| `.claude/skills/research-worker/SKILL.md` | the worker template: claim → read by question → claim → complete | a RESEARCH_FRAGMENT → one submission | via the bench |
| `scripts/research-toolkit-bench.ts` + `bench/researchToolkit/case.json` | baseline vs saved on real pages, retention of quoted passages | case → `report.json` | run it |
| `scripts/toolkit-check.mjs` (`npm run toolkit:check`) | settings present; live, version-matched Context7 read | — → PASS/FAIL | run it |
| superpowers plugin (project scope) | systematic debugging, TDD, verification, plan skills for sessions | — | `toolkit:check` |
| Context7 (`.mcp.json`) | current, version-specific library docs in sessions | library + version → docs | `toolkit:check` |

**Workers that use it now:** every `brain_fetch_source` caller (Claude research
routines and sessions, through the research method text), and the free research lane
(`freeLane/worker.ts` default `fetchSource`), which also carries the GPU route when one
is connected.

**Not installed, and why:** crawl4ai (= `readSource` + `browserMcp.ts`), markitdown
(= `services/documents/`), Promptfoo (= `bench/` + §111; needs a paid API key),
Deep Agents and STORM (= queue, bins, research pipeline). Detail in §126.

## How the next agent-building request reuses this

1. Read this page and §126; run `npm run toolkit:check`.
2. If the agent researches: load the `research-worker` skill and change only its input
   work type and output tool. Read sources only through `brain_fetch_source` (sessions)
   or `readSourceSaved` (server code) — never a new fetcher.
3. Put new mechanical steps (parsing, filtering, matching) in `services/sources/` as pure
   functions with a test; keep model calls for judgement.
4. Measure it with `scripts/research-toolkit-bench.ts` on a real fragment before and
   after, and record the reading.
5. For library documentation inside a session, use Context7 (`resolve-library-id`,
   then `query-docs` with the version from `package-lock.json`).
6. For a GPU backend, start from `docs/RUNPOD-SMALL-WORKER-PREP-2026-11-30.md`. A trial
   needs the owner's spending authorization.
