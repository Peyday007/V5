# Database contention, saturation and connection budget

HEAD: `b2cec43` (2026-12-03T07:02Z). Labels per `../CONVENTIONS.md`.

Scope:
- every recorded database saturation, pooler or connection incident;
- connection-budget arithmetic;
- the lanes that contend;
- the mitigations, and whether each held.

No production or database reading was taken for this file. Every production figure is REPORTED from the cited document or commit.

---

## 1. Topology

| component | value | label / source |
|---|---|---|
| Database | Supabase Postgres, also backing Supabase Storage (`storage.search`) and PostgREST | REPORTED `docs/DATABASE-BOTTLENECK-2026-10-16.md:56-63,97-103` |
| Compute tier | Nano (455 MB) until 2026-10-16 20:28Z, then **Small** (2 GB). Current tier UNKNOWN. | REPORTED same file `:58,120-135` |
| Access path | Supabase **session-mode pooler**: every connection is a pooler client for its whole life | REPORTED `server/db/infra.ts:548-553`; `server/db/adapters/postgres.ts:949-962` |
| Pooler client limit | **15** (`max clients are limited to pool_size: 15`), measured 2026-09-20; not re-measured since the resize | REPORTED `postgres.ts:949-962`; `.github/workflows/logs.yml:128-138` |
| `max_connections` | 60 (57 usable) on 2026-09-20, Nano/Micro era; current value UNKNOWN | REPORTED `postgres.ts:950-952` |
| Server-side bounds | `statement_timeout` 2 min, `idle_in_transaction_session_timeout` 2 min, `client_connection_check_interval` 10 s | REPORTED §61 (`docs/ARCHITECTURE-RECORD.md:12815ff`) |

---

## 2. Configured pool sizes in code (FACT, `b2cec43`)

| setting | value | where |
|---|---|---|
| App pool ceiling `BRAIN_DATABASE_POOL_SIZE` | default **10**, allowed 1–100. The production value is a Fly secret and is UNKNOWN. INFERENCE: it is the default, because liveness readings report "8/8 checked out" (`fly.toml:142-145`), which equals 10 − 2. | `server/config.ts:81-91` |
| Control-plane carve-out | 2 (`BRAIN_DATABASE_CONTROL_POOL_SIZE`), only when the ceiling ≥ 4; carved *out of* the ceiling | `server/db/infra.ts:206-218`; `postgres.ts:337-338` |
| Workload pool | ceiling − control = **8** | `postgres.ts:338` |
| Checkout timeout | 10 s (`BRAIN_DATABASE_CONNECT_TIMEOUT_MS`, 1–600 s) | `server/config.ts:111-121` |
| Operator scripts via `flyctl ssh console` | `BRAIN_DATABASE_POOL_SIZE=1` at about 20 workflow call sites; some use a 60–120 s connect timeout | e.g. `.github/workflows/admin.yml:164`, `connection-report.yml:51`, `planning-eval.yml:95` |
| Hosted verifier (Deploy) | pool **2** | REPORTED `server/config.ts:101-105` |
| Free-lane database budget | `SLOTS_PER_DB_CONNECTION = 3` × workload max (8) = **24 slots across all models**. A free model gets `floor(24 / models)`; the GPU slot gets the remainder. | `server/services/freeLane/capacity.ts:705-733` |
| Pressure (§63) | Enter SHEDDING at p90 ≥ 10 s, or ≥ 3 overload failures in 2 min, or ≥ 10 s of event-loop stall. Leave after 5 min with p90 < 2 s. Needs ≥ 20 samples. | `server/db/pressure.ts:40-75` |
| Free-lane saturation | "saturated" (halve) on a felt failure, or on a queue that cost ≥ 1 s (or any workload wait ≥ 5 s). "Contended" (hold) on a measured wait ≥ 250 ms (since `37ba7ec`). | `freeLane/capacity.ts:452-480`; commit `37ba7ec` |

---

## 3. Connection-budget arithmetic

