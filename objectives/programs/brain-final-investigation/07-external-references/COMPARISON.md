# External queue / testing references compared with Brain's execution substrate

Prepared 2026-12-03. Brain read at `a4a21fcc6` (2026-12-03T07:46Z). Labels per `../CONVENTIONS.md`.
All external code is **untrusted reference material**: cloned depth 1 into the session scratchpad
(`/tmp/claude-0/-home-user-V5/f2f61d77-d668-5742-a502-d4ef8a10db9d/scratchpad/ext/`), read only; no install script, build
or test of any external repository was run. Paths below of the form `repo:path:line` are inside those clones.
Prior notes not repeated: `README.md`, `additional.md`, `dbos-transact-ts.md`, `temporal.md`.

## 0. Pinned sources (FACT, `git clone --depth 1` + `git log -1`, 2026-12-03)

| Reference | HEAD SHA | Commit date | License file at HEAD | Version read | Tags (`git ls-remote --tags`) |
|---|---|---|---|---|---|
| graphile/worker | `097ea4912a0e155814c6da8abc206da4c3f4256f` | 2026-12-01 | `LICENSE.md` — MIT (© 2019 Benjie Gillam) | `package.json` 0.18.1 | 130 refs |
| timgit/pg-boss | `e01a181db6537cf5cd364f8ab660f212ec9e4c26` | 2026-12-01 | `LICENSE` — MIT (© 2016 Tim Jones) | 12.40.1 | 467 refs |
| taskforcesh/bullmq | `f4c636cef9858165de11480542244e7c78baea27` | 2026-12-02 | `LICENSE` — MIT (© 2018 BullForce Labs AB) | 6.7.10 | 1,157 refs |
| dubzzz/fast-check | `43904f438011b0bfb3306e1111d59cd74e18f4be` | 2026-12-03 | `LICENSE` — MIT (© 2017 Nicolas Dubien) | `packages/fast-check` 4.11.0 | 516 refs |
| testcontainers/testcontainers-node | `a0a7a302fc11371abad9b55be64ffccc830c6f62` | 2026-11-30 | `LICENSE` — MIT (© 2018-2025 Cristian Greco) | `packages/testcontainers` 12.2.2 | 335 refs |
| Shopify/toxiproxy | `49299d8838525126e09c85ebe0ba89940a3261e5` | 2026-10-14 | `LICENSE` — MIT (© 2014 Shopify) | `CHANGELOG.md` 2.13.0 (2026-10-14) | 50 refs |
| DBOS, Temporal | see `dbos-transact-ts.md`, `temporal.md` (not re-read) | | MIT / MIT | | |

## 1. Brain's own mechanism, as the baseline (FACT unless marked)

