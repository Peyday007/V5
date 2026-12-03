# Planning execution chain: objective receipt → verified, usable plan

Code read at HEAD **`b2cec43df7c39ce05400c7c7de411bce03263a6a`** (2026-12-03 02:02 -0500, merge of PR #1566).
The later `de59caf78` adds only files under `objectives/programs/brain-final-investigation/`, so the code is identical (F, `git diff --name-only`).
Labels follow `../CONVENTIONS.md`: **F** = verified by reading code/git at that SHA, **R** = reported in a
record (production readings are all R; production was not queried), **I** = inference (basis stated),
**U** = unknown. History and dates: `../01-history/planning-glass-ball.md`.

## 0. There are two planning chains, and they meet only at one point

| Chain | What produces the plan | Entered when | Measured on fresh objectives | Label |
|---|---|---|---|---|
| **A. Session path** (governing since 11-26; the only path that publishes a "plan") | A Claude session (Opus, via subscription: the owner's app or a fleet Claude routine holding a PLAN_CONTINUE lease) writes revisions. Brain checks, forecasts, queues review, publishes | A goal has a `PLANNING_CONTRACT` event, **or** a goal has no numerical target and was created from words (`goals/plan.ts:6966-6971`, `7051-7063`) | No fresh objective completed the cycle as of the last record (12-02/12-03) | F (code), R (result) |
| **B. Brain's autonomous goal planner** | `readGoalPlan` (`goals/plan.ts:2546`): route proposal on gpt-oss/free models, constructed arrangements, quant engine, reconstruction, committee rule roles, `judgeAcceptance` (`plan.ts:1713`) | Every goal with `target_metric` on the goal pass (`plan.ts:7038-7044`) | 0/46 (11-24), 0/12, 0/30 (11-26) usable | F (code), R (result) |

They meet at **A-S3**: the session calls `runBrain`, which calls `readGoalPlan` and records its reading as evidence
for the author (`sessionPlanning.ts:864-940`, F).

**I-0.1** For a goal that has a target, chain A starts only after a session writes a contract
(`continueSessionPlanning` returns `NOT_PLANNED` otherwise, `plan.ts:6971`). Nothing in the tick creates that
contract for a targeted goal. So an owner's targeted goal is planned only by chain B unless a session is opened
or dispatched by some other route. Rests on `plan.ts:6963-6971` and the CONSTRUCT_PLAN path existing only for
`!f.revisionId` goals that reach `continuePlanning` (`domain/sessionPlanning.ts:1896-1906`).

---

## 1. Chain A, stage by stage (as implemented at HEAD)

Common facts (F):
- **Persistence.** Planning state is **append-only `workstream_events`** on the goal, of kinds `PLANNING_CONTRACT`,
  `_BRAIN_RUN`, `_REVISION`, `_CHECK`, `_REVIEW`, `_FINAL`, `_RESEARCH`, `_CONTINUATION`, `_HANDOFF_DECISION`, held,
  invalidated, contribution (`sessionPlanning.ts:76-92`). Work is `work_items` (types `PLAN_CONTINUE`, `PLAN_REVIEW`,
  `PLAN_VERIFY`) inside `bins` of kind `PLAN_REVIEW`, contract `PLAN_REVIEW_V1`, priority 9, maxAttempts 6
  (`sessionPlanning.ts:1706-1742`). There is no planning status table. State is derived on every read by
  `planningState` (`:1987`) and `planningContinuation` (`:2534`).
- **Scheduler.** Russell loop `setInterval` every 30 s in the server process (`russell/loop.ts:184,4229-4253`) →
  pass `goals` → `advanceGoals` (`loop.ts:1656`) → `advanceGoalPlans` (`plan.ts:7016`) →
  `continueSessionPlanning` per goal, at most every 5 min (`PLANNING_CONTINUATION_MS`, `plan.ts:6953`). The
  throttle map is **in-process memory** (`lastContinuation`, `plan.ts:6954`). Under DB pressure (`maxReads` set)
  only **3** continuations run per pass (`THROTTLED_CONTINUATIONS`, `plan.ts:7003,7085-7099`).
- **Governance.** Every dispatch/accept/complete transition calls `refereeHold` (`sessionPlanning.ts:106`) or
  `intentGate`/`referee`, against INT-PLANNING-SYSTEM.

| Stage | A-S0 Objective receipt |
|---|---|
| Responsible | Goals service |
| Implementation | MCP `brain_operator_create_goal` (`mcp/operatorTools.ts:1058-1084`) → `createGoal` (`goals/decide.ts:93`) → `readObjective` (`industry/construction/intent.ts:1026`); event `WORKSTREAM_OPENED` "Created from the objective in words…" (`decide.ts:166`) |
| Inputs → outputs | Owner's verbatim text → `workstreams` row (target, due, limits) + `unread[]` |
| State | `workstreams.target_metric` NULL (starter) or set; `owner_user_id` **NULL when created by this tool** (`userId: null`, `operatorTools.ts:1082`) |
| Resources | CPU regex reader; `objectiveAssist` model for gaps (`decide.ts:105`) |
| Trigger of next stage | Starter goal: the next goal pass queues CONSTRUCT_PLAN (S9). Targeted goal: no session stage is triggered (I-0.1) |
| Verification | Owner-intent contract check happens later, at S1 |
| Failure / recovery | Misread phrasing → wrong limits carried forward (M2 in history). Unread fields refuse creation (R, failure map C01-F) |
| Consumer | S1 contract; chain B goal pass |

| Stage | A-S1 Goal contract |
|---|---|
| Implementation | `brain_planning_contract` (`mcp/planningTools.ts:64`) → `establishContract` (`sessionPlanning.ts:331`). Terms must match the stored goal and `readContractTerms(words)`, else `PlanningRefusal`. `correctContractDrift` (`:181`) re-runs on every continuation. Referee `establish_contract` |
| Inputs → outputs | Owner words, terms → `PLANNING_CONTRACT` event (digest); earlier work invalidated (`PLANNING_INVALIDATED`) |
| Resources | The session (Claude) supplies the terms. Checks are CPU |
| Failure | Mismatch → refusal (nothing written). 12-02: "no more than" read as a negation blocked the contract for a $300 cap (#1538) (R) |
| Consumer | S2–S8; `finalizePlan` blocks if the revision was built on a superseded contract (`:2138`) |

| Stage | A-S2 Context and route admission |
|---|---|
| Implementation | `brain_planning_context` → `planningContext` (`:485`, size-bounded by `fitContext` `:410`); `brain_planning_admit_routes` → `admitRoutes` (`:555`), which uses `routeProposal.ts` route checks |
| Outputs | Admitted openings linked to the goal |
| Failure | Starter goal refused "the goal has no target to plan against" on production 12-03, so every revision failed "names no strategy or no admitted opening". Fixed in `029a519` (in #1566); production effect not recorded (R/F) |
| Governance gap | `admitRoutes` is **not** referee-held (stated, WORK-RECORD release-03 "still stated") (R) |

| Stage | A-S3 Brain's planner reading |
|---|---|
| Implementation | `brain_planning_run_brain` → `runBrain` (`:864`) → `readGoalPlan({persist:true, evaluations:400})`; a starter goal gets `starterReading` (`:849`). Timeout `BRAIN_RUN_TIMEOUT_MS` 300 s (`:149`); the call waits `BRAIN_CALL_BUDGET_MS` 45 s (`:781`) then returns `running:true`. In-flight reads are kept in the process map `runningReads` |
| Outputs | `PLANNING_BRAIN_RUN` event: verdict, openings, missing links, financial reading, committee |
| Resources | Server CPU (quant engine, evaluator pool); gpt-oss/free models inside route proposal |
| Failure | Read > 45 s → author must call again. Process restart drops the in-flight read (I: `runningReads` is a module `Map`). DB saturation stretches the read (R: 26 min on 11-14; 71 s after Deploy 1075) |
| Consumer | Author session; `submitRevision` re-runs it when stale (`:1561`) |

| Stage | A-S4 Research for planning gaps |
|---|---|
| Implementation | (a) The session records research: `brain_planning_research` → `answerResearch` (`:1088`) → queues `PLAN_VERIFY` (`PLAN_VERIFY_WORK`, `:1165`). (b) The continuation sends `RESEARCH_QUESTION` actions → referee `dispatch_research` → `startNeedWork` (`cash/operate.ts:1522`) → mission/fragment on the research queue → free-lane or routine research worker → `brain_submit_claims` → evidence gate → `applyResearchAnswers` (`cash/answers.ts:349`) → card facts. Path questions come from `researchGoalPaths` (`goals/pathResearch.ts:288`), up to `MAX_ASKINGS` re-asks |
| State | `cash_needs` (OPEN/RESOLVED/WITHDRAWN), research missions, `work_items` |
| Resources | FREE_LANE (free models + GPU slot) per `ACTION_WORK` (`domain/planningCycle.ts:284-287`); the research glass ball's queue |
| Scheduling | Research's own launch window and allocation. Planning only enqueues |
| Failure | Starvation: asked 79 vs answered 21 per 24 h (12-01); p90 open→resolved 816 min (R). 3 askings exhausted → EXHAUSTED action (`domain/sessionPlanning.ts:1869`) |
| Governance gap | `pathResearch → startNeedWork` tick path is held only by the research intent (R, release-03 "still stated") |
| Consumer | Card facts → next `runBrain` → next revision (demonstrated live only up to "research submitted, awaiting gate", 11-30; R) |

| Stage | A-S5 Independent verification of session research |
|---|---|
| Implementation | `PLAN_VERIFY` item → a fleet worker other than the researcher (`leasedVerificationFor` `:1220`) → `brain_planning_verify_research` → `verifyResearch` (`:1314`). Referee `accept_research`. `closeJudgedVerifications` (`:1258`), `retireUnboundVerifications` (`:2506`), `reissueStrandedJudges` (`:2386`) |
| Resources | Pool **FREE_LANE per `ACTION_WORK`** (`planningCycle.ts:286`). Admission under brain-only mode goes through `workItemPurposeAdmits` (`bins/brainOnly.ts:80-101`) |
| Failure | 11-30: PLAN_VERIFY sat QUEUED a day because the dispatcher fired Routines owned by the researcher's worker (`dispatch/router.ts:705-712`, fixed) (F comment / R incident). 12-01: queued 354 min behind 106 research items (R) |

| Stage | A-S6 Revision submission, check and forecast |
|---|---|
| Implementation | `brain_planning_submit_revision` → `submitRevision` (`:1521`): `shapeProblems`/`incompleteSections`; re-runs `runBrain` if stale; `checkRevision` (`domain/sessionPlanning.ts:950`, deterministic: cash, chain, evidence, constraints, plus the 12-02 codes SCHEDULE_CONFLICT, CAPACITY_SHORT, COMMITMENT_WITHOUT_STOP, ESTIMATE_AS_EVIDENCE, EVIDENCE_NOT_YET_OBSERVED); events `PLANNING_REVISION` and `PLANNING_CHECK` ("forecast pending"); then `forecastRevision` (`goals/plan.ts:3616`) within the remaining budget; `intentGate` ASSIGNMENT; then the final `PLANNING_CHECK` |
| Outputs | Immutable revision + check with `problems[]`, `basis` (evidence snapshot), financial reading |
| Trigger | 0 problems and still current → `requestReview` (`:1683` → `:1815`) |
| Failure | Forecast beyond budget → check stays pending, resumed by a later `planningState` read (R: `docs/planning-exact-forecast.md`). Check problems → continuation REPAIR/REVISE actions |
| Governance gap | Recording of `submitRevision` is not referee-held; enforcement is at review dispatch (R) |
| Verification strength | 11/87 injected defects still pass these checks (bench, 12-02); UI-3/UI-4/SA-3 are judgment-only (R) |

| Stage | A-S7 Independent review |
|---|---|
| Implementation | `requestReview` (`:1815`): one `PLAN_REVIEW` item per revision (correlation), referee `dispatch_review`, owner intent verbatim in payload; stale-intent items cancelled. Reviewer (not the author principal) claims via `brain_bin_next_item`, reads under the blind window (`blindReviewOf` `:1882`), records `brain_planning_review` → `recordReview` (`:1911`), gated (`refusedPasses` `:2255`) |
| Resources | Pool **ROUTINES** (subscription Claude sessions) per `ACTION_WORK` (`planningCycle.ts:287`); dispatcher skips Routines bound to the author (`router.ts:711`) |
| Admission | Under brain-only mode a PLAN_REVIEW bin is `PLAY_RESEARCH` unless it is linked to an owner-directed goal, i.e. `owner_user_id` and `target_metric` set, or listed in the hard-coded `OWNER_DIRECTED_GOAL_IDS` (`domain/binPurpose.ts:34-71`, `binLane` `:188-194`, `repos/bins.ts:1633`) |
| Failure | Unclaimed review → revision waits indefinitely. 11-30: 0/12 routines and the starter goal's review unclaimed. 7/26 PLAN_REVIEW bins in 7 days ended NEEDS_HUMAN after exhausting attempts (#1414). 12-02 ~03:44Z: 2 PLAN_REVIEW items 632 min old with no executor (R) |
| Recovery | `sweepPlanningJudges` (`:2351`) on every goal pass cancels moot items and moves stranded ones; `reissueStrandedJudges`; `retryHeldReview` on an outage hold |

| Stage | A-S8 Finalization and publication |
|---|---|
| Implementation | `brain_planning_finalize` → `finalizePlan` (`:2132-2225`). Blockers: no contract; not the current revision; superseded contract; check problems or a check not bound to this digest; basis changed (`basisChanges`); execution capability changed; unresolved independent REVISE; no non-refused independent PASS; `reviewProblem`; `intentGate` COMPLETION violations; contract bound to a stale intent; `referee` REJECTED or no verdict; planning evaluator REJECTED or unjudged |
| Outputs | `PLANNING_FINAL` event with `qualification` (`financialQualification`, `domain/sessionPlanning.ts:1635`; `requiredProbabilityFor` `plan.ts:3645`) and `producer` — "constructed by an assistant session and checked by Brain" unless the author is OPERATOR (`:2215-2216`; `intent/planning.ts:24-28`) |
| State labels | Published qualifying plan / published starter plan / published `<stance>` "as an experiment, NOT a plan that meets the goal" (`:2208-2214`) |
| Trigger | Calls `continuePlanning` immediately (`:2222`): publication is not the end |
| Failure | Any blocker → `published:false` with reasons (nothing written). A referee or gate outage blocks finalization (fail-closed) |
| Observed | 11-30: the same CONDITIONAL revision re-published as PLANNING_FINAL 8× in 2.5 h ("repeated events, no state change") (R) |

| Stage | A-S9 Continuation (the planning workflow's own scheduler) |
|---|---|
| Implementation | `continueSessionPlanning` (`plan.ts:6963`) → `continuePlanning` (`sessionPlanning.ts:2648`) → `planningContinuation` (`:2534`) → pure `planningContinuationOf` (`domain/sessionPlanning.ts:1825`). Also called by `recordStopReview`, `finalizePlan`, the coordinator (`coordinator/coordinator.ts:444`), the failure-memory guard (`failureMemory/guard.ts:276`) and the intent gate on correction (`intent/gate.ts:178,418`) |
| Action kinds | EVALUATE_OPENING, EVALUATE_ALTERNATIVE, COMPARE_ARRANGEMENT, RESEARCH_QUESTION, VERIFY_RESEARCH, REVIEW_REVISION, REVISE_ON_AUTHORITY, OWNER_AUTHORIZATION, REPAIR_STRUCTURE, REPLAN_STALE, CONSTRUCT_PLAN, ANSWER_STOP_OBJECTION, CHALLENGE_STOP |
| State enum | Continuation `ACTIVE / WAITING / BLOCKED / STOP_PROPOSED / STOPPED`; action `READY / IN_PROGRESS / WAITING / BLOCKED / EXHAUSTED` |
| Output | One `PLAN_CONTINUE` item per distinct set of READY session actions, keyed by action keys + intent digest (`:2703`), carrying the owner intent verbatim; `PLANNING_CONTINUATION` events (QUEUED, STATE) |
| Loop prevention | An action key that ran to a terminal item and is still needed → `EXHAUSTED` ("repeating it is not progress") (`domain/sessionPlanning.ts:1832-1838`) |
| Resources | ROUTINES for all PLAN_CONTINUE (`planningCycle.ts:289-293`). **CONSTRUCT_PLAN, COMPARE_ARRANGEMENT and REPAIR_STRUCTURE are not in `ACTION_WORK`** (`planningCycle.ts:284-294`, F), so the forecast does not schedule them on a pool (I: `schedulableOpen` filters on `ACTION_WORK[a.kind]`, `:417`) |
| Failure handling | An exception in `continuePlanning` → `reportFailure` RECOVERY, retried next pass (`plan.ts:6975-6981`). Watchdog: no `continue_planning` for 45 min on a contracted goal → `supervision.stale` (`engineering/watchdog.ts:605,843`) |
| Completion gate for PLAN_CONTINUE | The item completes only if the leaseholder recorded a revision or research since lease (`continuationRecordedBy` `:2830`) |

| Stage | A-S10 Stop challenge |
|---|---|
| Implementation | When no action is live: `STOP_PROPOSED` with `stopKey` = digest(revision, exhausted keys); referee `dispatch_stop_review`; a `PLAN_REVIEW` item with `stop:true` (`:2740-2755`); `recordStopReview` (`:2780`) PASS → `STOPPED`, REVISE → `ANSWER_STOP_OBJECTION` |
| Consumer | Ends planning on that revision until new evidence, opening, term or authority (`domain/sessionPlanning.ts:1922`) |

| Stage | A-S11 Readiness, meters and report |
|---|---|
| Implementation | `brain_planning_report` (`planningTools.ts:455`) → `planningMeter.ts` (`structuralReadinessNow`, `:308-355`); the planner-ready claim is gated by `intentGate` PLANNER_READINESS (`:337`), and needs ≥ 2 sound unfamiliar cases (R); `readiness.governs:false` (`:355`). Forecast recorded hourly (`PLANNING_FORECAST_MS`, `plan.ts:7013`) |
| Readiness basis | Bench `planningReliability` rows (`evolution_results`) + failure-memory mechanisms (`planningCycle.ts:851-874`). The bench is a synthetic suite with supplied worlds (`bench/planningReliability/*`) |
| Failure | MCP call limit 60 s vs 261.6 s measured report on production (11-30) → the interactive tool times out; working route is `goals.yml command=report` (R) |

| Stage | A-S12 Delivery to the owner |
|---|---|
| Implementation | No push of a plan. The owner reads `brain_planning_state` / report, or coordinator/owner notices (`brain_owner_notices`) |
| Verification of "usable" | **None in the chain.** Usability was graded only by external graders in evaluation runs (runs 6–16; 30Q). No production stage grades a published plan's usability (I: no grader is called in `finalizePlan` or the continuation; rests on `:2132-2225`, `:2648-2774`) |

---

## 2. Chain B in brief (Brain's own planner on the goal pass)

| Stage | Implementation (F) | Resource | Observed (R) |
|---|---|---|---|
| Goal pass ordering | `advanceGoalPlans` least-recently-read first (`plan.ts:7038-7044`) | Server CPU / DB | 11-25: ~40 of 60 goals read per 30-min pass |
| Route proposal | `proposeGoalRoutes` (`goals/routeProposal.ts:2071`); `askModel` re-asks an empty reply (`:1536`); strong model only with a paid key (`:1521`) | gpt-oss-120b (RunPod) → free fallback | RC1/RC16/RC17; 0/46 usable |
| Arrangements | `goalArrangements` (`plan.ts:6626`) → `cash/construct.ts` | CPU | RC13: generic designs for every goal |
| Plan read | `readGoalPlan` (`plan.ts:2546`) → quant portfolio, `reconstructPlan` (`reconstruction.ts:339`), §101/§102 search | CPU + evaluator pool | 26 min → 71 s (11-14 → 11-17) |
| Acceptance | `judgeAcceptance` (`plan.ts:1713`), committee rule roles (`goals/committee.ts`) | CPU | Never ACCEPTED on an owner goal |
| Research asks | `researchGoalPaths` → needs → research queue | FREE_LANE | RC19/RC20 |

---

## 3. Handoff table: where work is lost, stranded, duplicated, mis-completed or detached

Failure classes: **LOST**, **STRANDED** (waits with no executor), **DUP** (duplicated), **FALSE-DONE** (completed
incorrectly), **FALSE-REJECT** (rejected incorrectly), **DELAY** (delayed indefinitely), **DETACHED** (detached
from its objective), **MANUAL** (needs a person).

| # | Handoff | Risk | Mechanism / evidence | Label |
|---|---|---|---|---|
| H1 | Owner objective → goal row | FALSE-REJECT, DETACHED | Regex reader misses phrasings; wrong limits flow everywhere (RC15; ay-04 11-28; #1499/#1538 12-02) | R |
| H2 | Targeted goal → session path | STRANDED / MANUAL | No contract is written by the tick for a targeted goal, so chain A starts only when a session is opened (`plan.ts:6971`) | F / I |
| H3 | Tool-created goal → Claude routines | STRANDED | `createGoal(userId:null)` (`operatorTools.ts:1082`) gives no `owner_user_id`, so the goal is not owner-directed (`binPurpose.ts:62-71`). Under brain-only mode its PLAN_* bins are PLAY_RESEARCH, routed to the FREE_LANE / WAITING lane (`binLane`, `binPurpose.ts:188-194`). The 11-30 starter goal was rescued by **hard-coding its id** (`binPurpose.ts:34-42`). The 12-02 fresh goals `wst_ac38…`, `wst_b3f2…`, `wst_df34…` are not in that list | F (code), R (11-30 incident), U (whether the 12-02 goals' items were claimed; the record says CONSTRUCT_PLAN IN_PROGRESS with item ids) |
| H4 | PLAN_CONTINUE / PLAN_REVIEW → a Claude session | STRANDED, DELAY | Depends on Routines being fired and running. "Routines 0/12" (11-23, 11-30); 7/26 PLAN_REVIEW bins → NEEDS_HUMAN (#1414); 2 items 632 min with no executor (12-02); 1,112 routine intents BLOCKED on NO_SURFACE_SERVES_THIS_PROJECT (12-02) | R |
| H5 | Review exhausted attempts → NEEDS_HUMAN | MANUAL | Bin `maxAttempts 6` (`sessionPlanning.ts:1728-1733`); bins park NEEDS_HUMAN (#1414) | F / R |
| H6 | Author ↔ reviewer independence at dispatch | STRANDED | The dispatcher once fired only author-owned Routines, so PLAN_VERIFY waited a day (fixed, `router.ts:705-712`) | F / R |
| H7 | Continuation tick under DB pressure | DELAY | Throttled pass ran no continuation all day (12-01); now 3 per pass (`plan.ts:6993-7003`). Least-recently-continued order uses an in-memory map | F / R |
| H8 | Continuation after a deploy restart | DELAY | An hour with no `continue_planning` (12-02), fixed by running continuations before reads (`plan.ts:7064-7068`); watchdog alarms at 45 min (`watchdog.ts:605`) | F / R |
| H9 | `runBrain` in flight → process restart | LOST | Read held in the process `Map` `runningReads`; the author must re-call (`sessionPlanning.ts:864-930`) | I |
| H10 | CONSTRUCT_PLAN attempted once with no revision | STRANDED (BLOCKED) | Key is the constant `construct:first-revision`. After one terminal attempt it is BLOCKED until "a session submits a revision … or the goal changes" (`domain/sessionPlanning.ts:1897-1905`). A code fix (e.g. `029a519`) changes no input, so it does not re-open it | F / I |
| H11 | Same action key after a code repair | FALSE-REJECT of retry | EXHAUSTED is keyed on inputs, not on the code revision. A repair of Brain's own defect does not make a spent action READY again (`:1832-1838`) | I |
| H12 | Planning → research (questions) | DELAY, DETACHED | Asked ~4× faster than answered (12-01). 28.5 h median research wait (12-02). Questions raised by `pathResearch` carry no planning intent (R, release-03 "still stated") | R |
| H13 | Research → card facts → planner | LOST | Historic: verified findings capped at 40 / 160-char dedup (RC4); harvest kept only the signal claim (route generation §1). The 11-30 live loop showed research submitted, then "a revision built on that research result has not yet happened" | R |
| H14 | Research → PLAN_VERIFY verifier | STRANDED | FREE_LANE pool per `ACTION_WORK`, but verification needs an independent fleet worker. Queued 354 min behind research (12-01) | F / R |
| H15 | Revision check → review | FALSE-DONE | Deterministic checks miss 11/87 injected defects; the reviewer must catch UI-3/UI-4/SA-3. Run 7 reviewer passed a plan on gate-rejected evidence (11-27) | R |
| H16 | Reviewer PASS → finalize | FALSE-DONE (repaired) | A gate-refused PASS used to count as a completed review and let planning stop (audit 3, 12-02). Now `refusedPasses` blocks it (`:2153-2155`). `readinessOf` reads only the latest review (R) | F / R |
| H17 | Finalize → "plan meets goal" | FALSE-DONE guarded | Non-qualifying revisions are labelled experiments (`:2208-2214`). Still, 11-27 → 11-30 progress reports counted published experiments until #1417 | F / R |
| H18 | Publication → continuation | DUP | The same CONDITIONAL revision re-published 8× in 2.5 h (11-30). Duplicate PLANNING_FINAL events | R |
| H19 | Owner correction → in-flight work | DETACHED (guarded) | Items are keyed by intent digest; superseded items are cancelled and re-dispatched (`:2724-2728`, `requestReview :1826-1830`). The intent cache is per process for 30 s (R) | F / R |
| H20 | Referee / gate outage | DELAY (fail-closed) | Dispatch held with a reason; finalization blocked when no verdict (`:2173,2184,2189`). Correct by design. Availability of the referee then gates all planning | F |
| H21 | Authority request (Stripe, contact) | MANUAL | `OWNER_AUTHORIZATION` BLOCKED until a row grants it (`domain/sessionPlanning.ts:1879`). Release 02 says it must not block structural planning. The continuation still records it as a BLOCKED action beside other work | F |
| H22 | Report → owner | DELAY | Interactive `brain_planning_report` (60 s) vs 261.6 s measured (11-30). The CLI route works | R |
| H23 | Published plan → owner "usable" | FALSE-DONE (undetected) | No production stage grades usability (A-S12) | I |
| H24 | Session-authored plan → "Brain produced it" | DETACHED from objective's spirit | `producer` = ASSISTANT for session authors (`intent/planning.ts:24-28`). P09 refuses only an explicit Brain-produced claim (`domain/instructionFidelity.ts:457-459`). The plan text is written by Opus | F |

---

## 4. Documented intent vs observed behaviour

| Behaviour | Documented / intended | Observed in production (date, record) | Label |
|---|---|---|---|
| Continuation every 5 min for every contracted goal | `plan.ts:6953`, ledger PS-OUT-02 SUFFICIENT | Skipped all day under SHEDDING (12-01); 1 h lapse after restart (12-02) | F / R |
| Independent review by any non-author fleet worker | `app-readiness.md` (11-27) "no longer needs the owner" | Unclaimed reviews 11-30 and 12-02; NEEDS_HUMAN 7/26 | R |
| Finding → research → revision → recheck loop | `WORK-RECORD.md` 11-30 | finding → revision → recheck shown live. Research result → new revision **not yet** shown (11-30 20:55Z) | R |
| Starter goal planned directly | release-01 constraint; #1509, #1518 | 12-02: CONSTRUCT_PLAN IN_PROGRESS on 3 goals. 12-03: admit_routes refused the starter goal (fix `029a519`) | R / F |
| Planner-ready claim only on unfamiliar structural evidence | `planningMeter.ts:325-341` | 12-02 probe: P13 refused a single-goal plan; `plannerReady` not claimed | R |
| Readiness forecast | release-02 timeline | Known-work forecast UNKNOWN (11-30, pools unread) → a date (12-01 01:07Z: 2026-12-02 12:06 Detroit, known work only). Outcome forecast UNKNOWN. Structural: 12 h for known defects (12-02 02:50Z), no date for the adversarial part | R |
| Throughput of planning work | — | 24 h to ~12-02 01:5xZ: PLAN_VERIFY 3, PLAN_CONTINUE 3, PLAN_REVIEW 1 accepted (`execution-reliability/WORK-RECORD.md:114`) | R |

---

## 5. Inferences for the investigation

| # | Inference | Rests on |
|---|---|---|
| I-5.1 | The only chain that has produced published plans depends on subscription Claude sessions both to **author** (PLAN_CONTINUE) and to **review** (PLAN_REVIEW). The Brain-native components check, route and record. If the Routines pool is unavailable, chain A produces nothing; chain B has never produced a usable fresh plan | §0, A-S7, A-S9, H4; history §3 |
| I-5.2 | The weakest links are admission and dispatch of PLAN_* work to an executor (H3–H6, H14), not the deterministic checks. Every recorded stall of the planning loop from 11-27 to 12-02 is a handoff to a worker that did not arrive | H3–H8 evidence rows |
| I-5.3 | Brain-only admission depends on "owner-directed" goals, so goals created through the tool path the investigation would use for fresh objectives (`userId:null`) are structurally exposed to H3 unless brain-only mode is off | `operatorTools.ts:1082`, `binPurpose.ts:62-71`, `brainOnly.ts:91-100` |
| I-5.4 | EXHAUSTED keys that ignore code changes (H10, H11) make a planning goal that hit a Brain defect stay BLOCKED after the defect is repaired. The 12-02 fresh goals are candidates for this | `domain/sessionPlanning.ts:1832-1838,1897-1905`; `029a519` |
| I-5.5 | No stage in either chain verifies usability. "Verified, usable plan" is established only by out-of-band evaluation runs | A-S12, H23 |

## 6. UNKNOWNs specific to the chain

| # | Unknown | How to establish (read-only) |
|---|---|---|
| CU1 | Whether `brain_only_mode` is on in production now, which decides H3 | `brain_switches` row / `brain_operator_capacity` |
| CU2 | Whether the 12-02 fresh goals' CONSTRUCT_PLAN items are LEASED, terminal or BLOCKED after `029a519` | `brain_planning_state` per goal; `work_items` by correlation `plan-continue:<goal>:%` |
| CU3 | Current Routines availability for PLAN_* bins (fires, arrivals, refusals) | dispatch diagnose `idle-why` |
| CU4 | Whether chain B still runs for targeted goals in parallel with chain A, and which one the owner reads | goal events `GOAL_PLAN_READING` vs `PLANNING_FINAL` |
| CU5 | Real lease/heartbeat behaviour for PLAN_REVIEW_V1 (default lease; `CONTRACT_MIN_LEASE_MS` null, `domain/binLease.ts:81`) under long Opus reviews | `bin_events` lease history |