All rows are INFERENCE from the figures above, unless marked otherwise.

**Pooler clients against the limit of 15:**

| scenario | app | verifier | operator scripts | total | margin |
|---|---|---|---|---|---|
| Steady state, app pool full | 10 | 0 | 0 | 10 | 5 |
| During a Deploy's hosted verification | 10 | 2 | 0 | 12 | 3 |
| Deploy plus three concurrent ssh workflows (e.g. hourly `integrations`, `launch`, `neighbor-card` all at :07–:17) | 10 | 2 | 3 | 15 | **0** |
| Same, with any pre-2026-09-21 script still opening 2 | 10 | 2 | 6 | 18 | refused (`EMAXCONNSESSION`) |

- 40 of 49 workflows `flyctl ssh` into the production machine (FACT).
- 9 of those run on cron or `workflow_run`: `agentrx`, `cheap-lane`, `engineering-cycle`, `evolution-eval`, `expansion-outreach`, `factory-release`, `integrations`, `launch`, `neighbor-card`, plus `goals` on `workflow_run`.
- Supabase Storage, PostgREST and Supabase's own exporter connect to Postgres directly. Whether they share the 15 pooler clients is UNKNOWN. They do count against `max_connections`.

**Inside the app's 8 workload connections:**

| contender | demand shape | source |
|---|---|---|
| Worker HTTP/MCP traffic | Check-in, claim, heartbeat, submit from up to 12 routines, 2 free-lane workers' slots and Hermes. Never deferred under §63. | §63 "What is never deferred" |
| Free-lane slots | Up to 24 slots (budget) across free model(s) and the GPU slot. Slots hold connections only during DB calls. REPORTED 12-03: 24 running against a capacity of 12. | `capacity.ts:705`; `REPORT-surge-2026-12-03T0400Z.md:27` |
| Dispatcher tick, every 10 s | Fleet snapshot, re-arm, routing, intents (pages of up to 500 bins) | `dispatch/loop.ts:171,1394` |
| Russell tick, every 30 s | 57 passes, 20 deferrable | `russell/loop.ts:1039` |
| Goal pass | `continuePlanning` for about 60 goals every 5 min. REPORTED 11-30: 70k + 70k + 48k per-opening statements in 45 min. | `docs/RESEARCH-ROUTING-AND-RUNPOD-2026-11-30.md:55-63` |
| Factory remote loop, every 20 s | Campaign ticks under a row lease | `factory/remoteLoop.ts:3042` |
| Connect loop (5 s), integrations (5 min), knowledge loop | small | §2 of `execution-substrate.md` |
| Effect transactions | Hold a connection while they recompute. REPORTED 10-16: 525 transactions, 1,265 s total, max 120 s. Kept by design. | `DATABASE-BOTTLENECK-2026-10-16.md:112-115` |
| Boot work after each restart | Redrive, recompute-all, self-model scan (~600–1,000 row writes), readiness backfill. Two restarts per released Deploy. | `server/index.ts:830-1040`; `deploy.yml:821` |

**Ratio.** Up to 24 lane slots, 2 loops with per-tick fan-out, and unbounded worker HTTP traffic share 8 connections.

- The lane's 3:1 slot-to-connection ratio assumes a slot spends most of its time waiting on HTTP to a model (§86).
- That assumption fails whenever a slot's DB step is slow, for example audit-brief assembly. On 11-05 that produced 593 waiters.

---

## 4. Every recorded saturation, pooler or connection incident

