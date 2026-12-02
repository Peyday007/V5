# Shared coordinator — work record

Owner's words: `release-01.md` (verbatim; owner intent `INT-COORDINATOR` v1 in `objectives/intents/registry.json`).
Architecture: `docs/ARCHITECTURE-RECORD.md` §130. Session: session_01QF5Tk6vpgAJKMRgSWfBjsY (2026-12-01).

## 1. Existing owners reused (nothing parallel was built)

| owner | module / rows | how the coordinator uses it |
|---|---|---|
| General operator and goal coordinator | `services/operator/director.ts`, `run.ts`; `goals/tick.ts` | STAGNATION findings name the operator as the owner of a change of approach; the coordinator does not plan or decide |
| Queues, dispatch, dependencies, continuations | `repos/workQueue.ts`, `services/bins`, `services/dispatch/loop.ts`, `continuePlanning` | resumption goes through `continuePlanning`; capacity is read from `brainUtilization`, never allocated by the coordinator |
| Execution foundation / scheduling | the Russell tick (`services/russell/loop.ts`, durable `russell_cycle` lease) | the coordinator is one `runPass('coordinator')`; no new scheduler or interval |
| Scheduling reliability work (parallel session "Dependable scheduling, execution and recovery", started 21:08 UTC) | its own branch | had not chosen Temporal or DBOS at build time (its task #3 "Record execution-foundation decision (retain vs Temporal/DBOS)"); the coordinator rides whichever tick owns execution. Nothing installed |
| Instruction team and referee | `owner_intents`, `intent_verdicts`, `services/intent/gate.ts` | objectives are classed by governing intent; REJECTED verdicts make a team's DONE uncounted; NO_GOVERNING_INTENT is routed to the referee |
| Failure prevention and repair | `failure_events`, `failureMemory/guard.ts` (`reportFailure`), improvement loop, `verifyRepairs` | every finding is routed through `reportFailure`; its lifecycle is read back from failure memory's rows |
| Agent toolkit | MCP door (`server/mcp/tools.ts`), `brain_owner_notices` | `brain_coordinator` is one more tool on the same door and authorization |
| Planning and research | `sessionPlanning.ts` (`PLANNING_*`), `researchOperation.ts` (`RESEARCH_FUNNEL_PASS`) | their workstream events are the handoff evidence |
| Reporting, audits, owner channel | `ownerNotices.ts` (project_events), the owner's delivery scheduled task `trig_01PKTZnLBoLSjZruTHEErMbt` (hourly, owner's conversation) | the report and escalations are two new notice kinds on the same channel; receipts SUBMITTED / DELIVERED / FAILED |
| Supervision | `engineering/watchdog.ts` `watchIdleOnTick` | supervises the coordinator (`superviseCoordinator`) |

Open-source foundations: temporalio/temporal, temporalio/sdk-typescript and dbos-inc/dbos-transact-ts were **not**
adopted: the scheduling assignment had not selected one, and the coordinator needs nothing the existing durable tick
and append-only rows do not already give (restart-safe schedule derived from rows, idempotent period ids).

## 2. Governing objectives (read from `owner_intents`, never imported across)

- PLANNING_SYSTEM — `INT-PLANNING-SYSTEM` v2, `INT-PLANNER-READINESS` v2.
- RESEARCH_SYSTEM — (at the first pass: RESEARCH_SYSTEM — **no registered intent**, reported as a gap with an owner; resolved:) `INT-RESEARCH-SYSTEM` v1, registered by the research session (PR #1477, merged 2026-12-01
  during this work); the coordinator matched it by id with no change. Before that merge it showed NO_GOVERNING_INTENT
  (owner REFEREE), as the research audit of 2026-12-01 had found.
- COMMERCIAL_GOAL — each live REVENUE_DIRECT goal's own row; `INT-FINANCIAL-90` only binds a goal that asks for it.
- SUPPORT_INFRASTRUCTURE — `INT-INSTRUCTION-FIDELITY`, `INT-INSTRUCTION-REFEREE`, `INT-COORDINATOR`.

