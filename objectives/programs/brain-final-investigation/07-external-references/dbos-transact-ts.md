# dbos-inc/dbos-transact-ts (DBOS Transact, TypeScript)

- **FACT** — https://github.com/dbos-inc/dbos-transact-ts, `main`, HEAD `c01e310ab7ae0c77a2797ac9587b7212d0ac7c35`,
  2026-12-02T17:38:53-08:00 ("Update workflow attributes after creation (#1475)"). License MIT (`LICENSE`, © 2023 DBOS, Inc.).
  Latest tag v5.7; npm `@dbos-inc/dbos-sdk` 5.7.0 published 2026-11-24, 833,676 downloads last week. 1.5k stars (page).
  `package.json` engines `node >=20`, depends on `pg ^8.11.3`. Clone: `/home/user/external-refs/dbos-transact-ts`.

## What it is

FACT (source read) — A library, not a server: workflows and steps run inside the application process; their status and
step outputs are checkpointed to a Postgres "system database". On restart the executor recovers its PENDING workflows
and replays them, skipping steps whose outputs are recorded.

## Mechanisms (paths in the clone)

| Mechanism | Where |
|---|---|
| Recovery of PENDING workflows at launch | `src/dbos-executor.ts:506` (`recoverPendingWorkflows([this.executorID], …)`), `:1722-1731` (`recoverPendingWorkflows`, `recoverExecutorWorkflows`) |
| Bounded recovery (poison workflow) | `src/dbos-executor.ts:657-660, 755-760` — `maxRecoveryAttempts`, throws `DBOSMaxRecoveryAttemptsExceededError`; `src/system_database.ts:1922-1931` moves PENDING rows with `recovery_attempts >= N` to `MAX_RECOVERY_ATTEMPTS_EXCEEDED` |
| Step memoization (effect idempotency within a workflow) | `src/system_database.ts` `operation_outputs` table; `getOperationResultAndThrowIfCancelled` (`:2495`), `recordOperationResult` (`:2538`) keyed by `(workflow_uuid, function_id)` |
| Workflow ID as idempotency key | `src/system_database.ts:442` (`'return-existing'` reuse policy), `initWorkflowStatus` (`:1781`) |
| Queues with global / per-worker concurrency and rate limits | `src/wfqueue.ts`; columns `concurrency`, `worker_concurrency`, `rate_limit_max`, `rate_limit_period_sec`, partition variants (`src/system_database.ts:283-332`); dequeue `findAndMarkStartableWorkflows` (`:4956`) using `FOR UPDATE SKIP LOCKED` or `FOR UPDATE NOWAIT` when a shared budget exists (`:5145`) |
| Scheduled workflows, exactly one per tick | `src/scheduler/scheduler.ts:580` — workflow ID `sched-<name>-<scheduledDate ISO>` (deterministic, so duplicate firings collapse) |
| Missed-tick backfill | `src/scheduler/scheduler.ts:17, 284-292` — `automaticBackfill` with `lastFiredAt` → `backfillSchedule(…, lastFired, now)` |
| Postgres chaos tests | `chaos-tests/workflows.test.ts`, `chaos-tests/helpers.ts` — a `PostgresChaosMonkey` repeatedly stops/starts the Docker Postgres while workflow, recv, events, scheduled and queue tests run |

## Comparison with Brain

- **FACT** — Brain considered and declined DBOS on 2026-12-01: `docs/ARCHITECTURE-RECORD.md:17999-18016` (§129) —
  Brain's workers are remote Claude sessions and free-lane slots that *claim* via MCP, and DBOS "adds a second scheduler
  and a second set of tables on the database already measured as the bottleneck".
- **FACT** — Brain's queue: `server/repos/workQueue.ts` — claim is CAS on `lease_generation` (header lines 1-55),
  `FOR UPDATE SKIP LOCKED` only on the Postgres candidate select, fencing on every later write; header states it is
  "Not exactly-once execution". Effects: `server/services/effects/engine.ts:1-40` reserve-then-execute with lease
  re-proof inside the commit. Backoff `retryDelayMs` is exponential, capped 5 min, no jitter (`workQueue.ts:128-132`).
- INFERENCE — The mechanisms map one-to-one onto Brain's own: workflow ID ↔ effect idempotency key; `recovery_attempts`
  ↔ `attempt_count` / `failExhaustedExpiredLeases` (`workQueue.ts:1219`); queue concurrency ↔ dispatch pool/scaler
  (`server/services/dispatch/pool.ts`, `scaler.ts`). The material difference: DBOS's durable unit is a *workflow
  function in the owning process*; Brain's continuation spans processes and live sessions, which DBOS does not model.
- INFERENCE — Two DBOS ideas are portable without adoption: (a) deterministic per-tick IDs + `lastFiredAt` backfill for
  GitHub cron drops; (b) a chaos test that kills Postgres under the real queue (DBOS's `chaos-tests/` is the template).

## Licensing / security / compatibility

- MIT. TS/Node ≥20 and `pg` — compatible with Brain's Node ≥22.5 and `pg ^8.23` (FACT, `V5/package.json:8,81`).
- INFERENCE — Uses its own Postgres schema and connection pool (`systemDatabasePoolSize`, `src/config.ts:185`); against a
  15-client session pooler (REPORTED, ARCHITECTURE-RECORD:4008) that pool competes with Brain's 10.
- No SQLite system database was found in this clone (UNKNOWN whether supported); Brain's local mode is SQLite.

## Smallest experiment

Port DBOS's chaos harness idea, not DBOS: run Brain's `tests/workQueue.test.ts` scenario against a throwaway Postgres
(`npm run test:pg` infrastructure) while a loop restarts the Postgres container every 5–10 s; assert no item is lost
(every enqueued item ends COMPLETED/FAILED/DEAD with a lease history) and none is completed under a stale generation.
Reads Brain code, adds one test file; does not install DBOS.