| # | when (UTC) | reading | binding resource | cause (as recorded) | source |
|---|---|---|---|---|---|
| 1 | 2026-08-29 | Hosted verification starved the app of connections | pooler | Verifier pool beside the app | REPORTED commit `c790220` |
| 2 | 2026-09-11 | Operator CLI beside the server takes 2 connections | pooler | Scripts' pool size | REPORTED commit `5c6ef29` |
| 3 | 2026-09-17 | Cash page failed: `EMAXCONNSESSION … pool_size: 15` at 52 ideas | pooler (15) | Per-round fan-out | REPORTED `server/services/cash/roadmap.ts:370-385` |
| 4 | 2026-09-20 | Banner "10 of 57 usable" while the pooler refused at 15. Two operator reads died "connection timeout" at 09:38:59Z. Hosted verification hung 95 min; Deploys 265/277 had 380/383 callers queued on a ceiling of 2. | pooler (15) | App + scripts + verifier | REPORTED `postgres.ts:949-962`; `server/db/database.ts:166-195`; `server/config.ts:96-105` |
| 5 | 2026-09-24 | A pool timeout inside an OAuth request crashed the process mid-deploy (unhandled rejection), followed by a Storage 544 | app pool | Missing catch, plus a slow DB | REPORTED `server/index.ts:1043-1050` |
| 6 | 2026-09-27 | App held 10 of 15 pooler clients; tick lock on `factory_campaigns`; every other reader failed from 07:01Z; fixed only by redeploy | pooler + lock | UNKNOWN lock holder | REPORTED `docs/incidents/2026-09-27-factory-tick-lock.md` |
| 7 | 2026-09-27 07:27Z | Airyn's refresh response lost "during pool contention" → connector dead | app pool | Contention plus non-atomic rotation | REPORTED `docs/incidents/2026-09-27-airyn-connector-refresh.md:5-12` |
| 8 | 2026-10-12 | `bins` 1.48 B seq-scanned rows; lineage query 280k calls / 9,690 s. Later, single-row updates up to 207 s with 3 active connections. Report could not get a pooler connection in 10 s (20:29Z). | server + host | Brain waste, plus an UNKNOWN starved host | REPORTED §61 |
| 9 | 2026-10-12 | Boot migration index build hit `statement_timeout` → 503 until a quiet minute | server | Index on a write-hot table | REPORTED §61 |
| 10 | 2026-10-13 → 10-16 | Stalls in each release's verification; `LWLock:WALWrite`, `IO:DataFileRead`; Storage 544; metrics endpoint 504 | host IO / RAM | Nano: 455 MB, iowait 26.6% | REPORTED `docs/DATABASE-BOTTLENECK-2026-10-16.md` |
| 11 | 2026-10-14 | SHEDDING persisted on ordinary pooler connection loss (p90 68 ms) | detector | Lost connection counted as overload | REPORTED `server/db/pressure.ts:60-66` (`d5fce97`) |
| 12 | 2026-10-15 | Auth p95 15 s, max 40 s; sessions timed out at 30 s on connector open | server/host | Pre-resize host | REPORTED §64 |
| 13 | 2026-11-04 → 11-05 | "593 callers waiting" on 8 connections (11:29Z); "1,029 callers waiting" (22:13Z); audits threw | app workload pool (8) | Three models' slots without a pool bound | REPORTED §88 `ARCHITECTURE-RECORD.md:14475-14490`; commit `c288084` |
| 14 | 2026-11-12 | p90 under the bound while the process stalled 2–12 s (GC a fifth of CPU) | app event loop | Heap | REPORTED `pressure.ts:47-56` (Deploy 43170557687) |
| 15 | 2026-11-14 17:39Z | Pool 8/8, "Query read timeout", health-check flaps; "the database itself sat idle" | app event loop → pool | 2 GB machine, ~1 GB heap | REPORTED `fly.toml:139-149` |
| 16 | 2026-11-24 | admin `free-lane show` failed on a statement timeout (run 45321762270) | server | UNKNOWN | REPORTED `docs/audits/2026-11-24-gpu-capacity.md:11` |
| 17 | 2026-11-26 | Lane halved "saturated" 253×/24 h with workload checkout p95 0 ms | detector | Momentary waiter read as saturation | REPORTED commit `a38fe9b`; `capacity.ts:452-462` |
| 18 | 2026-11-30 02:08–02:53Z | About 2,700 s of pool wait in 45 min from per-opening reads; 4,551 items waiting with the lane held | app workload pool | N+1 reads in planning continuation | REPORTED `RESEARCH-ROUTING-AND-RUNPOD-2026-11-30.md:51-69` |
| 19 | 2026-11-30 07:10–07:40Z | After the fix, the lane was still held: 12 halvings; "contended" just after the restart | UNKNOWN | "next cause … not assumed" | REPORTED same file `:177-190` |
| 20 | 2026-12-01 | Lane shrank on "saturated" > 1,000 times; goals NOT_DERIVED "too busy"; `nextLaunchable` 162 s, research-slot read 237 s; pool exhaustion classed as BROKEN_SOFTWARE until `49619b3` | app pool + slow reads | Launch read cost; recovery shed | REPORTED `execution-reliability/WORK-RECORD.md:39-47`; commit `49619b3` |
| 21 | 2026-12-02 09:4xZ | FREE_LANE 5,355 waiting, 10 running against 5 slots, "Brain database saturated" | detector verdict | UNKNOWN | REPORTED `autonomous-engineering/INFRASTRUCTURE.md:22` |
| 22 | 2026-12-03 04:12–04:21Z | Free lane "saturated" with 5,576 waiting; GPU slot target 16 held "database connections contended". Pool depth not read. | UNKNOWN | UNKNOWN | REPORTED `REPORT-surge-2026-12-03T0400Z.md:16,27,36,42-44` |
| 23 | 2026-12-03 01:18Z | Contention fired on any waiter queued 0 ms → a ratchet that "only shrank or stood still with thousands waiting" | detector | Controller logic | FACT commit `37ba7ec` (message) |

