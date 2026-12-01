# Shared coordinator — work record

Owner's words: `release-01.md` (verbatim; owner intent `INT-COORDINATOR` v1 in `objectives/intents/registry.json`).
Architecture: `docs/ARCHITECTURE-RECORD.md` §129. Session: session_01QF5Tk6vpgAJKMRgSWfBjsY (2026-12-01).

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
- RESEARCH_SYSTEM — **no registered intent** at build time (the research audit of 2026-12-01 found the same). Shown as
  finding NO_GOVERNING_INTENT, owner REFEREE; matched automatically by `INT-RESEARCH*` once registered.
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

Production evidence: appended below as it is gathered.
