# Autonomous engineering — work record

Owner's words: `release-01.md` (verbatim). Numbers: `MEASUREMENTS.md`, generated
from `evidence/` by `bench/engineering/report.ts`. Acceptance changes:
`ACCEPTANCE-CHANGES.md`. On resume, read this file, then re-collect any run
listed under "In flight" (`npx tsx bench/engineering/collect.ts <run>`) and
regenerate `MEASUREMENTS.md`.

Labels: **[FACT]** read from code, rows, the forge or a run log. **[DERIVED]**
a conclusion drawn from facts. **[ESTIMATE]** a forecast. **[UNKNOWN]** not
established.

## 1. Infrastructure inventory (2026-12-02)

| item | what exists (verified) | reusable for autonomous engineering |
|---|---|---|
| Server-side models | [FACT] Two OpenAI-compatible lanes. (1) The RunPod GPU runs `openai/gpt-oss-20b` on vLLM (64K context, tool calls), under the owner's standing §121 authorization ($0.50/h ceiling, pod at $0.22/h, spend tracked). (2) The free switchboard OmniRoute (`northline-cheap.fly.dev`), route `auto/best-coding`. That route is a combo across free providers: run 46854649520 was served by `poolside/laguna-xs-2.1`. Client: `server/services/cheap/modelBench.ts` `chatFor`. | Yes: `chatFor` is the incubation's only model client. |
| GPU / free capacity | [FACT] `brain_operator_capacity`: FREE_LANE 16/20 running with 5,347 waiting; GPU slot target 8, "Brain database saturated"; balance $162. | Shared with research; the incubation adds a few concurrent calls. |
| GitHub | [FACT] This session's token: admin on `Peyday007/V5`. From this container the proxy refuses `/actions/secrets`, `/actions/variables` and Actions permission settings; it allows run/job/log reads. Workflow secrets present (by name in workflows): `RUNPOD_*`, `OMNIROUTE_*`, `FLY_API_TOKEN`, `BRAIN_ROUTINE_TOKEN`, others. **No** `CLAUDE_CODE_OAUTH_TOKEN`. [FACT] The repository setting "Allow GitHub Actions to create and approve pull requests" is off: Factory's revert PR failed with `403 GitHub Actions is not permitted to create or approve pull requests` (imp_4f6a145d…). | Actions runners work as isolated engineering servers. PR creation from Actions is blocked by that setting. |
| Engineering execution environments | [FACT] GitHub Actions `ubuntu-latest` (Node 22). The Brain production machine on Fly has no `.git` checkout. Factory's local plane (`executors/localCli.ts`, `claude -p`) needs a machine holding a Claude login. | Actions = the incubation server (`.github/workflows/engineering-incubation.yml`). |
| Claude Code subscriptions / routines | [FACT] `dispatch/fire.ts` fires claude.ai Routines with per-routine bearer tokens and **sends no text**: a session learns its work by signing in to Brain's MCP and claiming a bin. Brain never reads a session back; results arrive through MCP calls and the forge. ROUTINES pool capacity 12. `ownerInterventions` shows 4 member surfaces (Caleb 3-A…D) with exhausted probes (NO_MCP), Factory surface 1 REAUTH_REQUIRED and Factory surface 3 AMBIGUOUS. | The hosted Factory is the existing autonomous delegation path; it is partly degraded. |
| Existing engineering agents | [FACT] Factory hosted plane (plan → implement → integrate → review → deliver bins, drained by Claude routine sessions; release gate `factory-release.yml`). The operator (Hermes app, free models, `operator/run.ts`) can commission Factory. [FACT] **No server-side model edits code anywhere in production.** | Factory and the operator commission path. |
| Factory record (last 100 PRs) | [FACT] 5 Factory PRs: #1429 merged and deployed, then Deploy failed and the revert PR was refused (403 above). #1434, #1494, #1498 and #1504 are open and stalled (one "Merging and deploying is a person's decision", one FACTORY_PLAN bin "waiting for a person"). | Shows delegation happens; completion through the gates does not. |
| Operator diagnosis record | [FACT] `brain_operator_engineering`: 10 interventions. 1 delivered (unverified after deploy failure), 2 not started, 3 blocked on a person or permission. 4 "root cause" questions about Brain's own code — the feasibility accuracy deficit three times, ROUTINES idle once — were sent to *web research* and answered with Flyvbjerg's megaproject studies and .NET ThreadPool docs, and the operator closed each one REJECTED. | [DERIVED] The current server-side manager cannot diagnose internal code: it has no tool that reads code or runs it. |
| Black-box evaluation | [FACT] `evolution/experiments.ts` + `evolution-eval.yml`: hidden cases stored in the DB and scored by a sandboxed evaluator; suites feasibility, planSpeed, mootRequests, planningReliability, researchReliability. None tests general code. | The incubation suite follows the same principle (hidden acceptance never shown). Registering it as an evolution suite is a later step. |
| Independent referee | [FACT] `intent/gate.ts`: deterministic rules plus a *recorded* semantic verdict from an independent principal. No model runs it server-side. | Reused for requirement fidelity, not for code judgment. |
| Failure memory / coordinator | [FACT] `failureMemory/guard.ts`, `coordinator/coordinator.ts` (Russell and dispatch ticks) route findings to owners and write owner notices. | The route by which the engineer's findings would reach work. |
| Detection | [FACT] `brain_operator_deficiencies` lists live discrepancies with evidence: the feasibility suite misses its target 20/20, planSpeed 15/20, mootRequests 20/20, RELEASE_QUEUE takes 48% of the engineering cycle, and goal research rounds end ABANDONED. | Problem discovery already exists. Diagnosis is the missing link. |
| Testing / deploy / production verification | [FACT] `deploy.yml` (dispatch only, canonical guard, sharded suite, healthz plus revision observation); `postgres-suite.yml` on canonical push; `production-guard.yml` hourly. | Reused unchanged; the incubation never deploys. |

