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