| Property | Brain | Source |
|---|---|---|
| Claim | Read candidates (no row lock), then per candidate a CAS `UPDATE work_items SET state='LEASED', lease_generation = lease_generation+1, attempt_count = attempt_count+1 … WHERE id=? AND lease_generation=? AND available_at<=? AND attempt_count<max_attempts AND (state='QUEUED' OR (state='LEASED' AND lease_expires_at<=?))`; `changes===1` wins | `server/repos/workQueue.ts:563-689`, `CLAIMABLE_SQL` `:504-506` |
| SKIP LOCKED | **Not used.** The header says Postgres "additionally gets `FOR UPDATE SKIP LOCKED` on the candidate select" (`workQueue.ts:25-28`) but the code says "Deliberately *not* `FOR UPDATE SKIP LOCKED`" (`:579-586`), and no `server/**/*.ts` statement contains it. The header is stale; `dbos-transact-ts.md` repeats the stale claim. | grep, this reading |
| Claim atomicity | CAS, then a separate `UPDATE work_leases … 'EXPIRED'`, then a separate `INSERT INTO work_leases` — three statements, no transaction | `workQueue.ts:662-723` |
| Fencing | heartbeat/complete/fail/release share `OWNED = id AND state='LEASED' AND worker_id AND lease_id AND lease_generation AND lease_expires_at > now` | `workQueue.ts:785-786` |
| Late result | `completeWork` requires `lease_expires_at > now`, so a result reported after expiry is refused **even when no other worker has reclaimed the item** (`classifyRejection` → `LEASE_EXPIRED`) | `workQueue.ts:883-906`, `:771-783` |
| Expiry recovery | Expired lease is claimable by predicate (no sweeper needed); `sweepExpiredLeases` only closes lease rows; `failExhaustedExpiredLeases` fails last-attempt lapses | `workQueue.ts:1179-1235` |
| Backoff | exponential 2 s → 5 min cap, no jitter | `workQueue.ts:128-132` |
| Default lease | 5 min | `workQueue.ts:120` |
| Next-stage handoff | the producer's write and the enqueue of the next stage are separate calls: `advancePacket(orchestrationId)` re-derives and enqueues later stages via `enqueueWork` (`server/services/research/packetRunner.ts:741-760`, `:1538`); no `.transaction(` in `workQueue.ts` or `packetRunner.ts` | grep |
| Consumer existence | an item is claimable by anyone holding the scopes; nothing at enqueue checks that a worker serving `work_type` exists | `workQueue.ts:357`, `:619-622` |
| Pool | app ceiling `BRAIN_DATABASE_POOL_SIZE` default 10, 2 carved to a control pool → workload 8 | `server/config.ts:81-91`; `server/db/adapters/postgres.ts:335-337` |
| Pooler mode | **Session mode** (REPORTED, production error text "max clients reached in session mode — pool_size: 15", 2026-09-20, quoted at `postgres.ts:949-962`; control-pool comment "Supabase's pooler runs in session mode", `postgres.ts:385-394`). Not re-measured. | REPORTED |
| Session state the adapter depends on | `SET statement_timeout`, `SET idle_in_transaction_session_timeout`, `SET client_connection_check_interval` once per connection (`postgres.ts:375-379`, control `:418-420`); `-c search_path=` startup option (`:326`). No named prepared statements (`name:`) in the adapter (grep). | FACT |
| Advisory locks | only transaction-scoped `pg_advisory_xact_lock` (`server/services/puzzle/expand.ts:145`, `server/repos/russellAuthority.ts:499`) | FACT |
| LISTEN/NOTIFY | none in `server/` (grep) | FACT |
| Test Postgres | native throwaway cluster, no Docker: `scripts/test-postgres.sh` (`npm run test:pg`); Docker daemon **unavailable** in this session (`docker info` failed; `/usr/bin/docker` present) | FACT |
| Cron | 12 GitHub cron workflows; measured delivery ≈10-20 % of due hourly runs (`../04-architecture/execution-substrate.md` §4). Brain already has one in-process clock that reads cadence from the last recorded run (`server/services/integrations/loop.ts:12-16`, `due()` `:54-57`) | FACT / REPORTED |

### Pooler compatibility answer (INFERENCE from the rows above + pgbouncer/Supabase docs in `additional.md`)

- **In session mode (current)**: LISTEN/NOTIFY works, but every listener pins one of the **15** shared pooler clients for
  its lifetime; session-level advisory locks also work but pin a backend while held. Both cost exactly the scarce resource.
- **In transaction mode (port 6543)**: LISTEN/NOTIFY does **not** work (graphile FAQ `worker:website/docs/faq.md:9-20`;
  pg-boss `pg-boss:docs/api/constructor.md:141`); session advisory locks do not work; Brain's `pg_advisory_xact_lock`
  calls **would** work. Brain's per-connection `SET …` statements would not reliably persist per session — pg-boss's own
  docs describe the leak hazard of `SET statement_timeout` behind a transaction pooler (`pg-boss:docs/dashboard.md:252-262`).
  Whether Supavisor honours the `-c search_path` startup option in transaction mode is UNKNOWN.
- Conclusion: any reference whose correctness or latency path needs LISTEN or session locks either costs a pooler slot
  now or stops working after a switch to transaction pooling. Polling-only designs are compatible with both.

## 2. Per reference

### 2.1 graphile/worker

- **Useful mechanism.** (a) Claim is one statement: CTE `select … for update skip locked limit N` + `update … set
  attempts = attempts+1, locked_by, locked_at … returning *` (`worker:src/sql/getJobs.ts:230-251`). (b) Jobs are added by a
  SQL function `add_job`/`add_jobs` that any caller can invoke inside its own transaction or trigger, so the job commits or
  rolls back with the producing write (`worker:sql/000020.sql:1-140`; trigger examples `worker:website/docs/sql-add-job.md:105-141`).
  (c) Workers only claim jobs whose `task_id = any($2)` they implement (`getJobs.ts:236`). (d) Cron: one guarded UPSERT
  per tick — `insert into _private_known_crontabs … on conflict do update set last_execution = excluded.last_execution
  where last_execution < excluded.last_execution` — **and the `add_job` in the same statement**, plus backfill from
  `last_execution` (`worker:src/cron.ts:135-175`, backfill `:45-75, 240-290`; `fill=` parse `worker:src/crontab.ts:69-89`).
