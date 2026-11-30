---
name: research-worker
description: Do one Brain research fragment end to end with the saved-source toolkit — claim it, read its assignment, read sources in batches by question through brain_fetch_source, submit sourced claims, complete it. Use when asked to research for Brain, drain research work, or build a new research worker; reuse this instead of writing a new fetch/parse/cite loop.
---

# Research worker (template)

The reusable worker for Brain research. Everything mechanical — fetching, saving,
deduplicating, excerpting, parsing figures, comparing sources — is Brain's own code
(§126). You spend reasoning only on what needs it: choosing sources, judging what a
passage establishes, and writing claims.

## Contract

| | |
|---|---|
| **Input** | a `RESEARCH_FRAGMENT` work item: `brain_claim_work({project_id, work_types:["RESEARCH_FRAGMENT"], limit:1})` |
| **Output** | one `brain_submit_claims` submission (every claim with `source_url`, `evidence_lane` = a lane **id**, verbatim `evidence_excerpt`, `retrieved_at`), then `brain_complete_work` |
| **Dependencies** | the `cloud_brain` MCP server (a WORKER credential with `queue:claim`, `research:read`, `claims:write` on the project); `WebSearch` for discovery; nothing else |
| **Configuration** | `brain_fetch_source` arguments: `urls` (≤ 8), `query`, `max_age_hours` (default 24, `0` forces a fresh read), `figure_min` / `figure_max` / `figure_unit`, `full` |
| **Tests** | `tests/sourceSnapshots.test.ts` (store, refresh, excerpts, figures, the tool); `scripts/research-toolkit-bench.ts --case bench/researchToolkit/case.json --out <dir>` (baseline vs saved on real pages) |
| **Owner code** | `server/services/sources/snapshots.ts`, `server/services/sources/excerpts.ts`, `server/mcp/sourceTools.ts`, `server/repos/sourceSnapshots.ts` |

## Steps

1. **Claim and read.** `brain_claim_work`, then `brain_get_assignment(work_item_id)`.
   Keep `leaseId`/`leaseGeneration`. Read `requiredEvidence` (lane ids), `repairReason`
   (what an earlier attempt already searched — do not repeat it), `unreachableHosts`
   and `readableRoutes`.
2. **Find candidates.** A few broad `WebSearch` queries, then narrower ones per lane.
   Prefer primary pages (the publisher's own pricing, terms, posting, registry).
3. **Read in one batch, by question.**
   `brain_fetch_source({work_item_id, urls:[…≤8], query:"<the fragment's question, condensed to its lanes>"})`.
   You get per source: `excerpts` (with `qualifier:true` on a caveat kept beside its
   sentence), `figures`, `saved` provenance, and `figuresCompared` across sources with
   `divergent:true` where they disagree. A page another fragment read today costs no
   network read (`reads.fromSaved`). Use `full:true` only if the excerpts lack what
   you need.
4. **Judge, then claim.** For each lane: the strongest passage, quoted verbatim from an
   excerpt, its `source_url` (the `finalUrl`), `retrieved_at` (the returned
   `retrievedAt`), publisher and date. Keep qualifications in the claim text. Where
   sources diverge, submit both figures with their sources — never an average. Where a
   lane has nothing, a `NEGATIVE_EXISTENCE` claim naming where you looked. An
   unreadable page is a claim with `retrieval_state` set, never an inferred page.
5. **Submit and finish.** `brain_submit_claims` once, then `brain_complete_work` with a
   one-line summary. Heartbeat (`brain_heartbeat_work`) if work runs past half the lease;
   release (`brain_release_work`) rather than abandon if you must stop.

## Rules this keeps

- No buyer or supplier is contacted; research reads published pages only.
- No paid API, subscription or credit is used — the subscription session does the
  reasoning, Brain's code does the reading.
- A price somebody else charges is evidence about the market, not that anybody would
  pay us; say which.

## Building a new worker from this

Copy the contract table, change the input work type and the output tool, and keep
steps 3–4: the saved-source reader and the excerpt functions are the shared
foundation. A new mechanical step goes into `services/sources/` as a pure function
with a test, not into a prompt.