## 2. What the incubation added (all in `bench/engineering/`, no production code changed)

- A blind-defect suite with three sets. 12 development cases cover the ten
  categories in §5A plus a misleading-success trap and a three-defect case;
  3 + 5 cases are held out; 1 case is an isolated copy of a live Brain defect.
  `validate.ts` proves every hidden acceptance fails on the shipped defect and
  passes on a reference, and that the shallow fix passes the visible tests but
  not the acceptance.
- `agent.ts`: a server-side engineering loop (one model, file/search/test/shell
  tools, hidden acceptance judged after it stops, outcome-level feedback on
  failure), with method A (as developed) and method B (acceptance first).
- `review.ts`: delegation judgment. 16 pieces of returned work (correct,
  misunderstood, incomplete, symptom-only, new defect, weakened test, false
  completion) are judged by a read-only server-side reviewer and scored
  against the hidden acceptance.
- `delegate.ts`: the full autonomous delegation cycle. The server writes the
  assignment; Claude Code runs headless on the subscription; the server judges
  the result and writes follow-ups. It is blocked on one secret (§4).
- `brainRepo.ts`: real Brain engineering on a production worktree, judged by
  Brain's own feasibility benchmark plus the covering test files. On success
  the harness pushes an `engineering/` branch and opens a draft PR; the
  engineer itself holds no credential.
- `collect.ts` / `report.ts`: evidence from run logs → `MEASUREMENTS.md`.

## 3. Results so far

Every number is in `MEASUREMENTS.md`, regenerated from `evidence/`. Summary
of the readings, labelled:

- [FACT] Free lane, development set (run 46852838521): 11/12 corrected, 9 on
  the first attempt, 2 recovered after outcome-level feedback; 4 false
  completion declarations; the misleading-success trap (c11) was never solved.
- [FACT] Free lane, first held-out set plus the isolated Brain defect (run
  46854649520): 2/4 under the original acceptance, 3/4 after correcting an
  over-specified hidden test (AC-1). b01, the real Brain defect, failed: the
  engineer negated prepayment correctly, but a genuine "deposit at signing,
  balance on delivery" then read ARREARS. It declared that verified twice.
- [FACT] Free lane, delegation judgment (run 46854663085): 12/16 verdicts
  right. 6/9 flawed pieces of work rejected and 6/7 correct ones accepted. One
  false accept: a symptom fix in the caller (d13). No false rejects. Three
  items got no verdict within 24 turns.
- [FACT] GPU lane: the first run never reached the model; every call returned
  HTTP 404 because the secret's pod address was stale after Brain's
  supervisor recreated the pod. The lane now finds the live pod. Re-run
  results are in flight.

## 4. Blockers

- **B1 — Claude delegation transport (MISSING_AUTHORITY).** [FACT] Run
  46855688361: `ENGINEERING-BLOCKED … no CLAUDE_CODE_OAUTH_TOKEN`. The
  supported subscription mechanism for unattended Claude Code is a token from
  `claude setup-token`, saved as the repository secret
  `CLAUDE_CODE_OAUTH_TOKEN`. Only the account holder can create it. Brain's
  existing alternative, the routine fire, deliberately carries no text and
  cannot return results.
