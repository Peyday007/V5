# Execution reliability — work record (release 01)

Owner text: `release-01.md` (verbatim). Architecture decision and repairs: `docs/ARCHITECTURE-RECORD.md` §129.
Every figure below is labelled MEASURED (read from production rows or workflow logs, with its source), DERIVED
(computed from measured figures), FORECAST or UNKNOWN.

## 1. The journey, boundary by boundary (owner, stored state, trigger, failure handling, evidence)

| boundary | owner | state | trigger | failure handling | evidence |
|---|---|---|---|---|---|
| goal → task (planning) | `continuePlanning` (planning/sessionPlanning.ts), called by recording calls and `continueSessionPlanning` (goals/plan.ts) | `work_items` PLAN_VERIFY/PLAN_REVIEW/PLAN_CONTINUE, `cash_needs` | a worker's recording call; the goal pass every 5 min | **was** skipped entirely while the database shed; now ≤3 per throttled pass | `tests/planningContinuationUnderPressure.test.ts` |
| goal → task (research) | packet runner `advanceOnce` / `enqueueResearchItem` (research/packetRunner.ts); launch pass `nextLaunchable` (russell/loop.ts) | `research_fragments.depends_on`, `work_items`, `russell_candidates` | `brain_complete_work` → `advanceAfter` (3 retries); `advanceIdlePackets` after 4 h | readiness recomputed from rows; a missed advance recovers by the idle sweep | `tests/researchIdlePacketSweep.test.ts` |
| task → eligibility | `claimableStateSql` / `DISPATCHABLE_SQL` / `workReadySql` / `purposeAdmitsSql` (repos/bins.ts) | `bins` | dispatch tick (10 s) | one predicate shared by assigner, dispatcher, re-arm | — |
| eligibility → dispatch | `listDispatchableBinHeads` → `ensureDispatchIntent` (dispatch/loop.ts) | `bin_dispatch` (one intent per bin+generation) | dispatch tick | **was**: bins without an intent starved behind a page of held ones | `tests/databaseLoad.test.ts` |
| dispatch → routing | `routeBin` (dispatch/router.ts) | intent `last_error_kind`, `next_attempt_at` | dispatch tick | OPERATOR refusals wait for a fleet/membership write (re-arm) or 6 h | `tests/projectRouting.test.ts` |
| routing → fire → arrival | `fire.ts`, `claimRoutineFireSlot` CAS; arrival = `brain_check_in` with the provider session | `bin_dispatch` SENT, `bin_events` DISPATCH_SESSION_ARRIVED | fire | no-show reopen; infra incidents excuse; quarantine after 3 real no-shows; auto-probe | existing suites (`connectionReliability`, `dispatchAuthQuarantine`) |
| arrival → claim/lease | `assignNextBin`, `claimWork` (repos/workQueue.ts) | lease generation, `lease_expires_at` | worker call | an expired lease is claimable by predicate; a stale holder's write fails STALE_GENERATION | `tests/bins.test.ts`, `tests/mcp.test.ts` |
| execution → accepted result | `brain_complete_work` refuses an item that recorded nothing (`researchItemRecorded`) | `work_items` SUCCEEDED, claims, documents | worker call | effects with idempotency keys; UNKNOWN never auto-retried (§20, §26) | existing effect suites |
| accepted → consumed | research: `advanceAfter`; planning: recording calls → `continuePlanning`; failure memory `checkAcceptedConsumed` on planning paths | next-stage rows | completion | idle sweep (research), continuation (planning) | — |
| supervision | dispatch tick (`runtime_liveness`), Russell tick (`russell_cycle.last_ran_at`), watchdog | rows | timers | **was**: a never-settling dispatch tick stopped the loop silently; now bounded at 5 min | `tests/dispatchTickStuck.test.ts` |

## 2. Confirmed causes (production, 2026-12-01) and repairs

1. **Stranded bins (earliest current break).** MEASURED, dispatch-diagnose `idle-why` run 46750132033, 21:33Z: 61
   bins counted executable, **every one with no dispatch intent** (50 PLAY_RESEARCH, 6 BRAIN_IMPROVEMENT, 5 GRUNT),
   ROUTINES "58 executable, 9 eligible, 0 active". Cause: page-then-filter in `listDispatchableBinHeads` behind ~1,000
   held intents. Repair: exclusion in SQL before the limit.
2. **Watchdog/dispatcher disagreement.** The watchdog restated a list of refusals; any other deferral
   (NO_ELIGIBLE_AUDIT_SESSION, capacity) read as idle. Repair: one rule — a PENDING intent with a recorded refusal and a
   future next attempt is the dispatcher's decision.