## 3. Decisions

- No second task store: the view is derived each pass; coordinator rows are only its own acts (append-only).
- Findings route through failure memory, not to a new investigator; codes without an owner are NO_ELIGIBLE_OWNER.
- Cadence: the owner's existing hourly order (2026-11-13) is preserved and labelled `OWNER_EXISTING`; `set_cadence`
  records an owner choice (30 min, hourly, custom 15–1,440 min).
- Delivery channel: the owner's own Claude Code conversation via the existing scheduled task (the owner's 2026-11-13
  order forbids Instantly/Resend for owner notifications). Escalations additionally ask the task to push-notify.
- Only the newest routine report is offered (no catch-up flood); escalations are offered individually until delivered.
- A readiness forecast needs ≥ 3 measured repair cycles; otherwise UNSUPPORTED with the missing measurement.

## 4. Verification

Controlled (SYNTHETIC, `tests/coordinator.test.ts`, real throwaway database): versioned interface (duplicates,
out-of-order, conflicts); REJECTED verdict enforced; example offered as system completion refused; task complete over
an open audit finding refused; silent team and missed handoff routed to failure memory and acknowledged; repair →
coordinator resumption → verification; dependency completing while the coordinator is offline; report once per period;
restart between generation and delivery; SUBMITTED / DELIVERED / FAILED receipts; failed delivery escalated; cadence;
supervisor restart of a silent coordinator.