- **B2 — Pull requests from Actions (owner setting).** [FACT] The repository
  refuses PR creation by GitHub Actions (Factory's 403). The server's own
  branches still push; draft PRs need Settings → Actions → General →
  "Allow GitHub Actions to create and approve pull requests". This session's
  proxy refuses that settings API, and the objective forbids granting the
  permission silently.

## 5. State at 2026-12-02 ~12:40 UTC

- PR #1520 (this branch → production) is open and mergeable. `npm run release-wait` is holding it while another session's Deploy of 85043d2 is in its gate. On merge: the Postgres suite runs on the canonical push; Deploy is dispatched by the release controls; then verify on production that `scripts/engineering-delegate.sh` is in the image, and that the 3-hourly `engineering-watch.yml` schedule runs from the default branch and posts to the coordinator.
- The watch has run 4 ticks from this branch:
  - tick 1 (46860009014): unfunded-03, GPU A, failed — tool-argument fault, since fixed;
  - tick 2 (46865226497): unfunded-03, free A, delivered a branch;
  - tick 3 (46873745430): re-judged that branch, rejected it (tsc, AC-3), re-engineered with GPU A, not corrected;
  - tick 4 (46875381312): the new round goes to free A.
- Real-repo r01 is fixed by both lanes (branch `engineering/incubation-r01-negated-payment-terms-46865226454`, GPU). That fix typechecks but is overfit: 6/7 on the hidden general check. Two hidden feasibility cases were added to Brain's evaluator (evh_cffaffbc39ba4b96ae1f, evh_3b6e21fa8f1640ea8f3b).
- The parallel session (session_01QF5Tk4jsothf6yMyf3C2JE) owns the Factory delegation audit and PR #1515. It was told about the watch, its commission path and the blockers, so the two do not build a second mechanism.
- Coordinator status posted: `autonomous-engineering-2026-12-02T12`. From the merge onward, every watch tick posts its own.

## 6. Next, in order

1. Merge #1520 when the gate releases, then verify on production (above).
2. Let the watch work the 7 failing feasibility cases. After two failed approaches on a case, it delegates through `commission`, and later ticks judge Factory's branch.
3. On B1 (token): run `RUN mode=delegate` for the measured Claude delegation cycle.
4. On B2 (Actions PR setting): watch deliveries become draft PRs.
5. Extend discovery to the mootRequests and planSpeed suites, and to the coordinator's open findings.

## 7. Release 02 (received 2026-12-02 ~20:15 UTC): from one problem source to every system

The owner's text is `release-02.md`, verbatim. Milestone reports are one-shot scheduled tasks:
- 21:15 (1 h), 23:15 (3 h), 02:15 (6 h) and 08:15 UTC (12 h);
- trigger ids trig_015Gq7DCe25BryDoSqD3nDT8, trig_015Tha6Cpx4wTt1kXaCTVdVx, trig_01CMQKn7CiDPLGKjmTa9jja3 and trig_01Pi6mD9RXfaWiixEG9MQ84G.

What already existed and is reused rather than rebuilt:
- the watch (benchmark discovery, engineering, rotation of approaches, re-judge, hidden check, Factory delegation);
- Factory and the director's commission;
- the evolution evaluator's hidden cases;
- the coordinator's status interface.

What release 02 adds, all on GitHub runners with no new spend:

- **The whole-system survey** (`bench/engineering/survey.ts`, `systems.ts`, `scripts/engineering-survey.ts`).
  - For each of the 11 systems the owner listed, it gathers four inputs: the governing objective (the program release files), the implementation's file list, Brain's own records (deficiencies, capacity pools, open findings, commissioned engineering; read-only, over the operator terminal), and each workflow's health on the canonical branch.
  - A server-side model then states the system's responsibilities, their status, the divergences, the mechanisms and the corrections.
  - Code, not the model, decides two things. A status counts only if its evidence is in the inputs (`grounded`). A discovery is "known" only if a Brain record already names it (`knownAs`).
- **The assignment record is the gate** (`assignment.ts`).
  - Dispatch, execution, review, completion, verification and authorization each pass `admit`, which refuses an incomplete record with the missing fields named. The watch's own engineering now goes through it too.
  - An experiment is admitted on its own smaller record, so an unknown never blocks the experiment that would resolve it.
  - Predictions are written before the work and kept beside the actual result (`settle`, `predictionError`).
- **Experiments** (`investigate.ts`). A read-only investigator resolves an UNTESTED responsibility from the repository. Code runs every test it cites and checks every citation; a claim those checks do not support is downgraded.
- **The standing director commissions idle-line ENGINEERING findings** (PR #1543, merged 49ed80a). ENG-ROLLBACK-2, ENG-NOTMET-MERGE and ENG-RELEASE-LANE had sat uncommissioned for a day while Factory stood idle. Brain's operator never acted on them, and the director only took deficiencies that block a goal.
- **The survey runs each watch tick**, concurrently with the watch (`engineering-watch.yml` job `survey`). It commissions at most 2 assignments per tick and investigates 6 experiments.

Measured so far (incubation runs 46965664335, 46966435518):
- Objective understanding: 11/11 systems understood by the free lane in 3.0–3.5 min at concurrency 4. The responsibilities track the governing documents.
- Discovery before grounding: 190 "independent discoveries", most resting on "no evidence provided" or on the objective's own words. Absence of evidence was read as a defect. This is a measured limitation of the model, and the code now refuses it.
- GPU lane: the first run never reached the model (stale pod URL, HTTP 404). The survey now finds the live pod.
- Brain's records: unreadable in both runs. Run 1 was the quoting fault. Run 2 read the records empty, cause not yet established; the survey now names any part it cannot read. Discovery is weaker without them.
- Dispatch gate: 4 Factory assignments that named no correction were refused at dispatch (run 2).

### 2026-12-03 ~01:25 UTC — first delegated correction reached production

- **What reached production:** candidate `imp_b46bf6a31c724ce49d58` went through the full delegation path with no person involved.
  - **Commissioned** by the release-02 survey: "Failure memory and correction: known failure mechanisms continue to recur without prevention".
  - **Built** by a Factory routine worker (Claude Code surface).
  - **Merged** as PR #1550 by Factory after its gate.
  - **Deployed** in Deploy 47004772287, with "Deploy to Fly" successful.
  - **Changed:** `server/services/failureMemory/guard.ts` and `server/services/improvement/loop.ts`, plus `tests/failureMemoryRecurrencePrevention.test.ts`.
- **State:** Factory reports the change LIVE and verified live. Brain's improvement loop has not yet measured the metric, so the candidate is `DELIVERED_UNMEASURED`. It is not yet a verified correction.
- **Concurrency:** 8 other engineering campaigns are in progress at the same time, 6 of them building with workers.

## 8. Release 03 (received 2026-12-03 ~00:55 UTC): permanent reliability and autonomous maintenance

The owner's text is `release-03.md`, verbatim. The incubation clock continues from release 01; nothing is restarted.

### 8.1 Initial assessment (01:25 UTC), facts from production and the code

- **Capacity (brain_operator_capacity 00:45Z):** ROUTINES 6/12 running; FREE_LANE 4 running, 5,510 waiting, held "starting up" and "database connections contended"; RESEARCH_SLOTS 64/539, reported idle beside 363 launchable ideas; FACTORY 0/2, nothing queued. The hourly ops report (01:00Z) separately counts 16 Factory units queued, the oldest 85,050 min. The two readers contradict each other.
- **Commissioned engineering:** 9 open candidates. One (#1550) is merged but unmeasured. One is BLOCKED on a Factory scope amendment. The rest are BUILDING.
- **Black-box bypass inventory:** an investigation of every lifecycle transition found 8 bypass paths. Three let an unsupported completion claim stand:
  1. A hand-merged Factory campaign was read LIVE with no referee verdict (`release/outcome.ts`).
  2. A delivery counted as a verified repair in failure memory (`failureMemory/guard.ts executionFindingState`).
  3. The coordinator wrote VERIFIED when a finding merely vanished (`coordinator.ts closeCleared`).

  The others:
  - COMPLETE was set with no referee involvement, and the coordinator accepted DONE with no verdict.
  - A stale or late REJECTED verdict was not re-read at merge.
  - `brain_operator_verify` accepted any non-empty evidence.
  - Execution repairs were verified by 6 h of silence.
  - The bench follow-up paths skipped `admit`.
- **Verification gap in the engineering system itself:** `bench/` was outside `tsconfig.json`'s include. The whole autonomous-engineering harness was never typechecked; 103 latent errors sat in `proof.ts`. Found when the dispatch gate refused a record whose wrong type typecheck should have caught.
- **Recurring starvation, root causes** (earlier "verified" repairs treated symptoms):
  - The free lane's startup hold wrote START_TARGET=2 into the saved target. With ~76 deploys a day, the lane spent its life climbing from 2.
  - A single database waiter of 0 ms counted as contention, which holds growth. Halving on saturation then made a ratchet that could only shrink.
  - Research slots read "idle" while the free lane that runs missions was backed up. This was a false positive that kept `dispatch_idle_with_executable_work` open.
  - The backlog age was read over an unclaimable orphan from 2026-08-30.

### 8.2 What release 03 adds (extending, not duplicating)

- **Safeguard ablation** (`bench/engineering/ablation.ts`, `safeguards.ts`, job `ablation` in `engineering-watch.yml`). This is §6's "disable a safeguard, the tests must fail", run every watch tick.
  - Each registered black-box guard is switched off in a throwaway git worktree.
  - The tests a developer's gate selects (those importing the file) must fail.
  - SURVIVED or UNCOVERED becomes a record-gated assignment commissioned once through the survey's memory and Factory door.
  - A registry entry whose guard text moved fails `tests/engineeringAblation.test.ts`, so the registry cannot rot silently.
  - Duplicate check: Brain's verification owner (`deliveryEvidence.ts`) verifies deliveries. Nothing tested whether the tests notice a missing safeguard, so this extends the watch rather than the delivery verifier.
- **Coverage by construction** (`reconcileMap` in `survey.ts`). The survey keeps a responsibility map on its memory branch. A material responsibility a later run omits is carried forward and becomes an experiment; it never disappears because a model left it out.
- **Survey follow-up:** verified only on Brain's own RESOLVED (kept *and* measured improved), admitted at VERIFY. A re-commission passes `admit` at DISPATCH.
- **`bench/**/*.ts` is under typecheck.**

### 8.3 Corrections (parallel, separate worktrees, each with a regression test confirmed to fail on the old code)

| correction | files | proof |
|---|---|---|
| LIVE, COMPLETE and merge gated on the referee | `release/outcome.ts`, `release/plan.ts`, `factory/loop.ts`, `factory/remoteLoop.ts`, `domain/coordinator.ts` | `tests/factoryRelease.test.ts`, `tests/factoryWiring.test.ts`, `tests/coordinator.test.ts` (+5 tests) |
| Free-lane startup hold keeps the learned target; contention needs a measured wait | `freeLane/capacity.ts` | `tests/freeLaneCapacity.test.ts` |
| Research-slot idle only with free-lane room; backlog age over claimable rows | `engineering/watchdog.ts` | `tests/brainUtilization.test.ts` |
| Verification by silence, delivery-as-verified, vanish-as-verified, weak operator verify | `failureMemory/guard.ts`, `coordinator/coordinator.ts`, `operator/decisions.ts` | `tests/failureMemory.test.ts`, `tests/coordinator.test.ts`, operator decision tests; ablation: FAILURE-REPAIR-IS-NOT-VERIFIED, COORDINATOR-VANISHED-NOT-VERIFIED, FAILURE-NO-VERIFY-BY-SILENCE, OPERATOR-VERIFY-EVIDENCE, OPERATOR-VERIFY-HORIZON KILLED; WATCHDOG-REPAIR-IS-NOT-VERIFIED SURVIVED, now an admitted assignment |
| Stale $10K plan assessment (163 h). Root cause: the hourly report read a hard-coded goal the owner paused on 11-26, while the active goal was read every few hours. No check compared a live plan's assessment time with newly validated evidence. | `operator/operationsReport.ts` (`reportGoalId`), `domain/failureMemory.ts` (`PLAN_READS_EVIDENCE`, M-PRODUCER-CONSUMER), `failureMemory/cycles.ts`, `goals/plan.ts` | `tests/operationsReport.test.ts`, `tests/failureMemory.test.ts`; safeguards REPORT-LIVE-GOAL, FAILURE-PLAN-READS-EVIDENCE |
| Factory 16 queued vs pool 0 (dead units of finished campaigns); routines idle beside work (fires in flight counted as waiting) | `operator/operationsReport.ts`, `domain/operationsReport.ts`, `engineering/watchdog.ts` | `tests/operationsReport.test.ts`, `tests/brainUtilization.test.ts` |
| Free-lane stop race: a control step in flight across a stop rebuilt the pools from the previous run | `freeLane/capacity.ts` | `tests/freeLaneCapacity.test.ts`; ablation `FREE-LANE-STOP-GENERATION` KILLED |
| `test:impacted` ignored tests that read a changed file as source text | `scripts/test-impacted.mjs` | `tests/testingWorkflow.test.ts` (behavioural, fails on the old selector) |
| Canonical red again on 7fbce5c: two free-lane tests assumed an unmeasured database pool. On Postgres the share cap (pool 2 → 3 per model) read 3, and at 3 the stop-race test could not tell the fix from the bug. Mechanism: the developer gate (`test:impacted`) runs SQLite only, so a backend-dependent expectation surfaces only after merge, twice this release. | `freeLane/capacity.ts` (`poolMax` test seam), `tests/freeLaneCapacity.test.ts` | reproduced and verified with `scripts/test-postgres.sh` (21/21; with the stop guard removed the stop-race test fails on Postgres). Remaining mechanism: open (proposal: the impacted selection also runs on Postgres for any selected test that drives the adaptive pool or `getDb`). |

### 8.4 Release events

- **#1555 merged (ecc464e).** Deploy 47017058471 was refused at its gate:
  - The SQLite shard failed on `instructionReferee` (a source-text wiring test of the moved referee call).
  - The Postgres suite failed on the same test, plus the new startup-hold test (target 3, not 8).
  - Production was untouched.
- **The development failure mechanism behind it** is exactly the owner's §1 pattern: component tests passed, then the integrated gate failed. Two causes:
  1. The impacted selection did not see tests that read files as text.
  2. A production race (stop during an in-flight control step) was visible only under Postgres timing.

  Both are fixed in #1557, with tests that fail on the old code. The second is a real product defect, not only a test fault.
- **Ablation over the whole registry (24 guards):** 23 KILLED, 1 SURVIVED (`FACTORY-REMOTE-COMPLETE-HOLD`), which became an admitted Factory assignment. A first 4-way run read 3 capacity guards BASELINE_RED under load. Re-run at 3-way they were KILLED. The harness now retries a red baseline once and names any test that flips.

### 8.5 Consolidation and surge, batch 1 (2026-12-03 04:50–05:30 UTC)

- **Deadline:** the 12-hour report (08:15Z) was registered with the independent scheduler (trig_01VeqtjiZofxmFGcNqfFcuYF, warning trig_0146MAoF2SAzDCVYbcz3Rx8F). The first session's trigger trig_01Pi6mD9RXfaWiixEG9MQ84G was disabled afterwards, not deleted. See `CONSOLIDATION.md`.
- **#1562 merged (fe20995).** It carries four fixes, each with a fail-on-old test:
  - the pre-merge Postgres gate;
  - release-on-push;
  - the watch's own clock (`next-tick`);
  - CI GPU discovery with a deadline and breaker.
- **[FACT] Proofs on the first use:**
  - the new PR check `Postgres (impacted)` ran on #1562 (run 47041490108) and `release-wait` waited for its green;
  - the merge's push dispatched Deploy 47042802741 through `release-on-push.yml`, with no session dispatching it.
- **GPU survey root cause (corrects the claim audit):**
  - The 404s came from the stale `RUNPOD_VLLM_URL` secret.
  - The 105–137 s were **not** timeouts. Each system made two attempts in a row, both HTTP 200 with no usable forced tool call; one was a 524 at the RunPod proxy's ~100 s cutoff.
  - [UNKNOWN] Whether the missing `reasoning_effort: 'low'` (which production sends) explains the empty tool calls. Each call line now records `finish_reason`, so the next GPU survey will tell.
- **Factory PR #1558** (ablation gap FACTORY-REMOTE-COMPLETE-HOLD) was verified independently. Ablated on its head, the gap reads **KILLED** (499 s). Factory had held it as "a person's decision", but it is this session's to merge.
- **Factory PR #1559 (ENG-RELEASE-LANE) is held, not merged.**
  - Its reader returns at once when `BRAIN_FORGE_TOKEN` is unset (`if (!(process.env[forge.FORGE_TOKEN_VARIABLE] ?? '').trim()) return;`).
  - Production holds no forge token (§27: Brain's forge is read-only and holds no credential).
  - Merged, it would deploy 871 lines that do nothing in production: exactly the release-03 §1 pattern of "deployed, responsibility unfulfilled".
  - The responsibility, a red canonical suite detected and routed, is met instead in CI, where a token exists. The pre-merge Postgres gate prevents the red, and the watch reads the suite on every completion.