3. **Repeated impossible routing.** MEASURED, `routing-why` liveness 15:22–15:33Z: 1,934 re-arm skip stamps, 4,096
   single-bin reads in 11 min; 214,635 cumulative NO_SURFACE_SERVES_THIS_PROJECT refusals. Cause: fires/arrivals moved
   the re-arm watermark. Repair: operational counters no longer stamp `fleet_routines.updated_at`.
4. **Recovery shed under pressure.** MEASURED: free lane shrank on "Brain database saturated" over 1,000 times
   (routing-why `free-lane-capacity-events`); all 13 goals NOT_DERIVED "too busy" (research audit E-GOALS). Cause: a
   throttled goal pass skipped `continuePlanning` for every goal. Repair: ≤3 continuations per throttled pass.
5. **Research launch read cost.** MEASURED, query-times run 46753470285: `nextLaunchable(20)` 161.9 s,
   `launchableByProject` 120.1 s, the `missionSpec` LIKE over 6,872 queued candidates 62.6 s, research-slot read 237 s.
   Repair: `mission_spec_ready` column (both chains), derived in batches of 200 per tick; the window reads judgments
   only for the rows it keeps.
6. **Supervision could stop silently.** A dispatch tick that never settles held the loop's guard for ever. Repair:
   the loop still never overlaps a *slow* tick (`tests/tickOverlap.test.ts`); a tick held 5 min is recorded once
   (DISPATCH_TICK_STUCK), and one held 20 min — four times anything a statement bounded by `statement_timeout` can take
   — is abandoned (DISPATCH_TICK_ABANDONED) and the next tick starts; a late-settling abandoned tick cannot clear its
   replacement's guard. The execution report reads this instance's own liveness, so a healthy second instance cannot
   hide a stalled one.
7. **Owner could not see the operating state.** MEASURED: `brain_operator_capacity` returned "Brain holds no earlier
   reading" for 36+ min after a restart (full read 311–336 s). Repair: the measured `execution` lifecycle beside the
   pools; items 5 and the stranded-bin fix shorten the read.

## 3. Configured detection/recovery bounds (DERIVED from code constants)

| case | bound |
|---|---|
| expired lease → takeover | the lease TTL; the next claim takes it at a new generation; the old holder is fenced |
| worker death after claim | same as above (no heartbeat → lease expiry) |
| lost dispatch acknowledgement / no-show | reopen after the in-flight window (30 min); infra incidents excuse; quarantine only after 3 real no-shows |
| service restart / deployment | `recoverDispatchAtBoot` redrives intents at boot; every pass derives from rows; boot grace 10 min for optional passes |
| missed research wakeup | `advanceIdlePackets`: 4 h idle window, no-op retry after 1 h |
| missed planning wakeup | `continueSessionPlanning`: 5 min per goal at normal pressure; under SHEDDING one throttled pass per 20 min, ≤3 goals each |
| operator-held routing | wakes on the fleet/membership write that answers it (re-arm), backstop 6 h |
| stuck dispatch tick | recorded at 5 min; abandoned and the loop resumes at 20 min |
| supervision stopped | `execution.supervision.stale` when dispatch liveness > 5 min or the last completed Russell tick > 30 min old (raised from 15 after a measured 18-min post-boot tick); investigated through failure memory |

## 4. Owner interventions (UNKNOWN to Brain how to resolve without a person)

- **Caleb's account (worker-04):** Caleb 3-A..3-D QUARANTINED since 03:38–04:26Z. Connector HEALTHY, but probe
  crp_cc8adcd7591349dd9f69 (22:08Z): the provider started session cse_012JJmbdeTvqPGX7fYeC3ZAM, the token was used at
  22:09:00Z, and nothing called `brain_check_in` within 15 min; last check-in 2026-11-30 10:43Z. Brain refused nothing
  (no arrival recorded), so the routine in that account stops before checking in. Auto-probe continues on its backoff.
- **Factory surface 1:** connector HUMAN_REAUTH_REQUIRED (every refresh token expired); 40 failed probes.
- **Thirty planning-evaluation projects (fm1126b-f01…f30):** READY research bins no Routine's worker holds a
  membership for — 999 held at 01:46Z, 1,143 at 05:23Z: the persona goals keep creating research bins (READY bins
  5,594 → 5,656) and none can be routed. BLOCKED on authority with a resolution condition (a membership grant).
  Correction (third evaluation): §84 does not forbid the grant. Brain does not make it because no row authorizes any
  Routine worker on these projects, and spending the twelve shared routines on evaluation personas instead of the
  owner's goals is an allocation across objectives — the coordinator's (§130) and the owner's choice, not the
  execution system's (assignment §6: "The coordinator selects work toward the objective; this execution system
  ensures that authorized work actually advances"). Until then the work is not lost: the free lane serves those
  projects' work items, and the bins wait without being re-asked except on a fleet or membership write.

## 5. Timeline

