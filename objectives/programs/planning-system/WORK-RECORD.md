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
