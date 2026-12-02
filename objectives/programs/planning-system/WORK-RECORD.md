# Planning-system assignment — work record

The resumable record of the owner's 2026-11-30 assignment ("RUNPOD DEPLOYMENT AND WORKLOAD ROUTING" … "Then carry
that path through implementation and verification"). The assignment itself is `release-01.md` (verbatim). The
requirement-by-requirement ledger is `LEDGER.md` (generated; `tests/planningSystemLedger.test.ts` refuses an omitted
source item or drift). This file records what the ledger cannot: decisions, what is still open, and how to resume.

## Revision

- Branch `claude/runpod-planning-system-ol6j2x`, based on `production` at `8ee81cc` (PR #1403).
- Released revision: recorded below under *Evidence* once the merge and Deploy finish.

## Resuming

1. Read `release-01.md` whole, then `LEDGER.md`, then this file.
2. `npx tsx scripts/program-map-planning-system.ts` must print `"ok": true` with no omitted items.
3. `npm run finish -- status` shows the session ledger (R1…R154, the owner's list items verbatim).
4. Reconcile *Unresolved* below against production before deciding anything is done.

## Existing owners (the map, assignment section FIRST)

| capability | owner | assessment |
|---|---|---|
| objectives, constraints, permissions | `GoalContract` (`server/domain/sessionPlanning.ts`), `cash/authority.ts`, `goals/decide.ts` | sufficient; extended for a no-target starter contract |
| queues, leases, dependencies, continuation, recovery | `repos/workQueue.ts` (§19), `planningContinuationOf` + `continuePlanning` on the 5-minute goal tick | sufficient |
| discovery, research, evidence | `services/research/*`, evidence gate, `research_claims`, card facts | sufficient |
| planning, quantitative inference, calculations | `revisionForecast.ts`, `services/quant/*`, `cashTrace` | sufficient |
| reviews, audits, improvement, repair | `PLAN_REVIEW`, committee (§117), continuation, improvement loop (§87) | extended: blind review window; finding return paths; planning-defect detector |
| evaluation, regression, completion | `bench/planningReliability`, hidden cases, `COMPLETION-SPEC.md`, `finish-job.mjs` | sufficient |
| telemetry, reporting, resources | `deadlinePlan.ts` (§113), `gpuStatus.ts` (§121), `operator/resources.ts` | extended: no planning-session meter existed → `planningCycle.ts` + `planningMeter.ts` |
| repository-capable Claude connection | MCP connector + Factory (§27) | sufficient |
| RunPod | `cheap/runpod*.ts`, `cheap-lane.yml`, `docs/RUNPOD.md` | extended: A40/L40 planning-pool recipes, owner-configured network volume, retained-storage cost |

## Decisions

- **No Prefect, promptfoo or SigNoz.** The gaps were not scheduling, evaluation or tracing infrastructure: the queue,
  continuation, reliability bench and model bench already exist, and what was missing was a meter over Brain's own
  rows. Each would be a second owner (rule 6) with no consumer.
- **Return paths are a classification over findings Brain already records**, carried by the existing owners
  (`RETURN_OWNER` in `planningCycle.ts`); no new queue or work type.
- **A Brain defect is routed to the improvement loop (§87)**, not patched per plan: `planningDefectWeaknesses` raises a
  weakness when one mechanism recurs on ≥ 3 goals and ≥ 10 % of planning checks; `PLANNING_BRAIN_DEFECT_RATE` is the
  metric §87 measures before and after the Factory repair.
- **Blind review window, not hidden storage.** Reviews stay whole in the record; a reader holding a live lease on a
  revision's review it has not recorded does not receive other reviewers' verdicts on that revision.
- **Starter plan = `targetCents: null`.** Nothing stands in for the absent number; a target the stored goal does not
  state is refused unless explained (so neither $1 nor the historical $10,000 goal is imported). Qualification judges
  evidence, chain and execution, never reach.
- **Forecast refuses defaults.** `deadlinePlan.estimateKind`'s unmeasured default × 1.5 is not used: fewer than three
  completed runs of a kind make the finish UNKNOWN with the smallest calibration named. Forecasts are recorded
  (`PLANNING_FORECAST`, at most hourly, only when changed) and, from three finished goals, their median actual/forecast
  ratio corrects the next one.
- **Costs.** GPU spend is the pool's measured spend (not attributed per goal); the subscription is a flat invoice
  (`BRAIN_CLAUDE_SUBSCRIPTION_USD_PER_MONTH`, else UNKNOWN) and never divided per goal; token estimates are UNKNOWN
  because subscription sessions do not report them, and would never be added to charges.
- **RunPod.** One shared card per recipe (A40, L40 benched beside it). Persistence only through a network volume the
  owner created (`BRAIN_RUNPOD_NETWORK_VOLUME_ID`), weights cached under `/workspace/hf`; its cost at RunPod's published
  $0.07/GB-month is reported apart. Nothing was provisioned.

## Completed (implemented and tested)

- Verbatim assignment, generated ledger, omission check, this record, the CLAUDE.md pointer.
- `server/domain/planningCycle.ts`: return paths, mechanisms, repairs across revisions, ineffective repairs, meter, forecast.
- `server/services/planning/planningMeter.ts` + MCP `brain_planning_report`; forecast recording on the goal tick.
- Blind review: `reviewsVisibleTo` (`domain/planReady.ts`), `blindReviewOf` (`sessionPlanning.ts`), applied in
  `brain_planning_state` and `brain_planning_context`.
- Starter contracts across `domain/sessionPlanning.ts`, `revisionForecast.ts`, `goals/plan.ts`.
- Improvement loop: `planningDefectWeaknesses`, `planningDefects`, metric `PLANNING_BRAIN_DEFECT_RATE`.
- RunPod: `qwen3-32b-awq-a40`, `qwen3-32b-awq-l40`, `podVolume`, `retainedStorageUsdPerMonth`.
- Tests: `tests/planningSystemCycle.test.ts` (pure rules + two real-service journeys), `tests/planningSystemLedger.test.ts`.

## Unresolved

- **RunPod measurement and live operation (PS-RUNPOD-06, -01 live).** The A40/L40 bench needs paid bench pods; this
  assignment authorizes no paid compute. Prepared: `cheap-lane.yml runpod-bench` with
  `recipes: baseline,qwen3-32b-awq-a40,qwen3-32b-awq-l40` and `max_usd_per_hour: 0.85`. Not demonstrated.
- **Persistent volume.** Needs a network volume the owner creates (billable resource) and
  `BRAIN_RUNPOD_NETWORK_VOLUME_ID` / `BRAIN_RUNPOD_VOLUME_GB` set; until then pods keep `volumeInGb 0`.
- **Subscription invoice.** Reported UNKNOWN until `BRAIN_CLAUDE_SUBSCRIPTION_USD_PER_MONTH` is set.
- **General planning reliability in the report.** The bench result is not stored as a row the report can read; the
  report says UNKNOWN and names the command.
- **Farther-out lifecycle mechanisms** (hiring, delegation, multiple units, capital allocation) are checked only where a
  plan names them; no plan has, so they are not demonstrated.

## Evidence

- `npx tsx scripts/program-map-planning-system.ts` → ok, 188 items, 0 omitted.
- `npx vitest run tests/planningSystemCycle.test.ts tests/planningSystemLedger.test.ts`.
- `npm run typecheck`, `npm run test:impacted` on the branch.
- Merge, Postgres suite and Deploy: filled in by the release.

## Next actions

1. Merge into `production`, watch the Postgres suite and Deploy to termination, verify `brain_planning_report` on
   production.
2. When the owner authorizes the bench spend: run the A40/L40 bench and record accepted work, latency, memory and $/accepted.

## Correction 2026-12-01: progress, forecast, resource and timing semantics

Owner's correction assignment (2026-12-01), against production snapshot `36ded18`. Branch restarted from canonical
`dc86575` (after #1411 and #1415 from other sessions; their changes to `planningMeter.ts` — the exported `gpuReading`
the research report reuses — were kept and corrected with it).

### Confirmed causes and corrections (PR #1417)

| defect (confirmed in code) | correction | test (`tests/planningSystemCycle.test.ts`) |
|---|---|---|
| EXHAUSTED actions counted as `progress.satisfied` | `satisfied` = mechanisms a later revision's check no longer has (outcome evidence); `exhausted` lists the spent approach beside its still-unresolved requirement | "an exhausted approach is not progress", "satisfied requires outcome evidence" |
| failed/cancelled work counted in throughput | `progress.failedWork`; only SUCCEEDED counts as completed | "failed and cancelled work…" |
| unreadable continuation silently became an empty list | `errors: CONTINUATION_UNREADABLE …`, requirement lists `null`, forecast `{ error }` | "unreadable continuation data…" |
| "no schedulable actions" read as done | `knownWork` UNKNOWN "not completion of the objective"; `outcome` separate | "no queued work while the objective is unmet…" |
| conditional experiment vs accepted plan | `readiness.outcome` ACHIEVED / NOT_ACHIEVED / EXPERIMENT_PUBLISHED_NOT_ACHIEVED + `publishedStance` | "a published conditional experiment…" |
| readiness / activity / reliability conflated, reliability always null | three fields; activity ADVANCING / STALLED / IDLE / STOPPED from the last 24 h; reliability = latest `evolution_results` row for `planningReliability`, else UNKNOWN naming the recording step | "keeps readiness, workflow activity and general reliability…" |
| capacity = distinct historical workers; forecast forced ≥ 1 worker | capacity = each pool's current reading (`engineering/watchdog` utilization): KNOWN slots / ZERO / UNKNOWN; ZERO or UNKNOWN → no finite forecast + calibration | "historical workers are not capacity…" |
| dependencies built then cleared; work summed by stage | `deadlinePlan.schedule` extended with per-pool capacity (`SchedulePools`); the forecast keeps review-after-continuation and verify-after-research edges; independent pools overlap; one pool contends | "keeps dependencies…", "two workers on one constrained pool…" |
| running tasks re-forecast at full duration | remaining = p80×attempts − elapsed; past it → UNKNOWN, "no remaining-time guarantee" | "running work counts by its elapsed time…" |
| queue drain presented as completion; external blockers beside a finite forecast | `knownWork` (scope: currently known schedulable work) vs `outcome` (base rate of goals that reached a qualifying plan, ≥ 3, else UNKNOWN: unbounded further work); `externalWaits`, `conditionalInternal` | "separates the known-work drain from the requested outcome…" |
| what-if = +1 logical worker × GPU rate | one entry per real change: ADD_SESSION / REMOVE_SESSION (scheduled on ROUTINES), GPU_CONCURRENCY (time UNKNOWN, incremental $0), ADD_GPU (time UNKNOWN; incremental = added card only), CHANGE_GPU_OR_MODEL (cites the last bench), CPU_ONLY | "resource changes are evidence-based" |
| stage timing from the last lease only, retries from all attempts | `bin_events` lease history: elapsed, worker-held (Σ leases), waiting; last-lease-only with retries is a labelled lower bound; active compute UNKNOWN | "elapsed, worker-held and waiting come from every lease…" |
| `spentUsd24h` ← `gpuStatus.spend.todayUsd` (calendar day) | `calendarDayUtc` and `rolling24h` (RUNPOD_POD samples, read even when the GPU is unconfigured); no samples = UNKNOWN; same fix in `domain/researchMeter.ts` | "names spend by its window…" |
| forecast cache key missed capacity/dependencies/blockers; calibration against any PLANNING_FINAL | key = known/outcome forecast, critical path, constraints, external waits, pool readings; each record names `predicts` KNOWN_WORK (actual = first continuation STATE with no schedulable work) or OUTCOME (actual = first *qualifying* PLANNING_FINAL); old records without `predicts` are not used | "calibrates only against what a forecast predicted", "a resource change changes the recorded forecast’s inputs" |

Report entry point: `brain_planning_report` (connector, 60 s call limit) and, new, `goals.yml command=report goal=<id>`
(read-only, inside the production container, no time limit; prints `REPORT_JSON` and the goal's last 40 planning events).

### Rehearsal failures under CPU load (investigated, not changed)

`rehearsalPositive` failed twice under load with an audit candidate reading "conservative whole-plan lower bound
0.0%". The forecast engine is seeded and has no time budget (`revisionForecast.ts`): the 0% is a complete calculation
over the evidence present in that run — the operational-failure bound `maxOrders × (1 − p05(success))` reaches 1 when
the execution-success evidence is thinner (fewer verified events when verifications had not finished under load). So
it is not a timed-out computation labelled adverse; it is thin evidence correctly read conservatively, and the label
ADVERSE_EVIDENCE says "a finding about this plan's inputs". Open defect (not fixed here): a check taken while
verifications of its own evidence are still queued should say so (MISSING_EVIDENCE pending verification) rather than
ADVERSE_EVIDENCE. Both failures passed in isolation and on re-run; no assertion was weakened.

### RunPod (current facts, 2026-11-30 18:35Z, `brain_operator_capacity`)

- Authorization: continuous, $2.50/h, recipe `gpt-oss-120b-a100`, since 2026-11-24. GPU **not in the lane**
  (`BRAIN_RUNPOD_MODE` not primary): research runs on the free models. Pod `y7us619p8bi0to` last observed
  2026-11-29 10:21Z (UNOBSERVED since). Balance $173.36; spend since authorization $260.38.
- Last bench (cheap-lane 46401467902): A40 not ready in 30 min, L40 out of stock, $0.28.
- Both A40 diagnoses (46409556355, 46487362292) ended `FAIL fetch failed` with no pod and no charge: **cause
  confirmed** — RunPod retired REST v1 (`rest.runpod.io`), and `runpod-diagnose.ts`, unlike `createPod`, had no
  GraphQL path. The parallel research-system session fixed it the same hour (#1418: `createPod` + API v2 container
  logs); this branch's own GraphQL sampler was dropped in favour of it and the duplicate dispatch (46487950637) was
  cancelled before it created a pod.
- **Measured startup** (cheap-lane run 46487780217, #1418's diagnose, recipe `gpt-oss-20b`, RTX A4500 COMMUNITY
  $0.19/h, ~$0.10): minute 1–27 the host pulled the vLLM 0.11.0 image layers (4.9 GB + 1.3 GB + …); vLLM started at
  minute 27, compiled and captured graphs in ~32 s, served `/v1/models` at **minute 32**. So a cold pod on a host
  without the image cached needs > 30 minutes before it can answer — the A40 bench's 30-minute window
  (46401467902) ended before a cold start could finish, which is consistent with its "not ready" without any GPU
  defect. **Not yet measured on the A40 itself**; the decision-relevant calibration is one A40 diagnose with a
  ≥ 40-minute window (the new script's default) — about $0.40 at $0.59/h, inside the standing $2.50/h authorization.
- The A4500 serving `gpt-oss-20b` at $0.19/h is a measured success of a sub-$1/h card (the owner's preference);
  its quality and accepted-work-per-dollar on Brain's tasks are not yet benched. Production research continues on
  the free models (GPU not primary): that calibration does not block any planning or research work.
- **Bench, cheap-lane 46494094269** (research-system session, `runpod-bench recipes=gpt-oss-20b,qwen3.8-27b-awq`,
  RTX A5000 COMMUNITY $0.16/h): `gpt-oss-20b` READY after 663 s (11 min; this host's image pull was faster than the
  A4500's 27 min, so cold start is host-dependent and must not be read as a constant). It scored quality 0.82,
  director 0.70, tool success 0.95, median 6.5 s; weakest at `intervention_verify` (0.15, off-shape `basis`) and
  `experiment_judgment` (0.64). `qwen3.8-27b-awq` NOT READY after 3015 s (50 min). Both pods deleted (23 + 50 min,
  ≈ $0.20). **WINNER none**: no candidate passed the tool tasks with director ≥ 0.8, so no GPU model replaces the
  free lane's director work. This is measured evidence for the CHANGE_GPU_OR_MODEL what-if: a sub-$1/h 20B card
  serves but does not meet the director bar; the forecast's GPU legs stay UNKNOWN on time, not on capability.
- **A40 startup failure — root cause found.** cheap-lane 46511594680 created nothing ($0): the lane's default $0.24/h
  ceiling refused both A40 listings (SECURE $0.59/h, COMMUNITY $0.35/h). Re-dispatched as cheap-lane 46512048832 with
  `max_usd_per_hour=0.60` (inside the owner's ~$1/h preference and the standing $2.50/h authorization): pod
  `mhwnmz5g0htzf5`, vLLM 0.11.0 started at minute 1 (image cached on that host), loaded the weights, reported 22.29 GiB
  of KV memory, then crashed capturing CUDA graphs with
  `ValueError("type fp8e4nv not supported in this architecture. The supported fp8 dtypes are ('fp8e4b15', 'fp8e5')")`
  and restarted in a loop until NOT READY after 40 min; deleted, ≈ $0.40. **Cause: the recipe's `--kv-cache-dtype fp8`
  — Ampere (A40, A6000, A5000, 3090, A100) has no fp8e4nv.** The earlier "A40 not ready in 30 min" was the same loop,
  not only a slow cold start; the qwen3.8-27b-awq NOT READY on an RTX A5000 (46494094269) and the 8B's HTTP 500s with
  FP8 KV (2026-11-12) are the same class. **Correction**: `AMPERE_GPUS`; the A40 and 48 GB recipes use a bf16 KV cache
  (22.29 GiB ≈ 89K tokens of Qwen3-32B, enough for 64K); the 27B moves to the Ada RTX 4090; the legacy 8B keeps to its
  Ada cards; a guard test refuses any recipe that puts an FP8 KV cache on an Ampere card. **Not yet measured**: the
  corrected A40 recipe serving, and its quality and throughput (one `runpod-bench recipes=qwen3-32b-awq-a40` at
  `max_usd_per_hour=0.60`, ≈ $0.40–0.60). This calibration does not block planning or research: production stays on
  the free models meanwhile.

### Authenticated live report (production, release 2850b19 — LIVE evidence, not test evidence)

Route: `goals.yml command=report goal=wst_a5329340d2314da7b898` (run 46511204814, 2026-11-30 20:55Z), which runs
`goalsCli report` inside the Fly container over the deploy's authenticated `flyctl ssh`; nothing is exposed
anonymously. `SERVING_REVISION 2850b192c7757eda149978e9a67e9bd8c9306b58`, `GOALS: OK`, `errors: []`.

| question | live answer |
|---|---|
| advancing? | **ADVANCING** — 6 items completed and 39 revision/check events in 24 h; 0 leased at the read |
| readiness | `EXPERIMENT_PUBLISHED_NOT_ACHIEVED`: rev_0bf28cd9d414_853351 is published CONDITIONAL (an experiment), 0 open check problems — not counted as an accepted plan |
| satisfied | 163 mechanisms, each with the later revision's check that no longer raises it |
| unresolved | 149: 108 research questions in progress, 40 waiting (re-ask delay, asking 1 of 3), 1 blocked |
| exhausted | 5 research questions asked 3 ways without an answer — reported apart, not counted as satisfied |
| blocked | 1, owner-only: `CONTACT_BUYER` authority plus a Stripe key for the business goal's experiment (not this assignment) |
| failed work | 3 PLAN_CONTINUE items CANCELLED, no failure category recorded — not counted as progress |
| queue | 1 PLAN_VERIFY queued 101.7 min (FREE_LANE, after the 108 research items) |
| timing | PLAN_REVIEW 5 items: elapsed 563.6 min, worker-held 13.1 min, 0 retries; PLAN_CONTINUE worker-held UNKNOWN (no lease rows for every item); active compute UNKNOWN (not measured inside leases) |
| GPU | RUNNING $0.22/h; calendar day UTC $0.08; rolling 24 h $0.06 from 3 samples; retained storage UNKNOWN (no network volume) |
| reliability | `planningReliability` bench: 36/40 = 0.90 (Wilson 0.77–0.96), held-out 0.86, 0 critical failures |
| known-work forecast | **UNKNOWN** — pool capacity unread (see defect below) |
| outcome forecast | **UNKNOWN** — revisions may raise new findings; 0 goals have reached a qualifying plan with a recorded loop (3 needed for a base rate); 40 external waits |
| what-if | ADD/REMOVE_SESSION 0 min (no routine work open); GPU_CONCURRENCY, ADD_GPU, CHANGE_GPU_OR_MODEL time UNKNOWN with the calibration named; CPU_ONLY 0 |

**Workflow loop, observed live** (events from the same read): rev_4b75efe8355e check 1 problem (10:25) → next revision
rev_d97b0b3bc88d check 0 problems (10:42) → independent review PASS (10:44) → continuation sends 6 questions to research
(10:45) → … → rev_0bf28cd9d414 check 0, review PASS (18:49) → continuation sends 1 question to research → a worker
session submits research for conversionRates (19:14, awaiting the evidence gate) → the Brain planner re-reads
NEEDS_EVIDENCE (20:20, 20:26, 20:39). So finding → revision → recheck is demonstrated live; finding → research
work → worker result is demonstrated; a revision built on that research result has **not yet** happened.

**Defect found and fixed here** — pools UNKNOWN on production: the report runs in a fresh `goalsCli` process that holds no
earlier utilization reading, and the live read did not finish within the 20 s interactive bound, so both pools read
`engineering watchdog utilization unavailable` and the known-work forecast stayed UNKNOWN. Correction: the one-shot report
waits up to 150 s for a live reading, and a missing reading now names the watchdog's own reason
(`poolsNow(boundMs, read)`; test "a pool reading that does not arrive names why capacity is UNKNOWN").

**Observed, not changed**: the report took 261.6 s on production while the database pool was saturated (19:33 event: 8/8
connections, 12 waiting), which is why the interactive MCP `brain_planning_report` (60 s) times out; the CLI route is the
working authenticated entry point. The same CONDITIONAL revision is re-published as PLANNING_FINAL on every continuation
pass (8 times in 2.5 h): repeated events, no state change.

### Release evidence (2026-11-30)

- PR #1423 (pool reading bound) → 35379cf; Postgres suite 46516719279 success; Deploy 46516753734 success.
- PR #1424 (Ampere FP8-KV correction + `outcome` inputs in `goals report`): the first merge attempt hit HTTP 405 (base moved);
  it was retried and merged as 19cd124 (in production 2c42419); Deploy 46540490076.
- A40 bench 46527888696 ran on 53e795f, **before** the correction: `NOT READY qwen3-32b-awq-a40 after 3021s`, pod deleted
  after 50.4 min at $0.59/h (≈ $0.50). The failure reproduced while the recipe still asked for FP8 KV; that does not
  prove the correction works. The re-bench on the corrected SHA is recorded below when it ends.
- Deploy 46540490076 on 2c42419 (contains 19cd124) refused the release: SQLite shard 4 failed
  `goalPlanReadsNewEvidence` › "re-reads on the next pass past the floor…" with `Test timed out in 30000ms` (31.4 s),
  and the Postgres suite on that SHA had a shard still re-running. Cause, measured: the first goal read in the file
  loads the scenario engine — 13.9 s locally against 4.9 s for the same read warm — so on a loaded CI shard it
  crosses the 30 s default. This is load sensitivity in a test bound, not a planning-correctness defect (R111): the
  test's assertions are unchanged; only that one test's bound is set to 90 s with the measurement cited beside it.
- PR #1432 (test bound) → 5db905c; Deploy 46545812944 **success**; production serves 5db905c (`SERVING_REVISION`).

### A40 re-bench on the corrected recipe (cheap-lane 46540555236, SHA 2c42419) — LIVE

`READY qwen3-32b-awq-a40 after 164s` (before the correction: `NOT READY … after 3021s`). WINNER `gpu:qwen3-32b-awq-a40`:
quality 0.90, tool 0.98, director 0.88, $0.0008/task, median 27 s, at $0.59/h (A40, SECURE). Pod deleted after 55.8 min
(≈ $0.55). Root cause confirmed by the fix: `--kv-cache-dtype fp8` cannot run on Ampere (no fp8e4nv); bf16 KV serves.
Not yet measured: concurrency scaling on the A40 and production serving with this recipe as primary (separate calibration).

### Authenticated live report on 5db905c (goals.yml 46550792037, 2026-12-01T01:07Z) — plan-outcome inputs

| measure | value (MEASURED unless marked) |
|---|---|
| plan | published CONDITIONAL experiment; Brain planner NEEDS_EVIDENCE (22:07Z), status CANDIDATE_ONLY, p = none |
| research questions | 217 over 57 openings: 150 OPEN, 38 RESOLVED, 29 WITHDRAWN |
| answer rate | resolved 21 / 24 h, 31 / 72 h, 34 / 7 d; asked 79 / 24 h, 136 / 72 h |
| time to answer | open→resolved p50 110 min, p90 816 min |
| missions | 3 RUNNING, 3 FAILED, 6 DONE |
| known-work drain | FORECAST 2026-12-02T17:06Z (12:06 Detroit), pools ROUTINES 12, FREE_LANE 60 (pool fix live) |
| PLAN_VERIFY | queued 354 min behind 106 research items on FREE_LANE |
| outcome forecast | UNKNOWN as a date: questions are asked ~4× faster than answered (79 vs 21 / 24 h), so the open set grows; no goal has yet reached a qualifying plan (0 of 3 needed for a base rate) |

Plan readiness is **not** proven by these corrections. Earliest point a qualifying verdict can be read (ESTIMATE): after
PLAN_VERIFY runs, bounded by the known-work drain ≈ 2026-12-02 12:06 Detroit, and only if research has raised an opening
to the 90 % bound by then — which no measurement yet supports. Owner-only: CONTACT_BUYER authority and a Stripe key
for the business goal's execution (not for these corrections).

## Release 02 — the planning glass ball's governing goal (owner correction, 2026-12-01T07:10:36Z)

Recorded verbatim: `objectives/programs/planning-system/release-02.md`. Governing goal (`PLANNING_GOAL`,
`server/domain/planningCycle.ts`, shown in the production report as `structural.goal`): structurally sound, executable
and defensible plans for unfamiliar objectives, judged by the complete rubric (verdict AND end-to-end), with no
percentage finish line. **Superseded, kept as history, never governing**: the universal ≥ 0.90 planner accuracy, the
postcard plan's readiness date, financial-goal probability, deployment/queue forecasts, Stripe/contact authority, and any
completion claim derived from them (`SUPERSEDED_READINESS`; the earlier `readiness` section is now `governs: false`).

### Structural baseline (local public run on e976805, 2026-12-01 07:10Z; 40 public cases)

Verdict level 36/40, but end-to-end **23/40 structurally sound**; production's 50-case result (public + 10 hidden,
55653d6) was 42/50 verdict and 28/50 end to end. Mechanisms on the public set:

| mechanism | cases |
|---|---|
| ESTIMATES_CONTRADICT (economics do not reconcile) | 14: fam-02, 03, 08, 12, 13, 14, 16, 17, 18, ho-02, 03, 09, 14, 16 |
| UNSUPPORTED_REACH | 2: fam-15, ho-03 |
| UNJUSTIFIED_REFUSAL | 2: mv-03, mv-04 |

### Repair cycle 1 — signed agreements ignored by the pathway contribution (measured)

- Earliest mechanism: `contributionOf` (server/services/goals/pathways.ts) counted only new deals at the measured
  close, so an opening whose written agreements already covered the gap netted ~$0 at the low corner while the
  simulation's adverse case collected the agreements. 11 of the 14 contradicting cases rest on agreements.
- Repair: `agreedContribution` adds the agreements' value (gross) and value less delivery cost (net, `agreedToward`,
  the reading the engine and gate share) at each corner whose settlement lands inside the days left.
- Result: **23 → 33 / 40 structurally sound, 10 fixed, 0 regressed**, verdict level unchanged (36/40).
- Timing: diagnosis → repair 2.6 min (07:14:35 → 07:17:12Z); repair → evaluated 3.4 min (bench 147 s on 3 workers).
- Remaining public failures (7, three mechanisms): reach/collections counted from openings the reading says cannot
  transact (fam-15, ho-03, fam-17); the pathway low corner compounds every low (fam-13, fam-18); wrong blocker or a
  refused viable marketplace (mv-03, mv-04). Hidden-case transfer is measured by the next production Evolution eval.

### Repair cycle 5 — one buyer shown read as an infeasibility (2026-12-01, measured)

- Earliest mechanism (mv-03): the strategy's best case counts a one-off at its single deal; a one-off whose only
  evidence is one named payer's one order cannot reach the gap, so `plan.ts` filed "cannot reach … at most 4800"
  (an infeasibility) and named CONVERSION. How many buyers exist is unknown, not refuted, and no close rate could
  reach the target. Routed: planning logic.
- Smallest general repair: a one-off with a supported price, no agreement and no evidenced volume, whose strategy
  falls short, fails the strategy's MARKET_VOLUME link (first) instead of filing an infeasibility.
- Timing: repair applied 12:21:06Z, full public rerun finished 12:29:23Z, with one crash found and fixed on the
  way (the next-test lookup expected a member-level failure). Repair→evaluation 8.3 min.
- Result on the 42 public cases: structurally sound 37 → 38, verdict 40 → 41, **0 regressions**; fixed: mv-03.
  Hidden transfer: scored by the production Evolution eval on release.

### Known structural failures left explicitly unresolved (with their mechanism and route)

| case | class | mechanism | route |
|---|---|---|---|
| fam-13 roofing | ESTIMATES_CONTRADICT | the simulation sweeps an unsized volume across its convention range (held at the centre), so its adverse world collects 4,021 against a 3,000 gap, while the pathway's bound reads the unknown at its floor (200). The verdict (NO_PLAN, MARKET_VOLUME) is right; the two downside figures do not reconcile. | planning logic: an unestablished decisive input must not raise the simulated adverse case; touches every plan's reach, so a cycle of its own |
| fam-18 property | ESTIMATES_CONTRADICT | the same estimator split on an unmeasured close rate (626 vs 17 against 5,000) | same repair as fam-13 |
| mv-04 marketplace | UNJUSTIFIED_REFUSAL | 2,300 comparable sales a year across 40 sellers (~190 a month) against 39 needed in 30 days; the planner reads the share as unestablished (cautious 116 of 1,000) and names MARKET_VOLUME. The refusal reason is arguable, and the case's period for "4% of 1,500 visitors" is unstated. | review of the case's expectation and of share-of-market volume |
| sc-02 physical work | ALTERNATIVES_NOT_COMPARED | the single opening is excluded for the owner's physical work, and no strategy is constructed with an independent performer (the fulfilment link that would change it) | improvement: construct a hired-performer variant before concluding |

### Coverage map (structural standard and historical failure classes)

Session check codes, grader classes, failure-memory mechanisms and tests were mapped item by item. Gaps found, to be
closed by later cycles: alternatives are not required for executable plans; settlement and continuing obligations are
not steps; a posted price, a single payer and a substituted milestone have no session check; reviewer quality and
improver search are unchecked; no bench case for inherited terms, assistant-written plans, physical work, software
fulfiller with unowned human delivery, conditional-as-proven, or a reviewer approving an incomplete plan.

### Release evidence

PR #1445 (scheduling fix) merged as c21590d, but Deploy 46593840069 was refused: the Postgres suite failed on
`rehearsalPositive` ("the search completes"), the same load-sensitive search that failed SQLite on 37dd4f2. It blocks
releases (3 of the last 6 deploys), so it is being repaired in parallel on `claude/rehearsal-load-determinism`.

## Release 03 — the Agent Toolkit Team in the planning glass ball (owner, 2026-12-01)

`docs/AGENT-TOOLKIT.md` read in full; `npm run toolkit:check`: every check passed (superpowers at project scope,
Context7 declared, approved, keyless in the repo, live handshake, version-matched vitest 2.1.x docs).

**Path traced before changing it.** structural gap → path research (`goals/pathResearch.ts` FIELDS_FOR, plus the
current revision's estimated links via `revisionPlanOpenings`) → `cash_needs` question (`questionKey`) →
`startDependentWork` (`cash/operate.ts:1400`) → mission and research fragment on the work queue → worker
(`.claude/skills/research-worker/SKILL.md`, the free lane) reading through `brain_fetch_source` / `readSourceSaved` →
`brain_submit_claims` → evidence gate (independent verifier) → `applyResearchAnswers` (`purchasesOnly`) → card facts →
Brain's planner re-read → continuation → session revision → check → independent review. No new queue, task type or
scheduler was added; every step is an existing owner.

**Changed (smallest general repairs):**
- Link coverage: the existing questions now also ask customer-acquisition cost (`access`), recurring costs
  (`directCosts`) and refund/dispute windows and continuing obligations (`timeToFirstCash`).
- Saved-versus-network reads were not measurable (a saved read left no trace): `source_snapshots.served_count`
  (migration 167 / pg 158), incremented on every saved read.
- Toolkit failures: `brain_fetch_source` routes a failing read through `reportFailure` (RESEARCH/RECOVERY, with the
  work item); an unreadable page stays a reported finding, never a failure.
- `planningReport.research`: links missing, research tasks per link by state, each finding's provenance (goal, the
  revision that read it, link, question, URL, saved-source version and retrieval time, passage, locator, figures with
  units, population/geography/timeframe/definition, freshness and invalidation, contradiction, retrieval state,
  verifier decision), acceptance rate, saved vs network reads, conflicts (reported, never averaged), changed sources,
  research and evidence-to-revision durations, bottleneck, and this goal's plan timeline. Extraction decides nothing.
- **Excerpt defect found by the bench and repaired** (`freeLane/worker.ts` `sentencesOf`, `pageSentences`, shared by
  `excerptsFor`): a line under 20 characters was dropped before scoring, so a pricing tile's "2.9% + 30¢" never reached
  the selector; and a bare table row ("2,500 Best value $1,649") scored zero because it repeats none of the question's
  words. A short line stating money or a rate is kept, a figure the question names or a money figure when it asks for one
  scores, and a figure-only line carries its label's score. Regression test fails without the repair, passes with it.

**Research-toolkit comparison on a real planning fragment** (`bench/researchToolkit/planning-case.json`; goal
wst_a5329340d2314da7b898, revision rev_d2ddadd5fc10: the selected edition's price, route volume and mailing cost, and the
settlement follow-up; report `bench/researchToolkit/planning-report.json`):

| | baseline | saved, before repair | saved, after repair |
|---|---|---|---|
| network reads | 7 | 4 | 4 (follow-up fragment: 0 network, 3 saved) |
| characters into the worker's context | 202,741 | 41,976 | 46,781 |
| elapsed | 2.4–3.3 s | 0.6–1.6 s | 0.6–0.7 s |
| load-bearing passages retained | all (full text) | 2 of 4 | **4 of 4** |

## Release 03 (instruction team) — the shared instruction referee attached to this glass ball (owner, 2026-12-01)

Owner text: `release-03.md` (verbatim). Glass ball: **planning**. Governing goal: **INT-PLANNING-SYSTEM v2**,
the verbatim AUTHORITATIVE GOAL of `release-02.md`. It is already registered through `owner_intents`; nothing is
inherited from the mailer, the $10,000 goal or any example. The research glass ball's objective is its own session's to
register; the mechanism here (`server/services/intent/gate.ts`, `server/domain/instructionFidelity.ts`) is the
shared one both use.

### Transitions and what enforces them (implemented; synthetic evidence in `tests/sessionPlanningPath.test.ts` "release 03")

| transition | enforcement (before it happens) | on REJECTED / no verdict |
|---|---|---|
| owner objective → contract (derived requirements) | `contractWeakenings` + `refereeHold(establish_contract, BEFORE_WORK)` | contract not written; PLANNING_HELD |
| work selection → continuation dispatch | `refereeHold(dispatch_continuation)`; item carries owner intent verbatim, keyed by intent digest | not queued; waiting items kept |
| revision → review dispatch | `refereeHold(dispatch_review)` on stamp + aim (`milestoneOf`) + the revision's claim (shared policies); stale queued items cancelled | no item; `reviewHeld` |
| research → verification dispatch | `refereeHold(dispatch_verification)`; item carries owner intent; keyed by goal + intent | no item |
| evidence acceptance | `refereeHold(accept_research, REVIEW)` on the submission's stamp | refused before the evidence gate |
| review | referee + gate; no verdict, any rejection, or a PASS the policies refuse | not recorded |
| stop (completion by stop) | `refereeHold(record_stop_review, COMPLETION)` on PASS | stop not passed |
| finalization | referee + evaluator conformance (release 02) | blocker |
| report: planner READY | `intentGate` PLANNER_READINESS on structural evidence; P13 refuses one goal's plan | status HELD with reason |
| report: progress | `intentGate` PROGRESS | satisfied mechanisms withheld with reason |

Every planning call reads INT-PLANNING-SYSTEM through `sessionPlanning.fidelity()` (independent audit's first
divergence: the defaults had been INT-PLANNER-READINESS). An unavailable referee holds the transition, records
PLANNING_HELD, and reports to the failure memory under M-INSTRUCTION-DRIFT.

Defects the probes found and repaired: an intent read begun before a correction re-cached the superseded version
(generation guard in `gate.ts`); a verification item was reused across goals and across a correction (its key now
carries the goal and the intent).

### Independent evaluation

The first audit (fresh subagent; it read the release files and the code, not this record) judged commit 8a2ee017
**DIVERGES**, and recorded that through `npm run intent -- semantic`. Its first divergence was the wrong governing
intent; it ranked nine gaps. Each gap and its resolution:

1. Wrong intent: repaired.
2. Digest-only dispatch: repaired; the aim and the claim are now judged.
3. Submit gate advisory: repaired; review dispatch is held on the claim.
4. Review recorded with no verdict, on other rejections, or on a refused PASS: repaired.
5. Contract kept on an unreadable intent: repaired.
6. Continuation, stop review and re-issued verify items carried no intent: repaired.
7. Report fields were advisory: repaired.
8. P13 is emitted by no server path: it is reachable through `brain_intent_judge_claim`. Stated.
9. Stale review items were never cancelled: repaired.

Remaining, stated:

- Research question raising (`pathResearch` → `startNeedWork`) carries no owner intent. It is research work selection,
  shared with the research glass ball; route: `server/services/goals/pathResearch.ts`.
- Finalization relies on the independent review (which receives the owner's words verbatim) as its semantic judgment.
- The intent cache is per process for 30 s.

### Third independent audit (on merged #1478, origin/production e8b5993a, 2026-12-02)

A fresh evaluator read release-03.md, the code at the canonical tip and the tests. Verdict **NOT DONE**: earlier gaps
(a) and (b) were partly fixed, and (c), (d) and (e) were only partly fixed. It found two new high-severity findings and
four medium ones. Resolution:

1. **High — a gate-refused reviewer PASS let planning stop with a known structural defect.** The continuation counted
   the refused PASS as a completed review. Repaired: a refused PASS is not a completed review. Its violations become
   `ContinuationFacts.defects`, and the continuation gets a `REPAIR_STRUCTURE` session action. A repair that leaves the
   defect becomes BLOCKED with its evidence, never an exhausted action a stop can step past. A real fixture
   (`planningContinuation` test 2, a reviewer PASS of a revision with open research) now reads APPROVAL_AS_EVIDENCE and
   repairs it, instead of "a completed independent review".
2. **High — a plan published under superseded owner instructions stayed current.** Repaired: the governing intent is now
   part of a published plan's basis (`intentDrift`). A corrected intent, or a plan with no intent stamp, makes the final
   stale, and REPLAN_STALE re-plans it. An unreadable intent changes nothing there; the transitions hold on their own.
3. **Medium — planning research acceptance judged under INT-PLANNER-READINESS.** Repaired:
   `acceptanceTransition('PLANNING')` uses INT-PLANNING-SYSTEM. `recordRefusal` takes the intent, and the planning
   `fidelity()` binds it.
4. **Medium — a held review dispatch was never retried.** Repaired: an outage hold on the current revision's review is
   retried by `continuePlanning`. A refusal hold is a structural defect of the revision, repaired like finding 1.
5. **Medium — the planner READY claim passed on two or more cases of any kind.** Repaired: it needs at least two sound
   unfamiliar (hidden or held-out) cases. Otherwise it is SINGLE_GOAL_PLAN evidence and P13 refuses it.
6. **Medium — forecasts not judged.** Partly addressed: the recorded OUTCOME forecast is labelled THIS_GOAL_PLAN and
   `governsSystemReadiness: false`. The READINESS forecast is the structural one. No FORECAST claim is gated yet.
   Stated as a remaining gap.
7. (b) **Stop-review dispatch not held.** Repaired: it goes through `refereeHold('dispatch_stop_review')`.

Still stated, not repaired here:

- `runBrain`, `admitRoutes` and `submitRevision` recording are not held. Enforcement is at review dispatch.
- The `pathResearch` → `startNeedWork` tick path is held by the research intent only.
- No production caller passes `subject.requirements`, `example` or `semanticRequired`.
- `readinessOf` reads only the latest review.

### Production probes on the release-03 integration (LIVE evidence; deploy 46784419804 of e4c6e36d, Fly 01:43Z 2026-12-02)

Production evidence, not test evidence:

| Probe | Production path | Observed |
|---|---|---|
| Governing goal and version | `brain_planning_report` wst_2e937999 | `intent.governing` = INT-PLANNING-SYSTEM v2 (digest 5ee846a6…), source release-02.md; policy source INT-INSTRUCTION-FIDELITY v1 |
| Faithful claim proceeds | `brain_intent_judge_claim` (project prj_22fb…), PLANNER_READINESS on STRUCTURAL_CHECK | PASS |
| Example cannot satisfy a system claim | same, on SINGLE_GOAL_PLAN (the $10K goal's plan) | REFUSE, P13 EXAMPLE_AS_SYSTEM; evidence set aside |
| Proxies blocked | same, on DEPLOYMENT + REVIEWER_APPROVAL | REFUSE, P01 DEPLOYMENT_AS_OUTCOME; P04 sets the approval aside |
| A refusal is not ignored downstream | the report's own progress claim | PASS only after 8 exhausted research items were set aside (P03); `plannerReady` is not claimed |
| Missing or stale instructions hold the transition | `brain_planning_state` wst_2e937999 | the published NO_PLAN final is history: `staleBecause` includes "the published plan carries no governing-intent stamp" (audit finding 2, live) |
| The failure system routes enforcement | the report's `failureMemory.byCheck` | INTENT_GATE@COMPLETION/PLANNING 7 checks, 2 prevented; INTENT_GATE@ACCEPTANCE/PLANNING judged; M-INSTRUCTION-DRIFT consulted |
| Restart preserves the objective | the Fly release restarted every machine | the governing intent read after restart is the same version and digest (read from `owner_intents`) |

Not yet demonstrated on production: corrected research accepted after a refusal at acceptance. It needs an
independent verifier, which by rule cannot be this session. The synthetic version is
`tests/sessionPlanningPath.test.ts` "after an owner correction …".

## Release 04 — structural validity: checks, fresh objectives, defect injection (owner, 2026-12-02)

Owner text: `release-04.md` (verbatim). Standard: the recommendation must follow from the stated evidence and
assumptions, satisfy the objective and its constraints, and expose every material unresolved dependency. Uncertain
assumptions are acceptable. This is not a financial probability.

### How a plan is refused (implemented)

`finalizePlan` publishes nothing while any of the following holds:

- a `checkRevision` problem (server/domain/sessionPlanning.ts) that recomputes the plan's cash, chain, evidence and
  constraints from its own figures;
- a changed basis, intent drift included;
- no independent PASS, or a PASS the instruction gate refuses;
- an instruction-gate violation;
- a referee REJECTED.

A known structural defect becomes REPAIR_STRUCTURE work. A repair that leaves it in place becomes BLOCKED with its
evidence, never a stop.

### Defect injection (#1500, live in 131712c7)

Corpus: `bench/planningReliability/defectInjection.ts`, six classes injected into otherwise sound plans over materially
different objectives.

Six classes:

- unsupported inference;
- incompatible dependencies;
- objective mismatch;
- unjustified commitments;
- overlooked superior alternatives;
- mispropagated uncertainty.

Before the repair, 67 of 87 injected defects escaped the deterministic checks. After it, 11 escape. Ten mechanisms
were repaired, as new checkRevision codes:

- SCHEDULE_CONFLICT;
- CAPACITY_SHORT;
- COMMITMENT_WITHOUT_STOP;
- ESTIMATE_AS_EVIDENCE;
- EVIDENCE_NOT_YET_OBSERVED;
- plus five repaired matchers.

Every injected case is a permanent regression case: `tests/planningDefectInjection*.test.ts`.

Three judgment-only cases remain for the independent reviewer, which is instructed through `STRUCTURAL_REVIEW_CASES`:

- UI-3: one buyer read as the market;
- UI-4: a population that does not match the buyer marked as matching;
- SA-3: a dominated opening chosen.

### Fresh objectives through real production (evidence, 2026-12-02)

Three fresh objectives were created through `brain_operator_create_goal` (Cash Mode 1):

- wst_ac38f085f926438fb9f5: grant-writing starter plan, $300 before the first client pays;
- wst_b3f29a77575b4a13bcd3;
- wst_df34a1375d9a48fe9384.

Each production defect found, its repair, and its status:

| defect found on production | repair | status |
|---|---|---|
| a revenue target read as a capital ceiling | `intent.ts` BEFORE_PROOF / CAPITAL patterns (#1499) | LIVE 131712c7; regression `objectiveFreshPhrasings` |
| a goal without a target lost its stated limits | `storedTerms` reads the words (#1499) | LIVE: production context for wst_ac38… stores capitalBeforeProofCents 30000, ownerPhysicalWork FORBIDDEN; regression `researchGoalTermsGate` |
| a starter goal (no target) made the money planner return "no reading", recorded as a failure; every revision then carried BRAIN_CHECK_FAILED and could not publish without the forbidden $1 placeholder | `runBrain` records a STARTER_PLAN reading; checkRevision still judges evidence, cash, chain and limits (#1509) | LIVE 2026-12-02T10:16Z: STARTER_PLAN readings recorded on all three fresh goals; regression `starterGoalPlanner` |
| a fresh starter goal stayed ACTIVE with no action and nothing queued: the goal tick read only goals with a target, and the continuation had no "construct the first revision" action | `CONSTRUCT_PLAN` continuation action, queued as PLAN_CONTINUE for targetless goals created from the owner's words (#1518) | LIVE: production continuation on all three goals shows CONSTRUCT_PLAN IN_PROGRESS with its work item (wki_f9e8…, wki_0d7f…, wki_f2d8…); regression `starterGoalPlanner`, `planningContinuation` |
| (regression from #1518) `coordinator.test.ts` 2/24 failed: the new continuation broke the coordinator's stagnation reading | fixed by session_01QF5Tk7Dz4KxoSi5g6Hranu in #1524 (stagnation measured from the first PLANNING_CONTRACT); my overlapping #1525 closed | LIVE with #1518. Lesson: a continuation change runs `coordinator.test.ts` too |
| the contract for "…using no more than $300 before the first client pays…" could not be stated: the contract gate demanded the stored 30000 pre-proof cap, the fidelity check refused 30000 as "not stated" because `negatesNumber` read the "no" in "no more than" as a negation | a bound ("no/not more than", "not to exceed", "never spend more than") is stripped before the negation test (#1538) | merged 14446377; deploy pending; regression in `instructionFidelity.test.ts` |
| (CI headroom) `goalPlan.test.ts` "unstated capital" runs ~27 s against the 30 s default and refused Deploy 46873242676 | explicit 120 s timeout (#1527) | LIVE |

### Readiness timeline (two separate parts)

- **Known-defect estimate (about 12 h from 2026-12-02 02:50Z).** It covers only these repairs:
  - the listed check gaps;
  - mv-04;
  - sc-02;
  - hidden cases hid-03, hid-04 and hid-09.

  It establishes that the deterministic checks catch the classes listed above on the bench. It does not establish
  that unfamiliar objectives are planned soundly end to end.
- **Adversarial evaluation (separate).** Its first production pass found five defects in the objective-to-plan path
  (four in production behaviour, one a regression the repair itself introduced), all before a plan could be drafted. Remaining:
  - the fresh objectives' full cycle (contract, planner, revision, independent review, finalize);
  - a seeded UI-3 / UI-4 / SA-3 revision put to the existing reviewers;
  - whether discovery attaches openings to a goal without a target.

  Each surviving criticism becomes repair work plus a regression case. No date is claimed for this part: its duration
  is set by the defects it finds, and none has been measured yet.