Independent evaluation (2026-12-01, a separate agent given the assignment and the code, not this record) found:
lifecycle rows written SHARED hid verified progress; routed findings never closed; refused resumptions counted;
routing/escalation once per key forever; escalation starvation; supervision inside the supervised tick; commercial
goals counted as planning work; two competing reports; 30-minute cadence ineffective. Each was repaired in the second
commit (tests in `tests/coordinator.test.ts`), except the two reports, kept deliberately (the $10K report is the
owner's own order for that goal; the coordinator report marks commercial goals as not glass-ball progress).

## 5. The owner channel, as found

`trig_01PKTZnLBoLSjZruTHEErMbt` (owner's hourly report, 2026-11-13) was bound to a conversation without the Brain
connector and answered "Brain report for this hour not available: … tools aren't available in this session" at
19:16, 20:15 and 21:15 UTC on 2026-12-01 (its run results), while Brain held the undelivered report
`ops-report.20261201T20`. The scheduler refused attaching a connector ("connectors parameter is not available for this
organization") and refuses prompt edits outside the target conversation. Repair: conversation "📣 Brain owner reports
— coordinator + operations" (`session_01QF5Tk69LyLQTvY71zyqeDz`, reaches Brain as worker-05), delivery task
`trig_0132Uefnherqr3nBMjNioER9` (15 * * * *); first delivery 21:45 UTC delivered `ops-report.20261201T20` and Brain
then listed no undelivered notice. Owner told in the old conversation; old task disabled, not deleted. Offset task
`trig_01FBRkxAnRxNQMB8kjbNrew2` (45 * * * *, disabled) exists for a 30-minute cadence, because "15,45 * * * *" was refused
("the minimum interval is 1 hour").

Production evidence: appended below as it is gathered.

## 6. Release 02 — operational reporting of the actual execution system

Owner's words: `release-02.md`. Production readings, 2026-12-01 ~23:10 UTC (brain_operator_capacity, CACHED 255 s):
ROUTINES 0/12 with 76 waiting and "9 eligible surfaces, 0 active against a target of 12"; FREE_LANE 15 running against
a 12 target (gpt-oss-20b 13/10 and auto 2/2 "database connections contended; holding"); RESEARCH_SLOTS 67/539 (grant
caps); FACTORY 0/1; GPU pod 2hqaqvx1997kff RUNNING, 7 in flight, 346 accepted in 24 h. Operator runs (agents.yml
operator-show run 46770065896): opr_cdb0ca4e (20:55) and opr_564b26ef (22:12) had only `memory` while preflight was
HTTP 200 in 179 ms; opr_15077551, opr_94e2cf68, opr_bdd97732, opr_bc59b060 reached their tools.

Explanations established before acting: ROUTINES "0/12" is leased bins against a configured fleet target of Claude
routines — not servers; FREE_LANE "15/12" is server workers over a controller target while held, not a second pool;
"Idle or constrained: none" and "one more worker" were reporting defects (they read only the empty Factory
registration table); "no registered Factory workers" is literally true and says nothing about capacity (stages run on
routine surfaces); the old plan assessment and the Hermes summary were printed without age; Hermes' tool loss is a real,
intermittent operational failure in its own execution path.

Canonical gate dependency: every Deploy since #1479 (3a3118b) is refused because `tests/tickOverlap.test.ts` still
expects the dispatcher's old overlap guard; its owner (the scheduling session) has the repair open as PR #1481.

## 7. Visibility incident, 2026-12-02 01:16–03:10 UTC (owner channel session)

Owner's instruction (2026-12-02, in the owner-report conversation): restore trustworthy visibility into both glass
balls; own the investigation, route repairs to the existing teams, verify on production.

**Failed reads at ~01:45 — cause, from Fly machine events and Actions logs (not inferred from the failures):**

| time (UTC) | event | source |
|---|---|---|
| 01:36:24 | Deploy e4c6e36 replaces machine 8d99e47ae63de8 | Deploy run 46784419804, step `Deploy` |
| 01:39:43 | the same Deploy restarts it (`Restart it, so persistence means something`) | same run |
| 01:44:49 | Agents `operator-deploy` (run 46789249473, dispatched 01:41:40) runs `flyctl secrets import --app northline-brain` unstaged (agents.yml l.187, fresh key every deploy) → Fly `launch` by user 01:44:49, `start` 01:44:57 | Fly machine event log (Logs run 46794324357) |
| ~01:45 | `brain_operator_goal` → HTTP 503 (machine relaunching), then 60 s timeout on the cold process | owner channel |
| 01:45:38 | `brain_operator_capacity` → `source NONE`: the live read exceeded 20 s and `utilizationWithin`'s fallback (`lastUtilization`) is process memory, emptied by the restart | owner channel; `server/services/engineering/watchdog.ts` |

Underneath: the live pool read is slow even on a warm process — 02:33 it was again served CACHED (275 s old) after a
>20 s live read — and the free lane holds at 10 of 16 GPU slots on "database connections contended". The database
pool is the shared constraint (§61).

**The "missing" 01:00 report** was recorded at 01:31:05 (`ops-report.20261202T01` readyAt), after the 01:16 delivery
check found nothing, and delivered by the 02:16 check (DELIVERED 02:16:16). Not unscheduled, not lost, not
undelivered: late. No machine restart fell between 00:55 and 01:31 (deploy runs and Fly events), so the delay was
inside generation (Russell-tick scheduling, 5-minute retry after a failure, 60 s read budget). Which of those is
**UNKNOWN**: generation failures are written only to the process log, and Fly's buffer no longer held 01:00–01:31.

**Release starvation found while verifying:** production served e4c6e36 from 01:36 to the release below. Deploys of
6a2953e, 8962967, 408fe90 and ccc08c3 were each superseded by a newer merge before reaching Fly; 6031af5 was refused by
the Postgres suite on `tests/researchFunnelRepairs.test.ts` F-03 (`price_cents = 10_000_000_000` overflows INTEGER,
22003). #1480 (this coordinator), #1486 (research release 04) and #1487–#1492 were merged but not released.

**Repairs:**

- #1490 (6031af5): `brain_owner_latest_report` (project:read, read-only) — the latest saved hourly report(s) of a
  project from stored rows only, with readyAt, age, deliveredAt, unavailable sections, and the current hour's
  generation state in this process (recorded, generating since, last failure and message, next retry, boot time).
  Builds nothing, marks nothing offered or delivered.
- #1493 (173c097): F-03's value made to fit a Postgres INTEGER. Deploy run 46799720692 released 173c097 at
  03:35:58 (deployed/production); hosted verification passed before and after the 03:39 restart.
- Routed to the scheduling session (owner of `watchdog.ts`, §129) at 02:27 with the evidence; asked to hold #1489 until
  173c097 released (it did: #1489 merged after, as 3ce4a48). No reply, #1489 did not cover it, and the defect reproduced
  on 173c097 at 03:43:59 (capacity NONE four minutes after the 03:39:21 restart), so this session made the smallest
  repair in that owner's module: `savedUtilization()` serves the pools the latest hourly report saved
  (`project_events`, `window.pools`) with their own reading time when the process holds none. No new table, no
  new writer, and a failed refresh writes nothing. The hourly report's pool reader now keeps a cached reading's age
  and source (it labelled every reading "live, age 0", which would have re-saved a stale one as fresh).

**Still open:** durable record of report-generation failures (process log only); the free lane's database contention;
the Agents/operator deploy restarting the Brain on every run by rotating its key.

## 7. Production evidence (2026-12-02)

- **Released.** #1480 merged as 6a2953e; it reached Fly inside 173c097 (Deploy 46799720692, Fly step success 03:42 UTC;
  the 6a2953e Deploy itself was superseded before its Fly step). Operator app with the tools/list preflight: agents.yml
  run 46789249473 (01:43; its 13 tests, including the two new, passed inside the image). #1496 (corrections) merged as
  f1df64b; #1502 (one escalation per episode) follows.
- **Coordinator on production.** Admin run 46804558585 (`coordinator pass`, 03:44): serving revision 173c097; routed 8
  findings to failure memory (all ACKNOWLEDGED by an INVESTIGATION row); planning governed by INT-PLANNER-READINESS v2 and
  INT-PLANNING-SYSTEM v2, research by INT-RESEARCH-SYSTEM v1, support by INT-COORDINATOR / INT-INSTRUCTION-*; 61
  commercial goals each under its own row's terms; report `coord-report.2026-12-02T030000Z` generated.
- **Execution readings against the same window.** Research: free-lane-a / free-lane-b (server workers in northline-brain)
  44 done / 10 failed in the hour, airynworker2 holding a lease with no heartbeat for 6.7 days (reported unknown, not
  running), 5,282 ready with a 28.5 h median wait. Direct reading brain_operator_capacity 03:4x: FREE_LANE held ("database
  connections contended; holding"), GPU pod RUNNING. Planning: 2 PLAN_REVIEW items 632 min old with no executor; the
  execution owner's lifecycle holds 1,112 routine intents BLOCKED on NO_SURFACE_SERVES_THIS_PROJECT (an operator write).
- **Defects the first pass exposed in the coordinator's own reading, repaired in #1496:** false starvation (the controller
  was holding), false duplicates (shared '{}' payload), read budget spent before its own reads, serving process read from
  the asking process, commercial findings shown under planning, text tool calls read as lost tool access.
- **Owner delivery verified.** 04:15 UTC, report conversation session_01QF5Tk69LyLQTvY71zyqeDz: the delivery task read
  `brain_owner_notices`, announced the 04:00 coordinator report, the 04:00 operations report and the escalations, sent a
  push notification ("BRAIN COORDINATOR — ESCALATION: PUBLISHED_UNREFEREED …"), and recorded DELIVERED receipts for each
  (coord-report.2026-12-02T040000Z, ops-report.20261202T04, four escalations). Defect found: the two findings were
  escalated twice (episodes 03:45 and 04:03) — repaired by #1496 (no routing when episodes are unread) and #1502 (an
  episode is dated by its first routing).
- **Hermes.** Runs since 01:43: opr_3ad0fa89 (02:56) and opr_3ed06893 (03:27) reached their tools; opr_569c7268 (03:10)
  had its tools listed and wrote a brain_operator_decide call as text (a model tool-call failure, now named as such).

## 8. Production verification on 131712c (2026-12-02 06:39–06:44 UTC)

- **Released.** 131712c (contains #1496 corrections and #1502 one-escalation-per-episode) reached Fly in Deploy 46820639191
  ("RELEASED … this commit is serving"; its post-release hosted verification could not complete because the live Brain
  answered slowly — the workflow's own words: not evidence of a defect). Earlier carriers were superseded or stopped:
  f1df64b (unrelated rehearsalComparable timing), 7867d9e (superseded), 53fb658 (Postgres gate: my DB episode test raced a
  live pass — repaired by #1505 as a pure fold; rehearsalPositive, not mine, passed 6/6 on local Postgres).
- **Coordinator pass on production** (admin run 46826346970): SERVING 131712c, process proc_f57bfb3c (up 06:35:08) — the
  newest liveness row, not the asking process. The two false findings of the first pass closed themselves as VERIFIED
  (condition cleared): EXECUTION_STARVATION and DUPLICATED_WORK. Research now reads "every worker that took this work holds
  a lease (free-lane-a ×6, free-lane-b ×3, airynworker2 ×1): busy, not starved"; planning reads "no active executor; 1,004
  routine intents BLOCKED on NO_SURFACE_SERVES_THIS_PROJECT — next transition: an operator write".
- **Same-window direct reading** (brain_operator_capacity 06:39:58): GPU pod RUNNING, 0 waiting / 0 in flight, IDLE_NO_WORK,
  "starting up: held at its starting size"; pools not yet read after the restart (served NONE, labelled — not zero). The
  coordinator's FREE_LANE idle 0 / waiting 5,319 and RESEARCH_SLOTS idle 428 / waiting 2,260 agree with "busy, not starved".
- **Delivery under a restart.** The 06:00 report was read by the delivery task at 06:16 and its receipt never arrived
  (the Brain was redeployed 06:26–06:39): the coordinator reports it as UNKNOWN ("read … no receipt within 20 min"), not
  delivered and not failed — the restart-between-generation-and-delivery journey, observed on production.
- **Hermes.** Since 04:30: five runs reached their tools; opr_9e2176b2 (05:00) FAILED with a model turn that stopped on a
  pending tool result (named); opr_38fa371e (04:30) FAILED "reached none of its tools" with preflight listing all 23.
- **Defect found and repaired (#1508).** A 30-min coordinator gap across the deploy restart escalated to the owner as
  COORDINATOR_INACTIVE; it is a recoverable fault the supervisor restarts, so it now escalates only past two report periods.
- **07:15 delivery and the 07:25 same-window comparison** (serving 46f88b3, process proc_2090f679 up 07:13:51; admin run
  46832536901; brain_operator_capacity read 07:20 cached / GPU 07:29 live). The delivery task delivered the backlog the
  old image had minted (PUBLISHED_UNREFEREED episodes 05:36, 05:49, 06:03 — all before 131712c) and the one
  COORDINATOR_INACTIVE escalation of 06:44, plus the late receipts for coord-report 06:00 and ops-report 06 (the 06:00
  report moved from UNKNOWN to DELIVERED). **No escalation was minted after 131712c reached Fly** (newest 06:03; the pass
  at 07:25 escalated none and routed none). COORDINATOR_INACTIVE closed as VERIFIED at 07:27. Coordinator vs direct:
  FREE_LANE idle 0 / waiting 5,325 "busy, not starved" ↔ capacity FREE_LANE 4/4 running, 5,327 waiting, held by database
  contention (GPU BUSY, 4 in flight); planning 1,144 intents BLOCKED NO_SURFACE_SERVES_THIS_PROJECT in both;
  RESEARCH_SLOTS idle 447 / waiting 2,262 ↔ 539 capacity, 105 running, 2,248 waiting, idle (grant slots, not workers).
- **Defect: the 07:00 report was generated at 07:21**, after its 07:15 delivery read (a deploy restarted the process at
  07:13 and the supervisor waits 30 min after start). Repaired in #1508: the supervisor starts a pass whenever the current
  period's report is not recorded, even in a fresh process.
- **#1508 + #1513 released: 08fbbbb serving** (Deploy 46853985545, Fly step success ~10:19; process proc_da2c5b9f up
  10:19:27). On the way: deploys of 84a3254 and 66a26ef failed `dispatchTickStuck` (callsAfterHang 18 ≠ 0) — #1508's
  report-due check, run from the dispatcher right after a tick started, stacked reads behind a hung tick; #1513 runs the
  supervision when a tick settles. The first 08fbbbb Postgres run timed out in `airynDurability` (30 s, no dispatch or
  coordinator import; 66a26ef passed the same suite); one re-run passed.
- **Production pass on 08fbbbb** (admin run 46860548062, 10:24): serving 08fbbbb / proc_da2c5b9f; routed 0, escalations
  none. Research: "the free lane's controller is holding its server workers (auto: target 4, Brain database saturated …)
  — a throttle owned by the execution owner, not a starvation"; direct reading brain_operator_capacity 10:24: FREE_LANE
  4/4 running, 5,366 waiting, held at starting size; the coordinator FREE_LANE idle 0 / waiting 5,364. Planning: 1,154
  intents BLOCKED NO_SURFACE_SERVES_THIS_PROJECT in both. RESEARCH_SLOTS idle 450 / waiting 2,246 ↔ 539 capacity, 89
  running, 2,246 waiting. The 10:00 report was generated 10:17 by the previous image (before the restart at 10:19); the
  11:00 report is the first period the repaired supervisor owns.
- **On-time delivery demonstrated (11:15, 08fbbbb).** Admin run 46870178786 (11:20): coord-report.2026-12-02T110000Z
  ready 11:14:59, DELIVERED 11:20:52 in session_01QF5Tk69LyLQTvY71zyqeDz (the 11:15 delivery task's receipt); routed 0,
  escalations none. Research "busy, not starved" (free-lane-a ×5, free-lane-b ×1, airynworker2 ×1 holding leases;
  FREE_LANE idle 0 / waiting 5,377); planning 1,154 intents BLOCKED NO_SURFACE_SERVES_THIS_PROJECT. **Residual risk:** the
  margin was one second — a pass is not started within ten minutes of the last and takes minutes under database
  contention, so a report can still land after :15 on a slow hour; the next delivery then carries it, and the coordinator
  reports the late one as UNKNOWN rather than delivered.

## 9. Final state (2026-12-02 ~11:50 UTC)

- **Constraints kept.** No spending, no capacity purchased, no paid infrastructure, no account created, no outside
  party contacted, no commercial execution: every change was code, tests, records and reads through the existing
  owner channel (`session_01QF5Tk69LyLQTvY71zyqeDz`, delivery task `trig_0132Uefnherqr3nBMjNioER9`, hourly).
- **Released, serving.** #1480, #1496, #1502, #1505, #1508, #1513 (coordinator); 08fbbbb verified on Fly 10:19, the
  11:15 delivery on time; production's coordinator tests repaired after #1518 by #1524 (another session) — the
  stagnation-from-start repair this session had prepared was dropped as a duplicate; #1523 (forecast bound) follows.
- **Demonstrated on production:** serving revision and process; research "busy, not starved" with the controller's
  hold named; planning's real blocker (1,154 routine intents, NO_SURFACE_SERVES_THIS_PROJECT, an operator write) in
  both the coordinator and the direct capacity reading; one escalation per episode; a recoverable coordinator silence
  not escalated; restart between generation and delivery read as UNKNOWN then DELIVERED; on-time hourly delivery;
  Hermes runs reaching their tools, failures named by cause (model output limit, run lost to a restart).
- **Not demonstrated / unverified:** a planning goal of the glass ball advancing to a new revision end to end (the
  routine surface is blocked); a 30-minute cadence in use (offset task exists, disabled — the scheduler refuses
  sub-hour crons); the forecast-bound fix on production until #1523 is released; the one-second margin of the 11:00
  report.
- **Blockers and owners.** NO_SURFACE_SERVES_THIS_PROJECT — the execution owner (scheduling session), an operator
  write; four Caleb routine surfaces (3-A…3-D) and Factory surface 1 need their account holder to reconnect Brain;
  two research packets await a person's plan approval; the referee owes verdicts on two published plans
  (PUBLISHED_UNREFEREED) and rejected a third — the instruction referee.