Counts (FACT, from the table): 23 recorded incidents in 96 days (2026-08-29 → 12-03).

By binding resource (INFERENCE from the column):

| binding resource | count |
|---|---|
| Pooler client limit | 6 |
| Database host / server | 6 |
| App workload pool | 3 |
| App event loop / memory | 3 |
| Brain's own detector misreading | 4 |
| UNKNOWN | 3 |

---

## 5. Mitigations, and whether they held

| mitigation | introduced | what it does | held? | evidence |
|---|---|---|---|---|
| Operator scripts take 1 pooler client | 2026-09-21 (`334f935`, `062a87f`, `b822416`) | Fewer clients beside the app | **Partly.** Later EMAXCONNSESSION recorded in `manufacturing.yml:104-108` and `closeout-report.yml:236-238` for call sites that lacked it. No recorded EMAXCONNSESSION after the call-site fix was found; absence is UNKNOWN, not zero. | REPORTED |
| Pooler-aware hints and headroom banner | 2026-09-20 → 09-21 | Diagnosis only | n/a (diagnostic) | FACT `database.ts:166-195`; `postgres.ts:940-1008` |
| Control-plane carve-out (2 of 10) | 2026-10-05 (`1eda88b`) | Auth/check-in never queues behind workload | Held as a design. But it is the 2-connection pool whose single waiter triggered false saturation (incident 17). | FACT; REPORTED `a38fe9b` |
| Server statement / idle-in-transaction timeouts | 2026-10-12 | Bound runaway statements | Held (no later lock-for-hours incident found). UNKNOWN whether incident 6's mechanism was removed. | REPORTED §61 |
| Waste removal (lineage throttle; indexes 115/106; #210/#211/#212/#214; #531, #538, #544, #563; `e1dead1`, `2e22432`, `e8a4e52`, `d5cbacf`; batched opening reads #1397) | 2026-10-12 → 11-30 | Fewer or cheaper statements | Each removed its measured statement. **Did not keep the lanes un-held**: incidents 19–22 follow the last of them. | REPORTED |
| Supabase resize Nano → Small | 2026-10-16 (owner) | Host RAM/IO | **Held for that load.** iowait 0.3%, check-in p95 ≤ 1 s, SHEDDING absent (2 h 07 m window). No later host-metric reading found. Current host health UNKNOWN. | REPORTED `DATABASE-BOTTLENECK-2026-10-16.md:120-139` |
| §63 shedding of optional Russell passes | 2026-10-14 (`799ce03`) | Defers 20 passes under pressure | **Over-shed, then repeatedly narrowed.** Goal-plans throttled rather than shed (11-14, `55a1620`); research funnel throttled, never shed (#1422, 11-30); judge sweep runs while shedding (#1463, 12-01); ≤ 3 continuations per throttled pass (§129, 12-01). The pressure gate stopped counting the profiler (`08cba93`, 11-17) and tests' stalls (`7781463`, 11-12). | FACT commits; REPORTED §129 |
| Free-lane slot share (3 per connection) | 2026-11-05 (#524) | Bounds the lane to the pool | Held as a bound. It also **capped the H200 at 12 of 128 sequences** (11-19); relaxed for the GPU by `poolShare` (§121, 11-24). | REPORTED `docs/audits/2026-11-24-gpu-capacity.md:46-49` |
| Saturation needs a costly wait | 2026-11-26 (`a38fe9b`) | Stops false halving | **Not sufficient.** Halvings > 1,000 on 12-01; "saturated" on 12-02 and 12-03. | REPORTED |
| Contention needs a measured wait; startup hold does not persist | 2026-12-03 01:18Z (`37ba7ec`) | Stops the hold ratchet; keeps learned targets across restarts | UNVERIFIED (no production reading after release). The 04:12Z reading still shows "saturated". Whether 04:12 was on a release containing `37ba7ec` is UNKNOWN. | FACT commit; REPORTED |
| Event-loop and CPU signals in pressure | 2026-11-12 → 11-17 | Treat app stalls as pressure | Held as a signal. Root load is reduced by machine upgrades (2 → 4 → 8 GB, dedicated vCPU). | REPORTED `pressure.ts:47-56`; `fly.toml` |
| Boot grace (10 min) and staggered boot work | 2026-11-14 (`b477501`) | Keeps restart load out of the verification window | Held as designed. Its cost scales with restart count: two restarts per released Deploy, 21–35 releases a day (FACT gh, 11-30 → 12-02). | INFERENCE |
| §129 statement-level repairs | 2026-12-01 (#1479) | Page-before-filter fix, watermark, launch read | REPORTED: execution-check readings improved; lanes still held 12-02/03. | `execution-reliability/WORK-RECORD.md` |

---

## 6. Assessment (INFERENCE; each point names what it rests on)

1. **There is no current measurement of where the contention is.**
   - Rests on: the latest report says "Wait times and pool depth were not captured" (`REPORT-surge…:36`).
   - Rests on: the last host-metric reading is from 2026-10-16.
   - The current state of the database is known only through the free-lane controller's verdict strings.
   - That controller has been miscalibrated three times: incidents 17 and 23, plus §86's single-waiter rule.
2. **Two of the four "held" categories are policy bounds, not capacity.**
   - The slot share and the shedding move load in time or cap it; they do not add throughput.
   - With 5,576 items waiting, the system's output is bounded by 8 workload connections.
   - Rests on: §3, and the incidents at 11-05, 11-19 and 12-03.
3. **The pooler limit of 15 is a single shared budget for production serving, release verification and every operator workflow.**
   - Raising the app pool cannot help (`database.ts:189-195`).
   - Moving verification and readers off the production pooler has not been done.
   - Rests on: §3.
4. **Release cadence is a contention source.**
   - Every released commit costs two cold starts: boot redrive, recompute, self-model scan, readiness backfill.
   - Each cold start also costs a 10-minute halved lane.
   - Rests on: `deploy.yml:821`; `fly.toml:157-165`; `docs/audits/2026-11-24-gpu-capacity.md:75`.
5. **Not established:**
   - whether the database server (as opposed to Brain's pool and event loop) is saturated at HEAD;
   - the current Supabase tier;
   - the current pooler limit;
   - the production `BRAIN_DATABASE_POOL_SIZE`.
   - All four are UNKNOWN and are the first readings any experiment in `10-experiments/` needs.
