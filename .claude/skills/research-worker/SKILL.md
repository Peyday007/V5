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
2. **Know the decision before reading anything.** State, from the assignment and the
   research report (`brain_research_report` → `toolkit.questions.list`), five things:
   the opening or arrangement affected; the decision it can change (its screening
   verdict, or the plan that rests on it); the structural link it addresses (payer,
   reachable buyer, demand, capture mechanism, offer and price, volume, acquisition,
   fulfilment, costs and capacity, payment and settlement, obligations and exposure);
   the expected value of resolving it; and why the evidence Brain already holds is
   insufficient. A question that names none of these is curiosity, not research:
   report it (`brain_report_blocker`) instead of reading for it.
3. **Reuse before you download.** Search what Brain holds first: `brain_search_evidence`
   for registered passages, the assignment's coverage (accepted shared findings), and
   the saved store — `brain_fetch_source` answers from a snapshot confirmed within
   `max_age_hours` with no network read. Reuse a finding only when its geography,
   population, timeframe, definitions and mechanism match this question; otherwise it
   is a different claim. Fetch only what is still unanswered.
4. **Find candidates.** A few broad `WebSearch` queries, then narrower ones per lane.
   Prefer primary pages (the publisher's own pricing, terms, posting, registry). PDF,
   DOCX and scanned pages go through the same `brain_fetch_source` call (Brain's document
   pipeline converts them); never another fetcher or converter.
5. **Read in one batch, by question.**
   `brain_fetch_source({work_item_id, urls:[…≤8], query:"<the fragment's question, condensed to its lanes>"})`.
   A planning session answering an open question from `brain_planning_context` names
   `goal_id` and `need_id` instead of `work_item_id`, then submits through
   `brain_planning_research`; an independent verifier's `brain_planning_verify_research`
   is the evidence gate.
   You get per source: `excerpts` (with `qualifier:true` on a caveat kept beside its
   sentence), `figures`, `saved` provenance, and `figuresCompared` across sources with
   `divergent:true` where they disagree. A page another fragment read today costs no
   network read (`reads.fromSaved`). Use `full:true` only if the excerpts lack what
   you need.
6. **Judge, then claim.** For each lane: the strongest passage, quoted verbatim from an
   excerpt, its `source_url` (the `finalUrl`), `retrieved_at` (the returned
   `retrievedAt`), publisher and date. Keep qualifications in the claim text. Where
   sources diverge, submit both figures with their sources — never an average. Where a
   lane has nothing, a `NEGATIVE_EXISTENCE` claim naming where you looked. An
   unreadable page is a claim with `retrieval_state` set, never an inferred page.
   Two sources that state different figures for the same thing are a contradiction:
   `brain_report_contradiction` names both claims; Brain's figure comparison
   (`figuresCompared`, `divergent:true`) has already flagged them and never averages.
7. **Submit and finish — or block honestly.** `brain_submit_claims` once, then
   `brain_complete_work` with a one-line summary. Heartbeat (`brain_heartbeat_work`) if
   work runs past half the lease; release (`brain_release_work`) rather than abandon if
   you must stop. When the evidence cannot be had (every route unreadable, the question
   unanswerable from published pages), `brain_fail_work` / `brain_report_blocker` with the
   reason — never a claim that pretends otherwise.
8. **You do not approve your own findings.** The evidence gate judges each claim and an
   independent verifier (another principal, PLAN/RESEARCH_VERIFY) confirms it; a claim
   reaches an opening's card, a screening decision and a plan only through them. A
   saved page that later changes is re-judged automatically: claims whose quoted passage
   is gone are marked stale, their openings reopened and the planning goal told
   (`server/services/sources/changes.ts`).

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
