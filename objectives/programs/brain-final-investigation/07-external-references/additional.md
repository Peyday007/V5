# Additional external references

Verified 2026-12-03 by `git ls-remote` (HEAD), depth-1 blobless clone in the session scratchpad (last commit date,
license file at HEAD), npm registry (latest version, publish date) and api.npmjs.org (weekly downloads). Stars UNKNOWN
(GitHub API refused in this session) unless stated. Not cloned to `/home/user/external-refs`.

| Reference | HEAD SHA (branch) | Last commit | License (file at HEAD) | Maturity | Brain failure mechanism |
|---|---|---|---|---|---|
| [graphile/worker](https://github.com/graphile/worker) | `097ea4912a0e` (main) | 2026-12-01 | MIT (`LICENSE.md`) | npm `graphile-worker` 0.18.1, 2026-12-02, 1.25M/wk; 68 tags | Postgres job queue (SKIP LOCKED), cron with backfill + cross-worker dedupe |
| [timgit/pg-boss](https://github.com/timgit/pg-boss) | `e01a181db653` (master) | 2026-12-01 | MIT | npm `pg-boss` 12.40.1, 2026-12-01, 5.01M/wk | Postgres queue (SKIP LOCKED), cron, singleton/throttle, DLQ, retries with backoff |
| [inngest/inngest](https://github.com/inngest/inngest) | `8dc9a884a880` (main) | 2026-12-02 | **SSPL-1.0 with Apache-2.0 future license** (`LICENSE.md`); SDK npm `inngest` Apache-2.0 | npm `inngest` 4.27.0, 2026-11-23, 3.17M/wk; server v1.54.0 | Durable step functions for TS, event-driven, concurrency/throttle keys |
| [triggerdotdev/trigger.dev](https://github.com/triggerdotdev/trigger.dev) | `d91b2938e91f` (main) | 2026-12-02 | Apache-2.0; SDK npm MIT | npm `@trigger.dev/sdk` 4.9.1, 2026-12-02, 1.48M/wk | Durable long-running TS tasks with checkpoint/restore, schedules, queues |
| [restatedev/restate](https://github.com/restatedev/restate) + [sdk-typescript](https://github.com/restatedev/sdk-typescript) | server `46126df731af`; SDK `0a5b3c949d6e` | 2026-12-03 / 2026-11-26 | server **BSL 1.1** (change to Apache-2.0 4 years after release; no "Public Restate Platform Service"); SDK MIT | npm `@restatedev/restate-sdk` 1.18.4, 2026-11-17, 505k/wk | Durable execution with journaled side effects, virtual objects (per-key single writer) |
| [pgbouncer/pgbouncer](https://github.com/pgbouncer/pgbouncer) + [features doc](https://www.pgbouncer.org/features.html) | `23347f670c22` (master) | 2026-11-25 | ISC (`COPYRIGHT`) | tag pgbouncer_1_26_1 | Connection pooling modes and their limits |
| [supabase/supavisor](https://github.com/supabase/supavisor) + [Supabase connect doc](https://supabase.com/docs/guides/database/connecting-to-postgres) | `c30bc36ddec3` (main) | 2026-12-01 | Apache-2.0 | tag v2.10.3 | The pooler Brain actually uses (REPORTED) |
| [sverweij/dependency-cruiser](https://github.com/sverweij/dependency-cruiser) | `93dff772fd6a` (main) | 2026-12-02 | MIT | npm 18.9.0, 2026-11-22, 9.62M/wk | Mechanical architecture rules for TS imports |
| [connor4312/cockatiel](https://github.com/connor4312/cockatiel) | `7d53faff11eb` (master) | 2026-10-29 | MIT | npm 4.0.0, 2026-05-26, 2.74M/wk | Retry (with jitter), circuit breaker, bulkhead, timeout for Node |
| [jepsen-io/jepsen](https://github.com/jepsen-io/jepsen) + [maelstrom](https://github.com/jepsen-io/maelstrom) | jepsen `5c0819ec6aac`; maelstrom `480a8197026d` | 2026-11-29 / 2026-07-10 | EPL-1.0 (jepsen `project.clj`; maelstrom `LICENSE`) | jepsen v0.3.16; maelstrom v0.2.4 | History-based correctness checking under faults |
| [Antithesis — DST](https://antithesis.com/resources/deterministic_simulation_testing/) | n/a | page read 2026-12-03 | commercial (pricing page linked; no OSS license stated) | n/a | Deterministic simulation of interleavings/faults |
| [Google SRE book ch. 22, Addressing Cascading Failures](https://sre.google/sre-book/addressing-cascading-failures/) | n/a | page read 2026-12-03 | © Google (free online) | canonical text | Overload, retry storms, load shedding, deadlines |

## Notes per reference

### graphile-worker
- FACT (docs https://worker.graphile.org/docs/cron, read 2026-12-03): crontab `fill=t` / library `backfillPeriod`
  backfills missed ticks; "guarantees (thanks to ACID-compliant transactions) that no duplicate task schedules will
  occur" via the `known_crontabs` table; entries need unique `id=` if crontabs differ between workers.
- INFERENCE — the direct design reference for Brain's cron-drop failure (`.github/workflows/engineering-watch.yml:30-33`,
  REPORTED: due four times, fired zero on 2026-12-02): a durable "last fired" row per schedule plus backfill on the
  next wake, regardless of which external clock woke the process.
- Risk: Postgres-only; Brain local mode is SQLite (CLAUDE.md §1). Adoption would be a second queue beside `workQueue.ts`.

### pg-boss
- FACT (README at HEAD): "relies on Postgres's SKIP LOCKED"; cron and RRULE scheduling; priority queues, dead letter
  queues with redrive, automatic retries with exponential backoff; additional backends (CockroachDB, Citus, PGlite).
- INFERENCE — comparable to Brain's queue at the claim level; Brain's distinguishing features (fenced lease generation
  carried by authenticated worker, MCP-remote claim) are not pg-boss concepts. Use as a reading reference for DLQ/redrive.

### Inngest / Trigger.dev / Restate (durable execution for TS)
- FACT — licenses above. Inngest server SSPL and Restate server BSL restrict offering them as a service; self-hosting
  for own use is the relevant case (INFERENCE — legal reading not performed; CLAUDE.md rule 11 LEGAL_RISK applies before
  any adoption).
- INFERENCE — all three share DBOS/Temporal's limit for Brain: the durable unit runs in a process the engine invokes;
  Brain's workers are remote sessions that pull work. §129's reasons (`docs/ARCHITECTURE-RECORD.md:17999-18016`) apply.
  Restate's "virtual object = single writer per key" is the conceptual match to Brain's per-item lease fencing.

### PgBouncer / Supavisor (connection-pool saturation)
- FACT (pgbouncer.org/features.html): transaction pooling never supports SET/RESET, LISTEN, WITH HOLD cursors,
  PREPARE/DEALLOCATE, session temp tables, LOAD, **session-level advisory locks**; protocol prepared plans only with
  `max_prepared_statements` > 0.
- FACT (Supabase doc): shared pooler session mode port 5432, transaction mode port 6543; transaction mode loses
  session state, needs prepared statements disabled; dedicated pooler is PgBouncer, transaction-mode only.
- REPORTED — Brain uses the Supabase pooler in session mode, 15 shared clients, app pool 10
  (`docs/ARCHITECTURE-RECORD.md:4008-4041`, `:8633`; `server/config.ts:81-83` default 10 is FACT).
- FACT — Brain uses only *transaction-scoped* advisory locks (`pg_advisory_xact_lock`,
  `server/services/puzzle/expand.ts:145`; `server/repos/russellAuthority.ts:488` "held to the end of the transaction").
  INFERENCE — these are compatible with transaction pooling; whether the `pg` driver issues named prepared statements or
  session `SET` (e.g. `statement_timeout`, schema search_path) is UNKNOWN and must be read in
  `server/db/adapters/` before any switch to port 6543.

### dependency-cruiser
- FACT (README): rules over the import graph — `forbidden` rules, circular dependencies, missing package.json deps, orphans, reachability.
- INFERENCE — the off-the-shelf form of the harness-engineering "linter with remediation" pattern; Brain's CLAUDE.md
  rule "no code above `server/db/` may care which database" is expressible as a `forbidden` rule (paths importing `pg`
  or `node:sqlite` outside `server/db/`). Dev-only; MIT.

### cockatiel
- FACT (readme ToC at HEAD): `Policy` handle/wrap, retry, circuit breaker, bulkhead, timeout, events.
- FACT — Brain's queue backoff has no jitter (`server/repos/workQueue.ts:128-132`). Brain has bespoke breaker-like logic
  in `server/services/cheap/lane.ts`, `server/services/cheap/runpod.ts`, `server/services/effects/posture.ts` (grep hit
  on "circuit|breaker"; contents not reviewed here).
- INFERENCE — reference for consistent retry budgets/bulkheads in front of the DB pool; adopting it is optional — the
  missing property is the policy, not the library.

### Jepsen / Maelstrom
- FACT — Jepsen: Clojure library, EPL; Maelstrom: "workbench for learning distributed systems by writing your own",
  uses Jepsen to test toy implementations (README at HEAD).
- INFERENCE — the transferable idea is *record a history of operations (enqueue/claim/heartbeat/complete with
  generation) and check it offline against the invariant*; Brain's `work_leases` and `project_events` rows are already
  such a history in production.

### Antithesis (DST)
- FACT (page): DST controls clocks, thread interleaving and randomness so concurrency bugs reproduce; Antithesis runs
  ordinary software in a deterministic hypervisor; commercial (plans & pricing linked).
- INFERENCE — spend requires the owner's ceiling (CLAUDE.md invariants 18, 38); relevant as a method, not a purchase.

### Google SRE ch. 22
- FACT (page): causes — server overload, resource exhaustion, retry storms, bimodal latency, slow startup; controls —
  load shedding, graceful degradation, small queues, randomized exponential backoff with retry budgets and retry at one
  layer, deadline and cancellation propagation, fail fast.
- INFERENCE — Brain already has a pressure/shedding mechanism (`server/db/pressure.ts`; §63 "Under database pressure
  Brain defers optional work by itself"). The chapter is the checklist to audit it against: retry at one layer only,
  deadline propagation into DB statements (`statement_timeout`), jitter.

## Smallest experiments (one each, read-mostly)

1. **Cron backfill** — list each `schedule:` workflow (11 files) and the production row it advances; check whether a
   missed tick is detected and made up on the next wake (graphile `fill` pattern). Reads only.
2. **Pooler mode** — grep `server/db/adapters/` for named prepared statements and session `SET`; if none, transaction mode
   (port 6543) is a candidate to remove the 15-client ceiling. Decide in `11-solutions/`, do not switch here.
3. **Import rule** — run `npx -y dependency-cruiser@18.9.0 --no-config` with a single forbidden rule in a scratch copy;
   report violations of "DB drivers imported outside `server/db/`".
4. **Lease history check** — export one day of `work_leases` and verify: no COMPLETE by a non-current generation, every
   expired lease reclaimed or terminal. (Jepsen-style offline checker, written in SQL.)