- Implementation and release 1: started 21:08Z, merged 22:44Z (#1479, 3a3118b). MEASURED.
- Deploy: median 35 min, p90 45 min (research audit E-DEPLOY). FORECAST for each further release.
- Observation needed to establish dependable operation (DERIVED from the mechanisms): two consecutive capacity
  readings with no bin both executable and intent-less (minutes); the readiness backfill completing (6,872 rows / 200
  per 30 s tick ≈ 17 min); one SHEDDING episode with continuations recorded (depends on load, UNKNOWN); one deploy
  restart with the boot redrive and no stranded bins (next deploy).

## 6. Independent evaluation (2026-12-01, a separate agent that read release-01.md and the diff, not this record)

Verdict on release 1 from code: REJECT for DONE, ACCEPT WITH CONDITIONS as a partial release. Conditions and what was
done: throughput query fixed (completed_at, index, test); this record's item 6 corrected; the stuck tick is now
abandoned past a hung bound; §129 lists every shipped change. Also fixed from its findings: failed fires no longer
move the re-arm watermark; supervision reads this instance's own liveness; long-deferred intents count again.
Open from its findings: section 5 (execution defects routed through failure memory and resumed after repair) and
section 8 journeys proven on production.

## 7. Production after the release (e4c6e36, deployed 2026-12-02 01:42Z; hosted verification passed before and after restart)

MEASURED, dispatch-diagnose `execution-check` runs 46789879176 (01:46Z) and 46790802164 (01:53Z), and
`brain_operator_capacity` 01:48Z:

| reading | before (2026-12-01) | after |
|---|---|---|
| bins counted executable with no dispatch intent (`idle-why`) | 61 (21:33Z), 112 (00:59Z) | 21 (01:47Z, all now with due intents) → 1 (01:54Z) |
| dispatch intents created per hour | — | 122–126 |
| fires sent / sessions arrived per hour | 2–7 (sent-by-hour, 12-01) | 7/7 (01:46Z) → 11/11 (01:53Z) |
| ROUTINES running | 0 of 12 | 7 of 12 |
| `nextLaunchable(20)` | 161.9 s | 27.9 s → 26.6 s (readiness backfill under way: 228 derived by 01:53Z) |
| `brain_operator_capacity` | no reading (timeouts; "Brain holds no earlier reading") | LIVE in < 20 s, with `execution` |
| boot redrive after the deploy restart | — | DISPATCH_BOOT_RECOVERY:REDRIVEN=4 |
| accepted work, 24 h (both glass balls) | unmeasured | research: FRAGMENT 401, VERIFY 209, AUDIT 234, SYNTHESIZE 81, PLAN 38; planning: PLAN_VERIFY 3, PLAN_CONTINUE 3, PLAN_REVIEW 1 |

Found by the new reading and repaired in the next release: two research packets (orc_897e2266… PLANNING since
11-17, orc_cf3ac10f… since 11-24) wait for a person to approve their plan and read as missed wakeups; they are now
counted as blocked on plan approval and listed as owner interventions.

## 8. Later production readings and the second independent evaluation

MEASURED, `execution-check` runs 46793420689 (02:14Z) and 46797848275 (02:48Z):
- bins counted executable without a running intent: **0** (02:49Z); sessions arrived 27 in the hour; dispatch backlog of due
  intents drained to 0 by 02:06Z.
- `nextLaunchable(20)` **5.3 s** (162 s before); readiness backfill 613 of ~6,980 queued rows by 02:48Z at 200 per tick —
  raised to 1,000 per pass in one bounded statement (#1489).
- planning continuation, read from failure-memory rows: 1–3 contracted goals continued every hour from 20:00Z through the
  night's database pressure and after both restarts (`planning continuation by hour`).
- leases: 284–286 items finished in 24 h after more than one lease generation (released or expired and claimed again).
- operator-held bins stable at 1,089–1,100 of 5,594–5,602 READY: the round-2 "growth" was the previously intent-less bins
  receiving their first intent, not new bins.

Second evaluation (separate agent, read release-01.md, the diff and the production logs): ACCEPT WITH CONDITIONS as a
partial release, not DONE. Round-1 defects confirmed fixed. Its conditions and what was done: continuation read from rows
(done); stale supervision investigated through failure memory and the Russell bound set from the measured post-boot tick
(done; no automatic restart — a process exit without a confirmed Fly restart policy is an irreversible-production risk);
report truth — `ready` null when unread, probes apart, unmeasured delays named, queue backlog's reason (done); deploy and
re-read (408fe90 reached production with a6316a5's release; #1489 follows); a controlled production journey for
lease takeover and a missed wakeup (lease re-claims are read from production rows above; no synthetic fault was injected
into production, which the assignment forbids where it would disturb live jobs).

## 9. Timeline (updated 2026-12-02 02:55Z)

- Implementation and release: 21:08Z → first release live 01:42Z (4.6 h, MEASURED), three follow-ups merged since; each
  release ≈ 35–75 min of gate and lane wait (MEASURED today: concurrent sessions' deploys supersede one another).
- Observation for dependable operation (DERIVED from the mechanisms): one full readiness backfill (≈ 7 passes at 1,000);
  24 h of hourly `execution-check` readings with 0 intent-less executable bins and continuation every hour; one SHEDDING
  episode observed with continuation still running (seen 23:00Z, before the release that bounded it — to be re-observed);
  one further deploy restart with boot redrive. Next checkpoint: the first `execution-check` after #1489 is live.

## 10. Third independent evaluation and what remains (2026-12-02 05:30Z)

Verdict: ACCEPT WITH CONDITIONS as a partial release, not DONE. Done since: the queue report carries the oldest ready
item's age (the completed-item medians hid a 5,313-item backlog); the bins disposition and the supervision bound above
corrected. Remaining, named:

- **Shown only in tests, not on production** (observation plan in brackets): worker death after claim and takeover by a
  *different* worker [production shows 270–286 re-leased items a day, all finished by the same worker identity; read
  `execution-check` `takeover` daily until one differs]; lost acknowledgement / no-show reopen [the next real no-show
  on an ENABLED surface]; duplicate delivery and stale-worker writes; identity, access or capability change [the next
  fleet or membership write: the re-arm must wake its held intents within one tick]; a missed research wakeup recovered
  [no live packet has been past the sweep window since 05:23Z; the next one must be advanced within 4 h + 1 h];
  accepted-but-not-consumed; connector/provider recovery and external-effect reconciliation inside these journeys.
  No fault was injected into production to stage them: the assignment forbids disturbing live jobs, and each would.
- **Unresolved dependency — resume-and-verify for goal-less execution defects.** `dispatch_idle_with_executable_work`,
  `dispatch_tick_abandoned` and `supervision_stale` are investigated in failure memory with no goal, and failure
  memory's repair-and-resume path is keyed by goal; nothing yet resumes the affected work after a fix and verifies the
  transition. The resumption that happened today (stranded bins dispatched after the release) came from the repaired
  code itself, not from that path.
- **#1489 on Fly.** Every Deploy since 03:34Z containing it was superseded before its Fly step by other sessions'
  merges; the readings of its fields wait for the first Deploy that reaches Fly.

## 11. Production with every change live (131712c on Fly 06:3xZ; `execution-check` run 46826390964, 06:43Z)

- Correction (fourth evaluation): this 06:43Z reading was taken ~10 min after a restart and also showed
  `nextLaunchable(20)` 90.7 s, `launchableByProject` 56.8 s and 186 due intents. Re-read at 08:29Z (§13): 6.0 s, 3.3 s and
  0 due — boot-time load, not a regression.
- The served report is truthful: `unmeasured` names the delays not yet measured; 132 synthetic probes counted apart;
  planning continuation read from rows (last 06:23Z, 3 goals in the hour); supervision not stale after the restart.
- **New finding, open:** the oldest ready queue item has waited **~94 days** (`oldestReadyAgeMin` 135,329) beside 5,329
  ready items, while the completed-item median reads 0.3 min. Work that no claimant ever takes sits ready and silent —
  the "task may not silently disappear" defect for queue items. Owner of the next step: identify those items' required
  scopes and work types against the workers that hold them (`claimWork` predicate), then route or retire them by cause.
- **Bounded but repeated:** after a restart the operator-held set is re-asked together on its 6 h backstop
  (580 NO_SURFACE_SERVES_THIS_PROJECT refusals in the hour to 06:43Z). It is the historical pattern at a 6 h cadence
  rather than every few minutes; staggering the backstop or leaving it to the re-arm alone is the next step.
- Hosted verification of that release: first pass interrupted by a machine restart at 06:29:17Z (SIGINT, reboot) not
  caused by this work; second pass 275/276, its one failure the beacon the interrupted pass never wrote.

## 12. The ready backlog, named (`stale-ready` run 46837901249, 08:04Z) and the resume-and-verify path

- The ~94-day age is **one** RESEARCH_FRAGMENT in prj_01645343… (a project no current claimant serves: an orphan to retire
  by cause). The rest of the 5,329 ready items are RESEARCH_FRAGMENT work in the owner's goal project (270, oldest 27.5 d)
  and ~60 persona/evaluation projects (15–77 each, ~7 d): claimable (`queue:claim`, `claims:write`, no target worker) and
  waiting on the free lane's four slots (5,249 waiting, 4/4 running) — a capacity disposition the served report states through
  `queueWork.waitingBecause` (on the `brain_operator_capacity` path; the diagnose script's own reading leaves it null),
  owned by the research glass ball's allocation (audit F-09/F-10), not a routing defect.
- **Resume-and-verify for the goal-less execution finding (evaluation 3, condition 4):** the watchdog's idle finding is
  now INVESTIGATION → RESUMED (when its continuation tick sends activations) → VERIFIED (when the watchdog next reads the
  condition cleared), in failure memory under one operation (`dispatch_idle_with_executable_work`);
  `tests/brainUtilization.test.ts` pins it. The abandoned-tick and stale-supervision findings remain investigated only.
  **Correction (sixth evaluation, §16):** as written this was false on production — the RESUMED write ran only when
  `watchIdle` was called with `continueWork` on, and the production caller (`watchIdleOnTick`) turned it off; the work
  was resumed by `watchUtilization`, which recorded nothing; and VERIFIED did not require RESUMED. Repaired in §16.
  **Not yet live (fifth evaluation):** the Deploy of #1512 (run 46839676967) failed on `tests/dispatchTickStuck.test.ts`,
  which counted every `db.all` caller, unrelated background readers included. The test now counts only the hung
  statement's re-issue (passes 3/3); until a Deploy carrying it succeeds and production rows show a RESUMED/VERIFIED pair,
  this path is test-only.

## 13. Post-boot reading (run 46841611080, 08:29Z) and `stale-ready` completed (run 46841799780, 08:30Z)

- `nextLaunchable(20)` 6.0 s, `launchableByProject` 3.3 s; readiness backfill complete (7,049 queued rows derived, 0 NULL);
  due intents 0; bins counted executable with no running intent 0; planning continuation 1–3 goals every hour 02h–08h.
- `DISPATCH_TICK_STUCK:STALLED=2` in the hour: the stuck-tick detector fired on production (two ticks held > 5 min after
  a restart); neither reached the 20-min abandonment bound. Correction (fifth evaluation): at that release only the
  20-min abandonment reached failure memory; the 5-min stall wrote a `bin_events` row alone. It now also reports
  `dispatch_tick_stuck` through `reportFailure` (`tests/dispatchTickStuck.test.ts`).
- Ready queue by age: <1 d 1,080 · 1–7 d 4,128 · 7–30 d 135 · >30 d 1 (the orphan in prj_01645343…).
- The 6 h operator backstop is now spread across an hour per intent (`operatorBackstopMs`), answering the post-restart
  wave (580/h); 213/h in the hour to 08:29Z, before that change is live.

## 14. Every section-8 case: where it is shown, and its observation plan

| case | production | tests | observation plan (from the mechanism) |
|---|---|---|---|
| worker death after claim | re-leases: 262–286/24 h finished after >1 lease (same worker identity) | bins, mcp, workerRoutingBoundaries | daily `execution-check` `takeover`; the first item finished by a different worker closes it |
| service restart with unfinished work | boot redrive 2–4 per restart; 0 stranded bins after each | bootRetry, bins | every deploy restart: `execution-check` within 30 min shows 0 intent-less executable bins |
| lost dispatch acknowledgement | not observed (no real no-show on an ENABLED surface since release) | connectionRecovery, connectorRecoveryProbe | the next `DISPATCH_NO_SHOW` row: its intent reopened within the in-flight window |
| expired lease → takeover | re-leases as above | bins, workerRoutingBoundaries | as worker death |
| duplicate delivery, stale-worker writes | not observable without injecting a fault | mcp, binReopen (FENCE_LOST / STALE_GENERATION) | count of STALE_GENERATION refusals per day in the effect log; any accepted duplicate effect is a defect |
| connectors/providers unavailable | Caleb + Factory surface 1: quarantined, probed, owner intervention named | connectionReliability | the next recovery probe that lifts a quarantine without a person |
| identity/access/capability change | not observed (no fleet/membership write since release) | projectRouting, factoryReadinessRouting | the next membership/fleet write: its held intents re-armed in one tick |
| database pressure, capacity exhaustion | continuation every hour through the 23h pressure episode; stuck-tick detector fired | planningContinuationUnderPressure, dispatchTickStuck | one SHEDDING episode with continuation still hourly and no abandonment |
| missed dependency wakeup | correction (fifth evaluation): run 46841611080 read 1 packet (orc_81a15cdb…, AUDITING, idle since 04:18Z, 2 fragments BLOCKED) past the 4 h window — inside the sweep's own recovery (advance at 4 h, hourly retry, concluded at the 5 h progress deadline). The report counted it as a defect; it now counts only a packet live past deadline + one retry (6 h) | researchIdlePacketSweep | that packet concluded or advanced by 10:18Z; `packetsPastSweepWindow` 0 thereafter, any non-zero is a defect |
| results accepted but not consumed | not observed | failureMemory (checkAcceptedConsumed) | `handoffs` and failure-memory CONSUMPTION findings per day |
| deployment with work unfinished | 4 releases observed; boot redrive each time | bootRetry | every deploy, as restart |

Unresolved (named, as of this section; see §16 for what changed): resume-and-verify for the abandoned-tick and stale-supervision findings (the idle finding's path was not live either — §16);
fairness between the owner's goal project (270 ready fragments, 27.5 d) and ~60 evaluation projects on four free-lane
slots — the research glass ball's allocation owner.

## 15. After #1514 merged (run 46861311015, 10:30Z, serving 08fbbbb; 5e6041b's Deploy superseded by #1516's)

- The packet the fifth evaluation named (orc_81a15cdb…) is no longer past the window: the sweep's own recovery reached it
  inside its bounds. `packetsPastSweepWindow` 0. Two packets older than the window are PLAN_APPROVAL (a person's
  authority, listed as owner interventions), not missed wake-ups.
- **The abandonment bound fired on production:** `DISPATCH_TICK_STUCK:STALLED=2`, `DISPATCH_TICK_ABANDONED:ABANDONED=1`
  in the hour after the 08fbbbb boot; the next tick started, the dispatcher's liveness stayed fresh (10:29:58Z) and three
  sessions were routed, sent and arrived in the same hour. The hung statement itself is not identified (named unresolved:
  the tick does not record which statement it was waiting on).
- Operator-held refusals 44/h (213/h at 08:29Z, 580/h after the earlier restart), before the backstop spread is live.
- Due intents 0; 0 bins counted executable without an intent; continuation 1–3 goals every hour 04h–09h (**omitted
  here, corrected in §16:** none in 10h — the hour after the 08fbbbb restart — a lapse this reading already showed); 257 items
  finished after a re-lease, 0 by a different worker; queue throughput 24 h: 403 fragments, 171 verifications, 37 plans,
  75 syntheses, 239 audits, 5 plan continuations, 1 plan review.
- `nextLaunchable(20)` 8.4 s and `launchableByProject` 9.8 s in the first hour after a boot (6.0 s / 3.3 s at 08:29Z,
  two hours after one).

## 16. Release 218d473 on production, and the sixth independent evaluation (REJECT) answered

**Production after the release** (`execution-check` run 46899746754, 14:12Z, two minutes after Deploy 46891683620 put
218d473 — carrying #1514, #1519, #1524 — on Fly): `sweepWindowMinutes` 360, `packetsPastSweepWindow` 0, two packets
waiting on PLAN_APPROVAL (owner interventions), supervision fresh. Operator-held routing refusals read 508 in the hour —
counted almost entirely before the restart, on the previous release; the steady-state hour is read by the next reading.

**The sixth evaluation rejected, on four findings. Each, and what was done:**

1. *The idle finding was never RESUMED on production, and §12 said it was.* True (§12 corrected). Now one door,
   `failureMemory/guard.ts`: `noteExecutionResumed` (once per episode, only for an open finding) and
   `verifyExecutionFinding` (only after a RESUMED newer than the investigation). `watchIdleOnTick` records RESUMED when
   the pools' own continuation ran (`watchUtilization`'s guarded dispatch pass or the free-lane step), and runs one
   guarded pass itself when no pool read idle. A finding nothing resumed stays open. Pinned by
   `tests/brainUtilization.test.ts` (cleared without resume → not verified; resume → verified once).
2. *Execution findings stopped at an INVESTIGATION row; nothing routed them to repair.* True: `openInvestigations`
   requires a goal and a classification. Now a second route, `executionDefectWeaknesses` (domain) over
   `executionInvestigations` (repo), read by the improvement loop's `detectAll` beside the goal route: a goal-less
   ENGINEERING finding still open an hour after its last occurrence, or verified-cleared three or more times in the week
   (recurring), becomes the candidate `EXECUTION:<operation>`, scoped to the files that own it, on metric
   AUTO_RECOVERY_RATE. A delivered candidate is REPAIRED, its work resumed through the guarded dispatch pass
   (`afterExecutionRepairDelivered`), then VERIFIED after six hours without recurrence or REOPENED if it recurs
   (`verifyExecutionRepairs`). Every tick defect now closes the same way: the dispatch loop records RESUMED and VERIFIED
   when a tick it holds settles cleanly after a stall, an abandonment or a throw (`resolveTickDefects`), and a thrown tick
   is now a failure-memory investigation (`dispatch_tick_failed`), not only a bin event; stale supervision is resumed and
   verified by the reading that sees it fresh again. Pinned by `tests/dispatchTickStuck.test.ts` (stall → abandon →
   RESUMED + VERIFIED) and `tests/brainUtilization.test.ts` (weakness rules; repair → resume → verify / reopen).
3. *Recovery and consumption were not demonstrated; the report called consumption unmeasured.* The report now carries
   `consumption` (24 h, MEASURED by the consuming stage's own ACCEPTED_EVIDENCE_CONSUMED check: consumed, stranded,
   not owed; and items succeeded after a retaken lease — the duplicate-attempt reading) and `recovery` (24 h
   investigated / resumed / verified / repaired / reopened, and the findings still open). Consumption *delay* stays
   named unmeasured. The cross-worker takeover the rows had not shown (0 in 24 h) is demonstrated on production by
   `npm run admin -- execution demonstrate` (admin.yml): the Capability Lab's existing recovery drill in a TECHNICAL
   scope on SYNTHETIC_ECHO — a worker claims and dies, a second worker takes the expired lease over, the dead owner's
   late completion is refused (STALE_GENERATION), cancellation wins. Zero spend, no Routine, no live work touched.
4. *Planning continuation lapsed for the hour after a restart, undetected.* Cause: the session continuation ran inside
   the goal-plan pass's per-goal loop, after each goal's plan read, and the first pass after a restart reads every goal
   afresh (pass limit 30 min, after a 10-min boot grace) — a contracted goal waited behind the whole pass. Now every
   live goal's continuation runs before the reads (`advanceGoalPlans`). And supervision covers it:
   `supervision.stale` with "no planning continuation since …" when a contracted live goal has had no
   `continue_planning` for 45 min (`PLANNING_CONTINUATION_LAPSE_MS`), which is itself an execution finding routed as in
   (2). Pinned by `tests/brainUtilization.test.ts`.

Non-blocking items taken: the report's missed-wake-up count now includes a WORKER packet still QUEUED with nothing
queued, the same set the sweep advances. Left, with their owners: the 94-day orphan item (retire by cause); fairness of
the owner's goal project on four free-lane slots (research allocation owner); Factory surface 3's re-probe (the
connector recovery probe's own schedule); `waitingBecause` on the diagnose path; `watchIdle({ continueWork: true })`
bypassing the no-overlap guard (manual command only).


## 17. ed24586 on production; the recovery drill run there (admin run 46946013562, 18:59Z)

**Release.** Deploy 46908494147 (4f4efca) failed its SQLite gate on `tests/investmentCommitteeWorld.test.ts` — a
failure already present at 1e1cc75 and absent at 218d473, bisected to 17db88b (#1530, a `NO_SUPPLIER` filter in
`goals/pathways.ts` `combine()`, merged as "watch, unreviewed"). The gate is the canonical branch's release path for
every session, so the filter was reverted (#1536) rather than the test edited; its owner can bring it back with the
committee test it broke. Deploy 46922391955 (94ac61f) then failed Postgres shard 5 on this program's own
`dispatchTickStuck` test: a Postgres tick outlasted the 400 ms windows between which the test stopped the dispatcher,
so the clean settle that closes the findings was never observed. The test now keeps one dispatcher running until both
findings close (≤30 s) (#1537). Deploy 46930362373 released ed24586 (#1534 + #1536 + #1537), 16:59Z; production has
since advanced to 1b4c3e7, which contains it.

**The drill, on production.** `execution demonstrate` (Capability Lab RECOVERY_DRILL, TECHNICAL project
`execution-recovery-drill`, SYNTHETIC_ECHO, zero spend, no Routine, no live work): experiment cex_70ec9d0cf7aa4b5ab670
COMPLETE — worker `execution-drill-abandoner` claims and stops; after the 6 s lease, `execution-drill-rescuer` takes the
expired lease over; the abandoner's late completion is refused (STALE_GENERATION); a completion after cancellation is
refused. Measured beside it (24 h): consumption checked 54, consumed 2, stranded 0, not owed 52, succeeded after a
retaken lease 234; recovery investigated 74, resumed 2, verified 9, repaired 0, reopened 0; supervision fresh (dispatch
18:59:47Z, Russell 18:47Z, planning continuation 18:39Z, 7 goals in the hour).

**Steady state** (run 46919979253, 15:55Z, first full hour on 218d473): operator-held routing refusals 64 in the hour
(508 the hour before, counted across the restart — the backstop spread holds); handoffs: 0 packets past the 6 h sweep
window.

**The seventh evaluation (19:10Z) rejected on one remaining point, and it is answered here.** Findings 1, 3 and 4 of
the sixth were judged resolved, with `supervision_stale` open at 19:00Z judged expected lag across the 18:5xZ
restart (detection and closure both run in the Russell tick's idle-watch pass), not a closing-path defect. Finding 2
was not: `executionInvestigations` read *every* goal-less ENGINEERING investigation, so on production a referee
REJECTED verdict on a Factory release (`factory_release`), an operator run's failure (`operator:run`) and a coordinator
finding the coordinator already routes (`coordinator:OPERATOR_TOOLS_UNAVAILABLE`) would each have become an
`EXECUTION:` candidate scoped to the dispatcher — repair work aimed at the wrong owner, occupying the dispatcher's one
objective slot. Now:

- the route reads only `EXECUTION_OPERATIONS` (the operations the execution path itself records and closes:
  the three tick defects, idle-with-executable-work, stale supervision), and `executionDefectWeaknesses` refuses any
  other operation — no dispatcher fallback scope remains;
- the report's `recovery` counts those same operations and reads a close whichever cycle recorded it, as
  `executionFindingState` does; other goal-less findings are named in `recovery.ownedElsewhere`, not counted as
  execution recovery;
- the report says whether the repair route can act (`recovery.repairRouteEnabled`, the improvement loop's switch);
- a pool read that throws no longer skips the supervision verify in `brainUtilization`.

Pinned by `tests/brainUtilization.test.ts` (a `factory_release` investigation is neither read nor raised; a SHARED-cycle
VERIFIED closes the report's finding; `operator:run` is named elsewhere, not open).

**Re-reading after the next Russell pass (run 46951083920, 19:22Z) — a defect, repaired.** `supervision_stale` was
still open with supervision reading fresh, and verified rose 9 → 11: it was being closed and raised again. Cause: a
Russell tick runs for many minutes (ticks ended 18:47Z and 19:18Z) and stamps `last_ran_at` only when it ends, so the
idle-watch pass *inside* a tick read the previous tick's end, saw more than 30 minutes, and reported Russell stale while
Russell was running it — every long tick raised a finding against itself. The reading now takes the later of the tick
claim (`updated_at`) and its end: Russell is stale only when no tick has started or finished within the bound. Pinned by
`tests/brainUtilization.test.ts` (a tick claimed a minute ago after one that ended 40 minutes ago reads alive; neither
within the bound reads stale).

**After release (Deploy 46971259925, production `49ed80a` containing #1542; reading run 46982033361, 22:09Z).**
`supervision_stale` is closed and stays closed across the Russell ticks since (Russell last ran 22:05:56Z, dispatch
alive 22:09:06Z, `stale: false`); verified rose 11 → 23 and resumed 4 → 17 with `reopened: 0`. `factory_release` no
longer appears; `coordinator:OPERATOR_TOOLS_UNAVAILABLE` and `operator:run` are reported under
`recovery.ownedElsewhere`, and `recovery.repairRouteEnabled: true`. The one open execution finding is
`dispatch_idle_with_executable_work`. *(Corrected by the eighth evaluation, below: this paragraph first blamed the
1,185 operator-held intents, which the watchdog does not count.)* Consumption: 65 checked, 0
stranded, 239 succeeded after a retake.

**The eighth evaluation (22:2xZ) rejected, rightly, and the defect is repaired.** The open
`dispatch_idle_with_executable_work` was not the operator-held intents (`idleCounts` excludes those): the same
reading's idle-why named five BRAIN_IMPROVEMENT research bins in `prj_ac780d726f394a8ca81d`, READY at their generation,
whose intents were ABANDONED on `SUPERSEDED` — two at 15/15, the re-arm ceiling. Cause: the tick claimed a due intent
(charging an attempt) whose bin was inside its fire backoff (`dispatch_not_before`, set by an admission refusal), found
`isDispatchable` false, and recorded `SUPERSEDED` with a retry of seconds — five ticks inside one backoff abandoned it,
and each re-arm after the cool-off met the next refusal backoff the same way, until the ceiling. Past it nothing would
fire for the bin again, the watchdog still counted it executable (so the finding could never close), and the lifecycle
report showed it nowhere. The mechanism was named in `rearm.ts` and answered only by re-arming; now it is closed at its
source:

- the tick defers an intent whose bin is only waiting (fire backoff, or a goal hold) at the same generation, uncharged,
  until the backoff ends (`FIRE_BACKOFF` / `HELD_BY_GOAL`), as a NO_CLAIMABLE_WORK intent is; `SUPERSEDED` is left
  for a bin that really moved on;
- one predicate, `exhaustedIntentSql` (`server/repos/bins.ts`), says when an intent has no re-arm left, read by
  `dispatchExhaustedFor`, the re-arm pass, Factory's stranded resolver and line reading, the idle watchdog and the
  lifecycle report — so none reads "executable" where another reads "exhausted";
- a `SUPERSEDED` abandonment gets two more rounds (`SUPERSEDED_REARM_CEILING` = 25), which recovers the intents
  production drove to 15 on this cause, still bounded;
- an exhausted intent on a READY bin is not counted executable and is reported as `DISPATCH_EXHAUSTED`, BLOCKED, with
  its lifting transition (a worker that checks in on its own starts a new generation); `reconcileBins` no longer says
  "nothing answered" for a cause that was not a fire.

Pinned by `tests/dispatchRearmStranded.test.ts` (the refusal path now waits uncharged and fires after the backoff; an
intent at 15 on SUPERSEDED is re-armed and fired; at its own ceiling it is exhausted, not executable, and reported).