- **Recovery / failure behaviour (FACT).** No heartbeat in the open-source package: a crashed worker's job stays locked
  until `locked_at < now() - interval '4 hours'` (`worker:src/sql/resetLockedAt.ts:20-28`); heartbeat-based crash recovery
  is the paid "Worker Pro" (`worker:website/docs/pro/recovery.md:7-12`). Completion is `delete … where id = $1` with **no
  owner/lock check** for jobs outside named queues (`worker:src/sql/completeJobs.ts:52-61`) — no fencing. Retry backoff
  `run_at = greatest(now(), run_at) + exp(least(attempts,10)) seconds` (`worker:src/sql/failJobs.ts:48`), no jitter.
- **Connection cost (FACT).** One dedicated client permanently in `LISTEN "jobs:insert"` (`worker:src/main.ts:536-555`) plus
  its pool; LISTEN is on by default with no polling-only option (`faq.md:9-20`).
- **Differences from Brain.** Graphile's claim is atomic and row-locked; Brain's is CAS without locks — both correct, Brain's
  is weaker under contention (INFERENCE). Brain fences every terminal write; graphile does not. Brain recovers a dead
  worker in ≤ 5 min; graphile OSS in 4 h. Graphile's `add_job`-in-caller-transaction is exactly what Brain's handoff lacks.
- **Compatibility.** Postgres-only (Brain local mode is SQLite — FACT CLAUDE.md §1); own schema and migrations outside
  Brain's two migration chains; plpgsql bodies are `$$`-quoted, which Brain's migration runner refuses (FACT, CLAUDE.md
  "Conventions"). LISTEN breaks under transaction pooling and costs a slot under session pooling.
- **Adoption feasibility.** Package: low (second queue, SQLite gap, 4-h recovery regression, LISTEN slot). Pattern: high.
- **Operational requirements.** Postgres ≥ 12-ish, one LISTEN connection per worker process, schema `graphile_worker`.
- **Limitations.** No fencing on complete; no heartbeat (OSS); task routing only by task name.
- **Disposition: adopt narrowly — the cron design only (`known_crontabs` guarded UPSERT + same-statement enqueue +
  backfill), ported into Brain's existing in-process clock; reject the package.** Reason: it answers a measured failure
  (cron 3-43 % delivery) with one row per schedule and no new connection; the queue itself is weaker than Brain's on
  fencing and recovery.

### 2.2 timgit/pg-boss

- **Useful mechanism.** (a) Fetch is one statement: `WITH next AS (SELECT … ORDER BY priority desc, created_on LIMIT n FOR
  UPDATE OF j SKIP LOCKED) UPDATE job SET state='active', started_on, heartbeat_on, retry_count = … RETURNING`
  (`pg-boss:src/plans.ts:2700-2925`, lock clause `:2753`, update `:2904-2922`). (b) **Attempt fence** — complete/fail/touch
  match `state='active' AND id:retry_count = ANY($n)` because "a worker whose claim lapsed … keeps running its handler"
  (`plans.ts:2927-2948`; complete `:2982-2996`; heartbeat `touchJobs` `:3531-3544`) — the same idea as Brain's
  `lease_generation`. (c) Expiry: `failJobsByTimeout` / `failJobsByHeartbeat` (`heartbeat_on + heartbeat_seconds < now`)
  run in batches under `pg_advisory_xact_lock` (`plans.ts:3494-3529`, lock `:5233-5246`). (d) `send/insert/fetch/complete`
  accept a `db` option to run inside the caller's transaction (`pg-boss:docs/api/adapters.md:1-8`), and a transactional
  worker commits handler writes with completion (`adapters.md:6`). (e) Sending to a queue that does not exist throws
  `QUEUE_NOT_FOUND` (`pg-boss:src/manager.ts:1268, 1318`). (f) Cron with a durable "latest occurrence sent" moved in the
  sending statement and a `missed` policy `skip|once` (`pg-boss:docs/api/scheduling.md:21`; `src/plans.ts:100-103`;
  `src/timekeeper.ts:426-446`).
