# Execution reliability: dependable scheduling, execution and recovery (§129)

Scope: `objectives/programs/execution-reliability/` (owner text received 2026-12-01; session
`session_01QF5Tk7Dz4KxoSi5g6Hranu`, branch `claude/dependable-scheduling-execution-recovery-74aws1`), dispatch,
bins, work queue, watchdog, Russell tick. Labels per `../CONVENTIONS.md`.

## 1. Problem and why chosen

- REPORTED (`execution-reliability/release-01.md`): useful, authorized work must reach eligible workers, execute,
  reach its consumer, advance dependencies; the owner "must not repeatedly discover idle workers, stranded tasks,
  missing handoffs or broken continuation". Ten historical failure patterns listed, including "Continuation depending
  on one Claude session remaining alive" and "'Continuous' repairs verified through a trigger, component test or
  deployment rather than interrupted-work recovery".
- REPORTED (§129, `docs/ARCHITECTURE-RECORD.md:17995-18010`): "retain and repair; adopt no workflow engine" —
  Temporal and DBOS were evaluated and rejected (cluster/spend; a second scheduler on the database already measured
  as the bottleneck).

## 2. Confirmed causes and repairs (REPORTED, `WORK-RECORD.md` §2, production readings 2026-12-01)

| cause (measured) | repair |
|---|---|
| 61 executable bins with no dispatch intent: page-then-filter behind ~1,000 held intents | exclusion moved into SQL before the limit |
| watchdog and dispatcher disagreed about refusals | one rule: a PENDING intent with a recorded refusal is the dispatcher's decision |
| 1,934 re-arm stamps / 4,096 single-bin reads in 11 min; 214,635 cumulative NO_SURFACE_SERVES_THIS_PROJECT refusals | counters no longer move the re-arm watermark |
| free lane shrank on "database saturated" >1,000 times; all 13 goals "too busy" | ≤3 continuations per throttled pass |
| `nextLaunchable(20)` 161.9 s; research-slot read 237 s | `mission_spec_ready` column, batched derivation |
| a dispatch tick that never settles held the loop forever | stuck at 5 min recorded, abandoned at 20 min |
| capacity read empty 36+ min after restart | measured `execution` lifecycle |

## 3. Tests, evaluations, production

- REPORTED: eight independent evaluations between 2026-12-01 and 2026-12-02 ~22:20Z (§6 "REJECT for DONE, ACCEPT WITH
  CONDITIONS as a partial release"; §8 second ACCEPT WITH CONDITIONS; §10 third; fourth and fifth corrections in
  §11–§14; §16 sixth REJECT; seventh "rejected on one remaining point"; eighth "rejected, rightly").
- REPORTED (§16, sixth evaluation): "The idle finding was never RESUMED on production, and §12 said it was." The work
  record had claimed a production outcome that had not occurred.
- REPORTED (§17): production recovery drill (admin run 46946013562): expired-lease takeover, STALE_GENERATION refusal
  of the dead owner's late completion, cancellation wins — on a SYNTHETIC_ECHO project, zero spend. Measured 24 h:
  consumption checked 54, consumed 2, stranded 0; recovery investigated 74, resumed 2, verified 9, repaired 0.
- REPORTED (§17): Deploy 46908494147 failed on a test broken by an unreviewed watch merge (#1530, see
  `factory-repair-path.md` §4); this session reverted it to "Restore the release gate first"; Deploy 46922391955 then
  failed on this program's own `dispatchTickStuck` test under Postgres timing.
- REPORTED (eighth evaluation, `WORK-RECORD.md:372-395`): bins stranded because each tick charged an attempt while
  the bin sat in a fire backoff and recorded SUPERSEDED, reaching the 15/15 re-arm ceiling; "The mechanism was named in
  `rearm.ts` and answered only by re-arming". Repaired in #1548 (`ac4950b59`).

## 4. Responsibilities left unmet

- REPORTED (§4): 30 planning-evaluation persona projects (`fm1126b-f01…f30`) keep creating READY research bins no
  routine holds a membership for — 999 at 01:46Z, 1,143 at 05:23Z. The program classified this as "an allocation
  across objectives — the coordinator's (§130) and the owner's choice, not the execution system's".
  The coordinator classified the same blocker as "next transition: an operator write" (`coordinator.md` §4).
  REPORTED (`REPORT-surge…` §B): 1,271 intents still blocked on 2026-12-03 04:12Z. INFERENCE: the dominant planning
  blocker fell between two corrective programs, each of which named the other (or the owner) as its owner.
- REPORTED (§16 "Left, with their owners"): a 94-day orphan item; fairness of the owner's goal on four free-lane
  slots; Factory surface 3 re-probe; `watchIdle({ continueWork: true })` bypassing the no-overlap guard.
- REPORTED (`autonomous-engineering/WORK-RECORD.md` §8.1, 2026-12-03): "Recurring starvation, root causes (earlier
  'verified' repairs treated symptoms)": the free lane's startup hold wrote START_TARGET=2 into the learned target
  ("~76 deploys a day … the lane spent its life climbing from 2"); a 0 ms waiter counted as contention; research slots
  read idle while the free lane was backed up; backlog age read over an unclaimable 2026-08-30 orphan.
- REPORTED (`autonomous-engineering/CONSOLIDATION.md`, 05:10Z 12-03): this session "idle; its Ralph loop is waiting for
  'continue'; 1 commit (82af456) not on production". FACT: no DONE recorded in `execution-reliability/WORK-RECORD.md`.

## 5. Introduced complexity

- FACT: "verify after 6 h without recurrence" (`e0ba87d6a`, 12-02 14:43Z) — reversed as a bypass by `e20f4b210`
  (12-03 02:54Z). A second VERIFIED definition, live for ~12 h.
- REPORTED: new constants and windows (5/20-min stuck tick, 45-min planning-continuation lapse, 6-h backstop spread,
  SUPERSEDED re-arm ceiling 15 → 25).

## 6. Verdict

**Partly corrected; changed manifestation.** Concrete queue defects were found from production and repaired with
tests (REPORTED, credible). Starvation recurred within a day with different proximate causes (startup hold, contention
test, false idle), and the largest blocker was never owned. Eight evaluations produced no terminal acceptance.
