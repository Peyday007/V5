# Engineering surge and infrastructure resilience: mandatory 11 PM Detroit report

- Due: 2026-12-03 04:00 UTC (11 PM America/Detroit).
- Delivered: about 04:35 UTC. **It is late**: the surge assignment reached this session at about 04:20 UTC, after the session had been interrupted.
- Sources: production readings taken through Brain's operator tools at 04:12–04:21 UTC, plus GitHub workflow runs. Everything below is labelled FACT (measured), DERIVED, ESTIMATE or UNKNOWN.

## A. Executive verdict

| question | answer | evidence |
|---|---|---|
| 1. Is the engineering surge actually operating? | **NOT DEMONSTRATED — not initiated as a surge before this report.** | The surge text arrived at ~04:20 UTC. Before that, the operation ran at its release-03 level: 5–6 repairs on parallel worktrees in this session, plus the CI watch/survey/ablation every Postgres-suite completion. No deliberate concurrency ramp of the engineering server has been run or measured. It starts now (section L). |
| 2. Is infrastructure resilience improving? | **PARTIALLY DEMONSTRATED in code, NOT DEMONSTRATED on production.** | 10 corrections are merged into `production` (#1555, #1557, #1560), each with a regression test shown to fail on the old code. 32 safeguards are registered for ablation: 30 KILLED (their tests catch their removal), 2 SURVIVED and became assignments. [FACT] None is verified on production yet: Deploy 47017058471 (ecc464e) failed, 47028731161 (7fbce5c) failed at the Postgres gate, and 47033276333 (b25de19) is in its gate now. |
| 3. Is engineering throughput increasing? | **UNKNOWN; the release stage got worse this window.** | Brain's forge reading over 72 h to 01:46Z: 150 merges, cycle median 7.3 h, and RELEASE_QUEUE holds 72% of the critical path (median 166 min). This window canonical went red twice. Each time, a test passed the pre-merge gate and failed the full suite (a source-text test, then a Postgres-only expectation). Each red cost one ~50 min Deploy cycle. |
| 4. Is the autonomous engineering server managing the operation? | **PARTIALLY DEMONSTRATED.** | Running unattended in CI: the survey (11 systems, 131 assignments on 04:03 run 47032364004), ablation (the 02:46 run found FACTORY-REMOTE-COMPLETE-HOLD and commissioned it to Factory) and the watch tick. Not demonstrated: Factory completing any delegated campaign to a verified correction (0 so far). Repairs this release were performed by session subagents, not by the server. |
| 5. Are known failure mechanisms being permanently corrected? | **PARTIALLY.** | Each correction carries a regression test and, where it is a guard, an ablation entry. The mechanism behind both canonical reds (the developer gate runs SQLite and import-graph selection only) is half fixed: source-text readers are now selected; Postgres-only expectations are still open. |
| 6. What prevents greater throughput? | **The database is saturated, the release lane is serialized and red, and Factory's plan stage is empty.** | [FACT] The free lane is held: "Brain database saturated" (gpt-oss-20b 22/11, auto 2/1); GPU slot target 16 is held by "database connections contended". The release lane: above. Factory: bin_5266b0989b5040489a03 used 12/12 attempts with "The plan has no units". The Factory pool reads 0 running, 0 queued. |
| 7. Does the owner need to do anything? | **No, for the surge itself.** Two pending items are listed in section K with evidence; neither blocks engineering. | — |

## B. Before-and-after scorecard

- Before: ~00:55 UTC, at the receipt of release 03, using readings from 00:58.
- After: 04:12–04:21 UTC.
- Unless stated, the windows are not identical; the differences are explained per line.

| measure | before | after | note |
|---|---|---|---|
| Free lane | 8/8 target, 21 accepted/h | 24 running against a capacity of 12, **5,576 waiting**, held "database saturated" | Under the hold the running count exceeds the target because slots finish their in-flight work. |
| GPU (gpt-oss-20b, RunPod 2hqaqvx1997kff) | RUNNING | RUNNING, ready, $0.22/h. 326 accepted in 24 h; 16 in the last hour; 30.6 jobs per running hour; 21.9 running hours in 24 h | FACT, from `brain_operator_capacity` gpu.work. |
| Research slots | — | 103 running of 539; 2,275 waiting; **idle flagged**: 324 launchable ideas have a free slot | The launch pass is not filling free slots. This is an open defect. |
| Routines | — | 3 running of 12; 1,271 intents blocked NO_SURFACE_SERVES_THIS_PROJECT | The blocked intents wait for an operator write. |
| Factory | "16 units waiting" (dead rows, since corrected) | 0 running, 0 queued, capacity 2 | Idle because nothing reaches it; the plan stage produces no units. |
| Queue work, 24 h | — | 805 succeeded, 112 failed; ready 5,601; queue wait median 1.9 min; execution median 2.7 min | The oldest ready item is 136,621 min old (95 days), which points to unclaimable rows. |
| Verified production corrections, this release | 0 | 0 | No release-03 fix has passed Deploy yet. |
| Merged corrections, this release | 0 | 10 | Each has a fail-on-old-code test. |
| Owner interventions | — | 0 by the owner | The session itself intervened once, after the container restart (section K). |
| Database / app-server contention | not measured at 00:58 | "saturated" (free-lane reading) and "contended" (GPU reading) | Wait times and pool depth were not captured in this report. UNKNOWN beyond the verdict strings. |

## C. Infrastructure status

| component | operational | demonstrated capacity | current load | headroom | bottleneck / recent failure | corrective work |
|---|---|---|---|---|---|---|
| GPU pod (gpt-oss-20b) | yes, RUNNING | 30.6 jobs per running hour (24 h) | 10 in flight; slot target 16 | Held by database contention, not by the GPU | DB contention hold | Section D. |
| Free route (OmniRoute `auto/best-coding`) | yes | survey: 11 systems in 6.75 min at concurrency 4 | 2/1 | — | DB saturation hold | Served model now recorded per call (`served` field: poolside/laguna-xs-2.1 or nvidia/nemotron-3-ultra). |
| Database (Postgres, production) | yes | UNKNOWN (pool depth not read for this report) | saturated / contended | none | Holds both lanes | Investigation starts now (section L). |
| Factory | yes, idle | capacity 2 | 0 | 2 slots | Plan stage produces no units (12/12 attempts) | Assignment open. |
| GitHub runners | yes | watch + survey + ablation per Postgres-suite completion | 1 watch run in progress | — | GitHub dropped 4/4 scheduled runs on 12-02 | Second clock in place: workflow_run on the Postgres suite. |
| Scheduling / dispatch | yes | dispatch alive at 04:13; Russell at 04:01; 7 planning continuations in the last hour | — | — | `dispatch_idle_with_executable_work` is open in recovery | Section K. |
| Verification (Deploy gate, Postgres suite) | yes, slow | 1 release per ~50–60 min | 1 in gate (b25de19) | serialized | 2 reds this window | Sections H and L. |
| Deployment (Fly) | yes | — | — | — | Releases blocked behind red gates | — |

## D. GPU diagnosis

- **Endpoint health:**
  - FACT: the pod reads RUNNING/ready at 04:19:20Z and is serving `gpt-oss-20b` (recipe).
  - The research lane's GPU slot accepted 326 jobs in 24 h and 16 in the last hour. **The production GPU route works.**
- **Limit:**
  - The slot target of 16 is held by "database connections contended", not by the GPU's latency guard.
  - The GPU is waiting on the database.
- **The 44 failed GPU survey calls:**
  - **UNRESOLVED — an outstanding deficiency, not verified fixed.**
  - The CI survey now runs `--lane free` only (engineering-watch.yml, survey job). The 04:03 and 02:35 surveys therefore made no GPU calls at all. They neither confirm nor refute the cause (an HTTP 404 from a stale `RUNPOD_VLLM_URL` secret, then timeouts of 105–137 s).
  - The watch tick (`--lanes gpu,free`) is running now (run 47032364004, job 144000075919). Its GPU calls are the first evidence on the CI GPU route since those failures.
  - What is known: the CI route reads a static secret URL, while production discovers the pod through the RunPod API. **DERIVED**: those are two different endpoint sources, which explains how production can succeed while CI gets 404s.
  - Correction (next): the CI harness resolves the endpoint from the pod through the RunPod API (`RUNPOD_API_KEY` is already present in the job), the same way production does. It falls back to the secret only when that is unavailable, and records the endpoint source on every call.
- **Not measured for this report:**
  - queue latency against inference latency;
  - request latency percentiles;
  - timeout rate on the production lane.

## E. Engineering surge

| | count | evidence |
|---|---|---|
| Assignments generated by the server this release | 131 (04:03 survey) + 186 (02:35) | `ENGINEERING-SURVEY-SUMMARY` lines |
| Grounded independent discoveries | 1 (04:03), 6 (02:35) | Same lines. **107 of 131 were ungrounded**: the survey model over-reports, and code grounding refuses those findings. |
| Duplicates consolidated | 17 (04:03), 10 (02:35) | "merged" |
| Commissioned to Factory | 2 per tick | Bounded by `--commission 2` |
| Repairs implemented this release | 10 merged, from 7 parallel worktrees | WORK-RECORD §8.3 |
| Verified on production | **0** | Deploys above |
| Unsuccessful attempts | 3 Deploys failed or red | ecc464e, 7d9afdd (another session), 7fbce5c |
| Automatic follow-ups | 2 ablation gaps admitted and commissioned | FACTORY-REMOTE-COMPLETE-HOLD, WATCHDOG-REPAIR-IS-NOT-VERIFIED |
| Survey memory persisted | **no** (`"remembered":false` in both runs) | A defect: each tick re-derives what it already knew. Assignment open. |

## F. Failure protection matrix (material known mechanisms)

| failure | root cause | prevention | detection | recovery | verification | status |
|---|---|---|---|---|---|---|
| Unrefereed LIVE/COMPLETE/merge | No verdict was required at those transitions | Referee gates in `release/*`, `factory/*`, coordinator | Ablation (7 guards) | Hold, then re-referee | All 7 ablations KILLED | Code verified; production pending |
| Free-lane starvation after restart | The startup hold wrote START_TARGET into the learned row | Hold caps slots, never the row | FREE-LANE-STARTUP-* ablations | — | KILLED | Code verified; production pending |
| Stop/step race rebuilt old pools | A step in flight across a stop | Generation check | Test proven on SQLite and Postgres | — | KILLED on both backends | Code verified |
| Verification by silence / vanish-as-verified | Absence of evidence was read as success | `failureMemory/guard.ts`, coordinator `closeCleared` | 4 ablations | — | KILLED | Code verified |
| Report read a paused goal (163 h "stale" plan) | Hard-coded goal id | `reportGoalId` falls back to the live goal | `PLAN_READS_EVIDENCE` check | — | Both KILLED | Code verified |
| Canonical red from tests the gate never ran | `test:impacted` is import-graph only and SQLite only | Source-text readers selected (behavioural test) | Postgres suite (post-merge) | Fix-forward PR | Selector test fails on the old selector | **Half**: the Postgres-only class is still open |
| Endpoint drift (CI GPU 404) | Static secret against a moving pod (DERIVED) | none yet | none | none | none | **Unprotected** |
| DB saturation → lanes held → 5.6k queue | UNKNOWN | Lane hold (containment only) | Lane verdict string | Halving | none | **Contained, not corrected** |
| Factory plan bins exhaust attempts | "plan has no units" ×12 | none | ENGINEERING-PARKED line | none | none | **Unprotected** |
| Factory automatic rollback 403 | Repository refuses PR creation by Actions | none | ENG-ROLLBACK-2 | none | none | **Unprotected**: owner setting B2, or a direct-push route |

**Compounding chains, assessed and not yet tested:**
- DB contention → lanes held → queue grows to 5.6k → oldest-ready age grows → watchdog findings → more assignments → more DB reads.
  - Containment exists: lane halving.
  - Breaking point: UNKNOWN.
- Release red → every merge waits → repairs pile up unreleased → larger batches → a larger blast radius per red.
  - Observed this window.
- Container restart → in-process release job lost → no merge until a person or the session restarts it.
  - Observed this window (section K).

## G. Load and scaling results

No deliberate ramp ran in this window. The only measured increase:

- **Ablation concurrency 4 → 3:**
  - at 4, three capacity tests read a red baseline (load-sensitive);
  - at 3, all were judged;
  - correction: one baseline retry, with the flaky test named.
- **Current maximum demonstrated sustainable workload:** UNKNOWN.
- **Next limiting dependency:** the database. Both lanes report holding on it.

## H. Feedback-loop performance

Steps for one correction this release, ecc464e → b25de19:

- Investigation → merged fix with test: 20–35 min (FACT, parallel worktrees).
- Merge → Deploy verdict: ~50–60 min per attempt. **Three attempts so far**:
  - two reds from gate gaps;
  - one occupied by another session's red Deploy.

The largest consumer is the release lane. This matches Brain's own 72% RELEASE_QUEUE reading.

Highest-value acceleration:
1. Close the pre-merge gate gap, so canonical stops going red.
2. Coalesce merges into the newest tip and dispatch Deploy per canonical push (Brain's estimate: ~395 min per cycle saved).

## I. Model performance

| route | requested | served (where recorded) | calls / outcome | note |
|---|---|---|---|---|
| Free, survey | `auto/best-coding` | poolside/laguna-xs-2.1 or nvidia/nemotron-3-ultra-550b (provider nvidia) | 11 systems, 10–11 understood per run; 16–128 s per call | **82% of findings were ungrounded (107/131)**. This is a model judgment limitation, which code grounding catches; no false finding reached Factory. |
| GPU, research lane | gpt-oss-20b | gpt-oss-20b (pod recipe) | 326 accepted in 24 h | Verified accuracy per call is not measured here. |
| GPU, CI watch/survey | gpt-oss-20b | — | 44/44 failed earlier (404, then timeouts) | Outstanding (section D). |

## J. Autonomous management

What the server did without the owner this window:
- 2 surveys;
- 1 ablation (23 guards; 1 gap found and commissioned);
- 2 Factory commissions per survey tick;
- duplicate consolidation.

It did **not** perform the repairs; session subagents did. It has not verified any Factory delivery. The verdict: it initiates cycles; **it does not yet close them.**

## K. What is not working

1. **No production verification of release 03.** There have been three Deploy attempts and none has released. FACT (run ids above). This is recurring.
2. **Two canonical reds**, both from gate gaps:
   - root causes established;
   - one fixed (#1557);
   - one fixed for its instance (#1560), with the class still open.
3. **Container restart, ~03:15 UTC (exit 137):**
   - The session's background job (release-wait → merge #1557 → dispatch Deploy) died with the container. The job existed only as a process in this session.
   - Recovery required the session to re-create the job. No owner action was involved; it took about 20 min of release delay.
   - Root cause of the 137: UNKNOWN. DERIVED: memory pressure from concurrent full test runs (a subagent ran a 135-file selection beside Postgres and vitest).
   - Correction: release orchestration belongs in a persistent mechanism (a workflow or Brain's dispatcher), not in a session process.
4. **The watch without production pushes: NOT DEMONSTRATED.**
   - Its clocks are the cron `23 */3`, which GitHub dropped 4/4 times on 12-02, and Postgres-suite completions on production.
   - With no production pushes, it would likely run rarely or not at all.
   - Correction: a third clock that GitHub does not drop, for example Brain's own dispatcher calling `workflow_dispatch`. This needs verification.
5. **GPU CI route** (section D). Outstanding.
6. **Research slots idle beside 324 launchable ideas.** Open, and owned by the launch pass.
7. **Survey memory not persisted** (`remembered:false`).
8. **Factory:** the plan stage is empty (12/12 attempts) and the rollback hits a 403.
9. **The abandoned-research-rounds investigation** (129 + 33 abandoned rounds in 7 days) was interrupted mid-run. It is restarted under section L.
10. **Owner-related items, neither blocking engineering:**
    - Factory surface 1 REAUTH_REQUIRED: 40 failed probes; reconnect `cnr_f9d65eaa095340079a1c`.
    - 5 research packets awaiting plan approval: orc_897e…, orc_73aa…, orc_6532…, orc_cf3a…, orc_a980….

## L. Next decisions (smallest set, highest effect, starting now)

1. **Database saturation root cause.** Measure pool waits, find the heaviest readers, and remove redundant reads. Effect: it unblocks both lanes, which is the largest throughput lever.
2. **Pre-merge Postgres selection.** `test:impacted` also runs its selection on Postgres when a selected test drives `getDb` or the adaptive pool. Effect: no more post-merge reds, fewer release cycles.
3. **CI GPU endpoint discovery** through the RunPod API, with the endpoint source recorded. Re-run the 44-call experiment. Effect: the GPU route is restored for engineering.
4. **Persistent release orchestration and a third watch clock.** Effect: continuation survives container restarts and quiet periods.
5. **Abandoned research rounds and idle research slots**, restarted. Effect: research reaches the plans.
6. **Survey memory persistence.** Effect: no re-derivation each tick.

Continue unchanged: the ablation registry and its CI job; release batching into one PR.

Stop: running full suites inside the session container. They are the probable cause of the container restart.

## M. Forecast

| item | estimate | basis |
|---|---|---|
| First production-verified release-03 corrections | ~05:10 UTC, if Deploy 47033276333 passes | ESTIMATE: gate durations of ~50 min |
| Items 2–4 of L merged | 1–3 h | ESTIMATE: 20–35 min per correction plus one release cycle |
| Database root cause | UNKNOWN until measured | — |
| Time to maximum sustainable capacity | UNKNOWN | The limiting dependency has not been characterised. |

## N. Evidence index

- **Deploys:**
  - 47017058471 (ecc464e, failed);
  - 47021003863 (7d9afdd, another session, failed);
  - 47028731161 (7fbce5c, failed at the Postgres gate);
  - 47033276333 (b25de19, in gate).
- **Postgres suite:**
  - 47028727206 (7fbce5c, shard 8: freeLaneCapacity 3 vs 8);
  - 47033268022 (b25de19).
- **PRs:** #1555, #1557, #1560.
- **Engineering watch runs:**
  - 47020889754 (survey, plus ablation 23/22/1);
  - 47032364004 (survey 131 assignments; tick and ablation in progress).
- **Production readings:**
  - `brain_operator_capacity` at 04:12:08Z (cached) and gpu at 04:21:37Z;
  - `brain_operator_deficiencies` at ~03:50Z.
- **Records:**
  - `objectives/programs/autonomous-engineering/WORK-RECORD.md` §8;
  - `REPORTS-release-03.md`;
  - `bench/engineering/safeguards.ts` (32 entries).