- **Late result (FACT).** The fenced complete has no expiry-time predicate, so a lapsed-but-unreclaimed attempt can still
  complete until the supervisor has moved it out of `active` (`plans.ts:2982-2996` vs `:3501-3511`). Brain refuses it at
  expiry (`workQueue.ts:785-786`). INFERENCE: pg-boss's ordering — accept the late result unless superseded — is the
  rule that would have kept F-167-style "research lost to lease expiry" output (`../02-failures/mechanism-groups.md:78-82`,
  cause UNKNOWN), if that was the path.
- **Connection cost (FACT).** Own pool `max` default 10 (`pg-boss:docs/api/constructor.md:53-57`; `src/db.ts:80`) unless a
  `db` adapter is supplied (`constructor.md:69-75`, shares the caller's pool); LISTEN optional, default **false**, needs a
  session-pinned client and is unavailable under transaction pooling, falling back to polling
  (`src/types.ts:620-628`; `src/notifier.ts:16`). Advisory locks are transaction-scoped (compatible with both pooler modes).
  Supervisor/maintenance/cron monitors poll by default (`supervise`, `schedule` default true, `constructor.md:163-173`).
- **Differences from Brain.** pg-boss is a superset at the queue layer (SKIP LOCKED, fence, DLQ, redrive, cron, queue
  existence). It has no authenticated-principal ownership (Brain's `worker_id` from the principal, §17/§19), no remote
  MCP claim, no scope model, no SQLite backend (backends: Postgres, CockroachDB, Citus, PGlite — `README.md`, `src/types.ts:147`).
- **Adoption feasibility.** Medium-low: a second queue and schema beside 43 existing mechanisms (`execution-substrate.md` §8)
  on the saturated DB; its default supervisor polling adds steady load. Using `db` = Brain's pool avoids new connections
  but not new queries.
- **Disposition: reference only.** Reason: the transferable parts (late-result rule ordered by supersession rather than
  clock; producer-side refusal of an unknown destination; `missed: once` cron) are small changes in Brain's own owners;
  the package would add a second scheduler on the bottleneck database, the reason §129 already recorded for DBOS.

### 2.3 taskforcesh/bullmq (Redis)

- **Useful mechanism (FACT).** Stalled-job recovery in one Lua script: if `stalled-check` key absent, set it with PX
  (one checker per interval), move every job in the `stalled` set whose `:lock` key is gone back to `wait`, increment
  `stc`, mark `defa` "job stalled more than allowable limit" when `stc > maxStalledJobCount`, then re-mark every active job
  as potentially stalled for the next pass (`bullmq:src/commands/moveStalledJobsToWait-9.lua:44-122`). Workers renew locks;
  defaults `lockDuration 30000`, `stalledInterval 30000`, `maxStalledCount 1` (`bullmq:src/classes/worker.ts:300-315`).
  Finishing requires the lock token: `-6` token mismatch, `-2` lock missing (`src/commands/includes/removeLock.lua:1-19`,
  `moveToFinished-14.lua:93-97`) — a late result after lock loss is refused, as in Brain.
- **Compatibility.** Requires Redis; Brain has none (FACT: no Redis in `execution-substrate.md` §1 topology). New
  infrastructure and spend (CLAUDE.md invariants 18, 38).
- **Differences.** Two-phase mark-then-sweep stall detection vs Brain's "expired lease is claimable" predicate; Brain's is
  simpler and needs no sweeper. BullMQ's `maxStalledCount` = Brain's `max_attempts` on involuntary redelivery
  (`workQueue.ts:640-660`).
- **Disposition: reject** (reference for the stall-count idea only). Reason: new datastore; no failure Brain has that its
  Postgres queue cannot already express.

### 2.4 dubzzz/fast-check — model-based testing

- **Useful mechanism (FACT).** `fc.commands(arbs, {maxCommands, replayPath})` generates command sequences
  (`fast-check:packages/fast-check/src/arbitrary/commands.ts:48-51`); `modelRun`/`asyncModelRun` run each command's
  `check(model)` then `run(model, real)` against a simplified model and the real system, throwing on divergence
  (`src/check/model/ModelRunner.ts:26-130`); `scheduledModelRun` interleaves async commands under `fc.scheduler()` so
  promise orderings are explored and shrunk (`ModelRunner.ts:144-158`). Failing sequences shrink and replay via `replayPath`.
- **Fit to Brain's failures (INFERENCE).** The queue is a small state machine (QUEUED/LEASED/SUCCEEDED/FAILED/CANCELLED ×
  generation × expiry). A model with commands enqueue / claim(worker) / heartbeat / advanceClock / complete(stale or
  current proof) / fail / release / expire-sweep, run through `asyncModelRun` against `server/repos/workQueue.ts` on SQLite
  **and** on the `test:pg` cluster, checks: no completion under a stale generation; no item LEASED with no open
  `work_leases` row (the three-statement claim, §1); every item reaches a terminal or claimable state; and — run on both
  backends with the same seed — identical end states (a differential test aimed at "passes on SQLite, fails on Postgres").
  It is also the cheapest way to try to reproduce F-167, whose path is "not reproduced" (`../02-failures/chronology-2026-11.md:77`).
- **Compatibility.** Pure TS, MIT, dev dependency, runs under vitest; no service; no production DB load.
- **Limitations.** Tests the model you write; real-time races across processes need the scheduler or real concurrency;
  Postgres runs cost CI time (one impacted test, not the full suite — CLAUDE.md rule 3).
- **Disposition: adopt narrowly** — one model-based test file for `workQueue.ts` (and later `bins.ts`), dev-only. Reason:
  zero production cost, targets the queue's state transitions and the dialect gap directly.

### 2.5 testcontainers/testcontainers-node — PostgreSqlContainer

- **Useful mechanism (FACT).** `PostgreSqlContainer` = `GenericContainer` with port 5432, wait for health-check
  (`pg_isready`, 250 ms interval) and listening ports, 120 s startup timeout, env `POSTGRES_DB/USER/PASSWORD`
  (`testcontainers-node:packages/modules/postgresql/src/postgresql-container.ts:34-139`); snapshot/restore of a migrated
  template database (`:143-199`); a ToxiProxy module (`packages/modules/toxiproxy/src/toxiproxy-container.ts:19-84`).
- **Compatibility (FACT).** Requires a Docker daemon. Unavailable in this session (`docker info` failed); Brain
  deliberately runs a native throwaway cluster so unattended sessions need no privileged command
  (`scripts/test-postgres.sh:1-45`, rationale `:22`).
- **Differences.** Brain's harness already gives the same thing (a disposable Postgres per run) without Docker. The one
  idea worth copying is *template snapshot* — migrate once, `CREATE DATABASE … TEMPLATE` per test — to cut migration time.
- **Disposition: reject.** Reason: duplicates `test-postgres.sh` and adds a Docker dependency Brain's sessions lack; does
  not touch the SQLite/Postgres gap (that is a coverage question, not a container question).

### 2.6 Shopify/toxiproxy — network fault injection

- **Useful mechanism (FACT).** TCP proxy with toxics: `timeout` drops all data and closes after N ms, or never closes when
  0 (`toxiproxy:toxics/timeout.go:5-45`); `reset_peer` closes with SO_LINGER 0 → RST (`toxics/reset_peer.go:8-34`);
  `latency` ± jitter (`toxics/latency.go:8-40`); also bandwidth, slicer, limit_data, slow_close, packet_loss (`toxics/`).
- **Fit (INFERENCE).** `timeout` with 0 reproduces the production 2026-11-02 incident in Brain's own comment — "the pooler
  dropped connections silently, a workload query on one waited on TCP keepalive" (`postgres.ts:346-352`) — and the
  invariant-26 case (commit sent, acknowledgement lost → outcome UNKNOWN). `reset_peer` between a CAS and the
  `work_leases` insert exercises the non-transactional claim (§1).
- **Compatibility.** Go server binary (or Docker); MIT; would sit between the `test:pg` cluster and the test process.
  Not installable here without downloading a binary (not done).
- **Limitations.** Faults only at TCP level; it cannot model the pooler's client limit (that is a count, not a toxic).
- **Disposition: reference only** (candidate for one later CI test). Reason: valuable for reproducing connection-loss
  defects but adds a binary to CI; fast-check plus a closed connection in-process covers most of the same states first.

### 2.7 DBOS and Temporal (brief; from existing notes, not re-read)

- DBOS: in-process durable workflows checkpointed in Postgres, `SKIP LOCKED` queues, deterministic per-tick IDs with
  backfill (`dbos-transact-ts.md`). Own pool competes with Brain's 10 against 15 pooler clients (INFERENCE there).
  **Reject the library; its cron-ID idea is the same as graphile's.** Already declined in §129
  (`docs/ARCHITECTURE-RECORD.md:17999-18016`).
- Temporal: server cluster or paid cloud; workers must be long-polling SDK processes, Brain's are MCP sessions
  (`temporal.md`). **Reject** — infrastructure + spend; §129.

## 3. Side-by-side (FACT from §§1-2 unless marked)

| | Brain | graphile-worker | pg-boss | BullMQ | DBOS |
|---|---|---|---|---|---|
| Claim | CAS on generation, no row lock, 3 statements | 1 stmt, SKIP LOCKED | 1 stmt, SKIP LOCKED | Lua atomic | 1 stmt, SKIP LOCKED / NOWAIT |
| Fenced terminal write | yes (generation + principal + expiry) | **no** (delete by id) | yes (id:retry_count) | yes (lock token) | workflow id |
| Late result after expiry, not reclaimed | refused | accepted | accepted until supervisor expires it | refused (lock gone) | n/a (replay) |
| Crash recovery latency | lease (5 min default) | 4 h (OSS) | heartbeat / expiry, supervisor | stalledInterval 30 s | on executor restart |
| Enqueue in producer's transaction | not used | yes (`add_job` SQL fn) | yes (`db` option) | n/a | step checkpoint |
| Unknown destination | silently waits | waits (task not served) | throws QUEUE_NOT_FOUND | waits | n/a |
| Cron missed-tick | GitHub cron (≈10-20 %) + one in-process clock | guarded UPSERT + backfill | latest-occurrence + `missed: once` | repeatable jobs | deterministic id + backfill |
| Extra connections | 0 | +1 LISTEN per process + pool | 0 with `db`, +1 if LISTEN | Redis | own pool |
| Works through transaction pooler | INFERENCE: needs SET handling | no (LISTEN) | yes, polling | n/a | UNKNOWN |
| SQLite | yes | no | no (PGlite) | no | no |

## 4. Recommendation: the one reference that removes a demonstrated failure with the least new load

**graphile-worker's cron design (`worker:src/cron.ts:135-175` + backfill `:240-290`), ported — not the package — into
Brain's existing in-process clock (`server/services/integrations/loop.ts`), adopted narrowly.**

- **Demonstrated failure it removes (FACT):** GitHub cron delivered roughly 10-20 % of due hourly runs over 48 h and since
  late October (`../04-architecture/execution-substrate.md` §4); `engineering-watch` fired 0 of ~16.
- **Why it removes it (INFERENCE):** the schedule becomes a row Brain owns; the tick that claims an occurrence and the
  work it enqueues commit in **one statement** guarded by `last_execution < excluded.last_execution` (no duplicate, no
  lost tick across restarts), and missed occurrences are backfilled from `last_execution` on the next wake — the process
  is on an always-on machine (`fly.toml` `min_machines_running = 1`, execution-substrate §1), restarts included.
- **Load (INFERENCE):** one small row per schedule; one indexed read + one UPSERT per occurrence; no new connection, no
  LISTEN, no new queue. It *reduces* pooler pressure: every GitHub cron run that `flyctl ssh`es into the machine opens its
  own operator-script client against the 15-slot pooler (execution-substrate §6: "1 client each", ~20 workflows).
- **Consistent with Brain's rules (FACT):** extends an existing owner (CLAUDE.md engineering rule 6; `integrations/loop.ts`
  already reads cadence "from the last recorded run", `:12-16`); single-statement guard (§19); no new mechanism.
- **What it does not fix:** workflows whose job is to act from outside the machine (e.g. healing `northline-cheap`,
  `production-guard` comparing GitHub with production) cannot move in-process — which of the 12 are movable is UNKNOWN
  until each is read. Handoff loss, unknown-consumer routing and F-167 are untouched; for those, the next step with zero
  production load is the fast-check model-based test (§2.4), and the next design references are graphile's
  `add_job`-in-transaction and pg-boss's supersession-ordered late result (§§2.1, 2.2).
