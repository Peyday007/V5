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

## The real task it completed (2026-11-30)

**Task.** Cash Mode 1 research fragment `frg_ace1f8f46ccf4c3c8d04` (work item
`wki_bf2ed815cfce4cd99a8d`, attempt 2): qualify a fixed-price Klaviyo/Shopify campaign
pack for small US Shopify stores. Its earlier attempt had failed for lack of evidence.

**Comparison on the same inputs** (`scripts/research-toolkit-bench.ts`, 8 real URLs plus
the route's cost-and-timing follow-up, measured as the JSON each tool sends): network
reads 12 → 8; characters into the worker's context 124,581 → 52,377; elapsed 4.5 s → 0.8 s
(baseline run first) and 3.0 s → 1.2 s (saved run first); 14 of 14 load-bearing passages
quoted from the full texts still present. The follow-up fragment made 0 network reads
(4 of 4 sources from the saved store).

**On production, after the release:**
- A single-URL read saved its page (`ssnap_b6fa2801c68f4292bffd`, with provenance).
- A fresh session's batched, query-driven read of the 8 sources returned
  `reads {asked 8, fromSaved 1, fromNetwork 5, unreadable 2, charsAvailable 69,655,
  charsReturned 19,191}`. The saved page came back without the network. Both Upwork
  postings returned a bot challenge and are reported, not inferred.
- Handoff: 8 claims went through `brain_submit_claims`, 7 SOURCED (subcontracted Klaviyo
  labour at $250 per client per month and $12–17/hour, comparable agency demand, Stripe's
  7–14-day first payout and T+3 settlement, buyer tool costs). The unreadable Upwork page
  went in with its retrieval state. The item completed `SUCCEEDED`. The evidence gate and
  an independent verifier judge the claims, never this worker.
- **Not measured:** subscription tokens per call (Claude Code does not expose them to
  Brain), and production elapsed time for the batch (the helper session's timer ran
  concurrently with the call; at least 12.6 s including all network reads).

**Found and fixed by this run:** the first release sent each excerpt as an object and
repeated sentences in the comparison, so 19K characters of excerpts became about 36K of
JSON. Excerpts are now plain strings, and `reads.payloadChars` reports what is actually sent.

## Remaining dependency

- **Context7 key:** a free Context7 API key is saved as a network secret on this cloud
  environment (the proxy injects it for `mcp.context7.com`). The anonymous tier is exhausted
  from cloud egress, so another environment, or local Claude Code, needs its own key.
- **Session tool schemas:** a session lists Brain's tools once, when it connects. Only
  sessions started after the §126 deploy see `urls`/`query` on `brain_fetch_source`.
  Older sessions still read through the saved store with the single-`url` form.
- **GPU:** no paid trial without the owner's spending authorization
  (`docs/RUNPOD-SMALL-WORKER-PREP-2026-11-30.md`).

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
