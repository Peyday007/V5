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
- RESEARCH_SYSTEM — `INT-RESEARCH-SYSTEM` v1, registered by the research session (PR #1477, merged 2026-12-01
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
