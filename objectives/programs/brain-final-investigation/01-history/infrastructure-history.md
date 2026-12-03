# Infrastructure history — execution substrate failures and corrections

Dated chronology of infrastructure incidents and corrections, grouped by subsystem and by mechanism.
HEAD: `b2cec43` (2026-12-03T07:02Z). Labels per `../CONVENTIONS.md`. Most entries are **REPORTED**: they come from
documents, commit messages and work records written by the sessions that made the correction, and they have not been
re-verified against production here. Git commit dates are FACT. `gh` readings are FACT, taken 2026-12-03 ~07:05Z.

**Classification key** (last column of each table):
- **CORRECTED** — corrected, with later evidence that it did not recur.
- **SUPPRESSED** — the symptom is hidden or contained; the cause remains.
- **FALSE-RESOLVED** — declared resolved, later shown not to be.
- **CHANGED** — the manifestation changed, and the mechanism recurs in another form.
- **CAUSE-UNKNOWN** — the cause was never established.
- **OPEN** — not corrected.
- **UNVERIFIED** — a correction exists but has no production evidence.

Architecture context: `../04-architecture/execution-substrate.md`. Database detail:
`../04-architecture/database-contention.md`.

---

## A. Database (Supabase Postgres, pooler, contention)

This section is a summary. Full figures are in `database-contention.md`.

**Intended operation.**
- One Brain process holds a pool of 10 connections: 8 for workload, 2 for control.
- Operator scripts each take one pooler client.
- Load is measured (§61), optional work is shed under pressure (§63), and the free lane is sized to the pool (§86).

| date (UTC) | observable failure | evidence | immediate cause | underlying cause | correction | verification | class |
|---|---|---|---|---|---|---|---|
| 2026-09-20 | Operator reads refused `EMAXCONNSESSION … pool_size: 15`; hosted verification hung 95 min | REPORTED `server/db/adapters/postgres.ts:949-962`; commits `353e0ae`, `5c6ef29` | App (10) + operator scripts (2 each) + verifier exceeded the pooler's 15 session clients | The binding limit (15) is not readable from inside; boot banner showed "57 usable" | Operator scripts use 1 client (`334f935`, `062a87f`, 09-21); hint text; Cash roadmap fan-out bounded to 4 (`dc74b5f`, 09-17) | REPORTED: later workflow comments still cite `EMAXCONNSESSION` (`manufacturing.yml:104-108`, `closeout-report.yml:236-238`) | CHANGED: recurs whenever app plus concurrent readers exceed 15 |
| 2026-09-27 | Pool 10/10, `factory_campaigns` row lock, every operator read failed from 07:01Z, Factory frozen after 06:50Z | REPORTED `docs/incidents/2026-09-27-factory-tick-lock.md` | Campaign tick held a transaction or lock | Lock holder never identified (no connection available to read `pg_locks`) | Redeploy of the same SHA (Deploy 367); two structural repairs "owed" | none recorded | CAUSE-UNKNOWN; SUPPRESSED by restart |
| 2026-10-12 | Check-in p95 274 s, auth p95 15 s; single-row updates up to 207 s with 3 active connections | REPORTED §61 (`docs/ARCHITECTURE-RECORD.md:12815-12914`) | `bins` sequential scans (1.48 B rows); lineage recovery 280,205 calls | Mix of Brain waste and a starved host | Lineage recovery throttled to 15 min; 3 indexes (mig 115/106); server timeouts | 20:37Z reading: bins seq scans dropped. Recovery at 00:43Z cause "not established" | Partly CORRECTED (waste); CAUSE-UNKNOWN (stall) |
| 2026-10-12 | Boot migration 115/106 timed out building an index on `identity_events`; production served 503 until a quiet minute | REPORTED §61 | Index build on a write-hot table during boot | The cure was applied in a condition other than the one it was measured in | Rule: no boot index on large tables | — | INDUCED FAILURE (the correction caused an outage) |
| 2026-10-13 → 10-16 | Stalls during every release's hosted verification: `INSERT bin_events` 101 s; Storage `544 DatabaseTimeout` | REPORTED `docs/DATABASE-BOTTLENECK-2026-10-16.md:33-46` | Host IO exhaustion | Supabase **Nano** (455 MB RAM, 26.6% iowait, 3.75 TB root-disk reads) | Owner resized to **Small** 10-16 20:28Z; Brain wastes removed #210, #211, #212, #214 | REPORTED: iowait 0.3%, check-in p95 0.6–1.0 s, Deploy 38968867822 passed 261/261 + 280/280 | CORRECTED (for that load level) |
| 2026-11-04/05 | "593 callers waiting" on 8 connections; audits threw; 22:13Z "1,029 callers waiting" | REPORTED §88 (`ARCHITECTURE-RECORD.md:14460-14510`); commit `c288084` | Three models' free-lane slots far above 8 connections; halving undone by doubling 30 s later | Free-lane concurrency not tied to the pool | `SLOTS_PER_DB_CONNECTION = 3` share (#524) | — | CHANGED (see 11-26, 12-01) |
| 2026-11-14 | Pool 8/8, "Query read timeout", health-check flaps; the database itself idle | REPORTED `fly.toml:142-149` | GC on a ~1 GB heap froze the event loop 10–58 s | Machine memory too small (2 GB) | 4 GB, raised heap (11-14); dedicated vCPU (11-15, `491697e`) | — | CHANGED: the app process, not the database, is the contended party |
| 2026-11-26 | Free lane halved on "Brain database saturated" 253 times in 24 h while checkouts waited 0 ms p95 | REPORTED commit `a38fe9b` | Detector read any momentary waiter as saturation | Miscalibrated controller | Saturation requires a ≥ 1 s wait | — | FALSE ALARM of a detector; CHANGED (see 12-03) |
| 2026-11-30 | Lanes held "contended"/"saturated" with 4,551 waiting; ~2,700 s of pool wait in 45 min | REPORTED `docs/RESEARCH-ROUTING-AND-RUNPOD-2026-11-30.md:51-74` | Per-opening reads in planning continuation (70k/70k/48k calls) | N+1 reads × ~60 goals every 5 min | Batched reads (#1397/#1403) | REPORTED 07:10–07:40Z: those statements left the top list, **yet the lane was still held** (12 halvings) | Partly CORRECTED; next cause UNKNOWN |
| 2026-12-01 | Lane shrank > 1,000 times; all 13 goals NOT_DERIVED "too busy"; `nextLaunchable` 162 s | REPORTED `objectives/programs/execution-reliability/WORK-RECORD.md:39-47` | Launch read cost; continuation skipped under SHEDDING | Recovery passes gated by the same pressure they should survive | §129 repairs: `mission_spec_ready`; ≤ 3 continuations per throttled pass; judge sweep under SHEDDING (#1463) | REPORTED tests only | UNVERIFIED |
| 2026-12-02 → 12-03 | FREE_LANE 5,355 → 5,576 waiting, "Brain database saturated"; GPU slot target 16 held "database connections contended" | REPORTED `INFRASTRUCTURE.md:22`; `REPORT-surge-2026-12-03T0400Z.md:16,27,42` | Controller verdict | UNKNOWN: "Wait times and pool depth were not captured" | `37ba7ec` (12-03 01:18Z): contention requires a measured wait; the startup hold no longer persists target 2 | none yet | OPEN / CAUSE-UNKNOWN |

**Pattern.**
- The same consequence has had at least six distinct proximate causes:
  - pooler client limit;
  - lock;
  - host size;
  - lane fan-out;
  - GC;
  - N+1 reads.
- Three detector miscalibrations also produced it: 11-26, 12-03, and §86's "single waiter".
- INFERENCE: "database saturated" is a symptom label covering several mechanisms. Recurrence is the norm, and no correction has been verified to keep the lanes un-held for a sustained period.

---

## B. Fly.io application machine (`northline-brain`)

**Intended operation.**
- One always-on machine.
- Migrations run before the first request.
- Background loops survive between requests (`fly.toml:31-41`).

| date | observable failure | evidence | cause | correction | verification | class |
|---|---|---|---|---|---|---|
| 2026-09-11 | A feature branch's deploy put the removed `/operator` back | REPORTED §28 (`ARCHITECTURE-RECORD.md:4879-4920`) | Three branches dispatching Deploy at one Fly app | Canonical-branch job; GitHub environment policy (exercised) | REPORTED guard-probe refused | CORRECTED |
| 2026-09-24 | Deploy 342: port still closed at 05:04Z; boot passes slow on a degraded database | REPORTED `server/index.ts:815-828` | Boot passes before listen | Moved behind listen, each timed | — | CHANGED (boot work recurs as an after-restart load) |
| 2026-10-16 22:02Z | Process stopped writing liveness; Fly `PM02 could not wake up machine`; crash at 22:12 | REPORTED `DATABASE-BOTTLENECK-2026-10-16.md:141-147` | Fly host lost the VM | `logs.yml` reads the event log (#219) | — | CAUSE external; SUPPRESSED (monitoring only) |
| 2026-10-31 | OOM kill during post-deploy verification; 34 restarts in 24 h; loop stalls 50–84 s | REPORTED `fly.toml:130-137` (Deploy 41175178800) | Verifier inside the same 1 GB machine | 2 GB; shared-cpu-2x; verifier heap capped 384 MB (#356) | — | CHANGED |
| 2026-11-14 | Heap 645–911 of 1010 MB, GC 16–31 s/min, loop frozen 10–58 s, pool starved | REPORTED `fly.toml:139-149` | Heap ceiling | 4 GB + raised heap; boot passes moved behind a 10-min grace (`b477501`) | — | CHANGED |
| 2026-11-15 | Restarted process sheds within 40 s; 50k-evaluation run 15× slower after restart | REPORTED `fly.toml:100-116` (Deploys 41226725636, 43641501207) | Shared-vCPU burst balance spent | `performance-2x` dedicated (`491697e`) | — | UNVERIFIED (no later stall reading found) |
| 2026-11-22 | Release-check reader child stalled the app 428 s, 112 s, 36 min; memory guard refused reads at 515 MB free | REPORTED `fly.toml:157-165` (runs 45057935518, 45060366506, 45067490122) | Check readers in the same machine | 8 GB (owner-approved, ~$20/mo) | — | CHANGED |
| 2026-11-24 | Brain restarts every ~20–30 min; each holds the lane at 2 slots for 10 min; loop lag peak 4.5 s | REPORTED `docs/audits/2026-11-24-gpu-capacity.md:75` | Deploy frequency (two restarts per release, `deploy.yml:821`) | Startup hold made non-persistent (`37ba7ec`, 12-03) | — | OPEN (structural: restarts scale with merges) |

**Pattern (INFERENCE).**
- Memory went 1 → 2 → 4 → 8 GB in 23 days (10-31 → 11-22), and CPU went shared-1x → shared-2x → dedicated-2x.
- Each step was driven by work that the release and verification path runs inside the production machine: the hosted verifier, check readers, and 40 `flyctl ssh` workflows.
- The single-machine design (`fly.toml:43-50`, "one machine, deliberately, for now") puts serving, background loops, verification and operator scripts in one process neighbourhood.
- **Release cadence is itself an availability load.** At 62 Deploy runs on 12-02 (FACT, gh), restarts are a dominant event in the process's life.

---

## C. Deployment pipeline (Deploy, Postgres suite, release orchestration)

**Intended operation.**
- A merge to `production` is gated by the full Postgres suite.
- Deploy runs the SQLite suite, releases, verifies before and after a restart, and hands off.

| date | observable failure | evidence | cause | correction | verification | class |
|---|---|---|---|---|---|---|
| Oct 2026 (10-19 → 11-02) | Deploy failed 68% (90/132); longest gap 8.6 days with no successful Deploy (#520 → #568) | REPORTED `docs/FACTORY-OPERATIONAL-AUDIT-2026-11-02.md:41-46` | Failures "mostly after the image was already released, on a scripted harness" | Many hosted-verification fixes (e.g. `68db32f`, `c2817be` 11-13; `42b211b` 11-18; `0da4c4b` 11-13) | FACT (gh): 11-26 → 12-03, 124/199 completed Deploys succeeded (62%) | CHANGED (failure rate lower, still ~30% fail + 8% cancel) |
| 2026-11-02 | Sessions merged their own PRs in a median of 8 s with no CI | REPORTED same audit | No pre-merge gate | `postgres-impacted.yml` on PRs; `test:impacted` policy | — | CHANGED (see 12-03 reds) |
| 2026-12-02/03 | Two canonical reds: a source-text test, then a Postgres-only expectation; Deploys 47017058471, 47028731161 failed; 3 attempts before release-03's first verified release | REPORTED `REPORT-surge…:13,154-156`; FACT gh | `test:impacted` was import-graph and SQLite only | `b2125e1` (source-text selection); `552422e` + `4071c1c` (Postgres pass of the selection) | FACT gh: 47033276333 (b25de19) success; 47042802741 (fe20995) **failure** after the fix; 47052171627 success | UNVERIFIED for the class |
| 2026-12-03 ~03:15Z | Release orchestration lost when the session container exited 137; ~20 min delay | REPORTED `REPORT-surge…:159-163` | Release held as a background process in a session | `release-on-push.yml` (`51ea7ac`, 05:08Z) | FACT gh: runs 47042761035, 47052128037, 47054651083 each dispatched a Deploy | CORRECTED for dispatch (3/3 observed); one of the dispatched Deploys failed its gate |
| ongoing | RELEASE_QUEUE is 72% of the engineering critical path; merge → verdict ~50–60 min | REPORTED `REPORT-surge…:13,124-128` | Serialized `brain-release` group, two full suites, two restarts | Coalescing through the single pending slot (release-on-push) | — | OPEN |
| ongoing | Factory automatic rollback 9/9 failed (403 "GitHub Actions is not permitted to create or approve pull requests"); four regressions live with open revert PRs #1119, #1176, #1310, #1380 | REPORTED `objectives/programs/autonomous-engineering/INFRASTRUCTURE.md:57-62` | Repository setting | none (owner setting, or a direct-push route) | — | OPEN |

---

## D. GitHub Actions schedules (cron drops)

**Intended operation.** Cron workflows provide hourly or sub-hourly clocks.

| date | observable failure | evidence | correction | class |
|---|---|---|---|---|
| 2026-10-08 | An hourly workflow ran about every 4–7 h | REPORTED `factory-release.yml:73-76` | `workflow_run` on Deploy plus a hand-off dispatch as the primary clocks | SUPPRESSED (clocks added; cron still drops) |
| 2026-11-11 | Neighbor Card hourly fired twice in 8 h | REPORTED `server/services/integrations/loop.ts:7-10` | In-process integrations loop (the cron kept as a "second door") | CORRECTED for that function (moved in-process) |
| 2026-11-16 → 11-21 | Half-hour evaluator cron fired 31 times in 5.7 days (median gap 298 min) | REPORTED `evolution-eval.yml:30-40` | `workflow_run` on Deploy | SUPPRESSED |
| 2026-12-02 | `engineering-watch` cron due 4 times, fired 0; `cheap-lane` schedule ran once in 24 h | REPORTED `engineering-watch.yml:30-36`; commits `c9d56ba`, `090a4ee` | Second clock (cheap-lane completion), then the Postgres-suite completion, then self-dispatch `next-tick` (`51ea7ac`) | UNVERIFIED (the self-dispatch clock is not yet observed: the last `workflow_dispatch` run is 00:43Z) |
| measured here | 48 h to 12-03 07Z: `cheap-lane` 2, `production-guard` 2, `integrations` 2 (≈48 due each); `factory-release` 2 (≈192 due); `evolution-eval` 3 (≈104); `engineering-watch` 0 (≈16). `production-guard` daily 10-24 → 12-02: 1–7 runs per day (24 due) | FACT gh | — | OPEN; CAUSE-UNKNOWN (GitHub-side) |

INFERENCE.
- Every cron-dependent function in this repository has been running at roughly 10–20% of its nominal rate for at least six weeks.
- The response has been to add clocks per workflow (CHANGED / SUPPRESSED), not to remove the dependency.
- `cheap-lane` `runpod-auto` and the hourly gateway heal (§E, §F) still depend on that cron.

---

## E. Free model lane (OmniRoute gateway, providers)

**Intended operation.**
- Free providers through one switchboard, sized by an adaptive controller (§85, §86).
- Started 2026-11-03 (`3fcb709`, `21f09de`) because §84's brain-only mode displaced research to a "free lane" consumer that did not exist.

| date | observable failure | evidence | cause | correction | verification | class |
|---|---|---|---|---|---|---|
| 2026-11-03 | Brain-only mode labelled research `WAITING_FOR_FREE_LANE` with no worker consuming it | REPORTED §85 | Missing consumer | Free lane built (#456) | — | CORRECTED (consumer exists) |
| 2026-11-06 | Groq gpt-oss-120b TPM 8,000; Cerebras daily allowance spent; NVIDIA cooling down | REPORTED `server/services/cheap/lane.ts:331-334` | Free-tier quotas | Per-model cool-down; the GPU takes handed-back work (#536) | — | CHANGED (quota is permanent) |
| 2026-11-09 | 76 items waiting, nothing submitted for 10 h, 191 provider errors/h | REPORTED §98 (`ARCHITECTURE-RECORD.md:15318-15340`) | Gateway's 1 GB volume full of its own debug logs | Hourly prune (#646) | — | CORRECTED (no recurrence found) — but the prune depends on the cron (§D) |
| 2026-11-22 18:58Z → 11-23 06:45Z | Gateway heap guard returned 503 to every call; research stood still 12 h | REPORTED commit `e6c831b` | Gateway memory | Scheduled heal restarts the gateway on 5xx; image pinned (`09c3a02`); room for migration snapshot (`6703cb4`) | — | SUPPRESSED (restart on symptom; the heal runs on the dropping cron) |
| 2026-11-24 | `auto/best-coding` timeouts 124+111+47 in 24 h; 890 leases expired; 425 ineffective retries | REPORTED `docs/audits/2026-11-24-gpu-capacity.md:74,121` | Provider latency | — | — | OPEN |
| 2026-11-30 | Evidence gate rejects ~80% of model-lane fragments | REPORTED `RESEARCH-ROUTING-AND-RUNPOD-2026-11-30.md:146-149` | Quality, not infrastructure | — | — | OPEN (bounds the value of more capacity) |
| 2026-12-03 01:18Z | The startup hold persisted target 2, so every restart reset the learned capacity | FACT `37ba7ec` | Controller defect | Hold caps slots only | — | UNVERIFIED |

---

## F. GPU / RunPod

**Intended operation.**
- One vLLM pod supervised by Brain.
- Idle stop, automatic start, migration away from a full host.
- Continuous authorization at a rate cap (§121).

| date | observable failure | evidence | cause | correction | verification | class |
|---|---|---|---|---|---|---|
| 2026-11-05/06 | Pod could not restart after an idle stop ("not enough free GPUs on the host") until the host freed up | REPORTED `docs/incidents/RUNPOD-2026-11-15.md:12-14`; `docs/RUNPOD.md:115` | Stopped pod pinned to its host | "Never stop again after a refused start" (#536) | Guard forgot after the next start | FALSE-RESOLVED |
| 2026-11-10 | RunPod deleted the pod at a zero balance | REPORTED `docs/RUNPOD.md:36` | Balance | Balance floor; recreate on 404 (§121) | — | CORRECTED in code |
| until 2026-11-12 | Qwen3-4B at 32K without a tool parser failed every operator call (HTTP 400) | REPORTED `docs/RUNPOD.md:29` | Recipe | Qwen3-4B-AWQ, tool parser, 64K | — | CORRECTED |
| 2026-11-15 14:10Z → 00:33Z | 109 refused starts; monitoring green every hour; the free fallback hid the outage | REPORTED `docs/incidents/RUNPOD-2026-11-15.md` | Same pinned-host mechanism as 11-05 | Migrate after 3 refusals; red `runpod outage` | Production test 3 (run 43779742364): MIGRATED at 00:33:49Z | CORRECTED (recovery path proven once) |
| 2026-11-15 23:05Z | The fix deleted a healthy hand-moved pod (stale refusals counted) | REPORTED same file, "Production test 1" | Defect in the fix | `hostRefusalsOf` per pod (`f76dbc7`) | Test 3 | INDUCED FAILURE, then CORRECTED |
| 2026-11-19 19:49Z → 11-24 | H200 EXITED 4.3 days with ~185 GPU-suitable items waiting; the report credited fallback work to the GPU ($125.77 for "~1,426 min") | REPORTED `docs/audits/2026-11-24-gpu-capacity.md:14-28` | Fixed 12-hour budget window ended | Continuous authorization (§121, #1271); `servedByGpu` attribution | — | CORRECTED (policy); reporting FALSE for 5 days |
| 2026-11-19 → 11-24 | The H200 was fed 5.5–8.9 of 128 sequences | REPORTED same audit | Slot capped at 12 by the database-pool share; halving on CPU | `poolShare` lets the GPU take the remainder (§121) | REPORTED 12-03: slot target 16 "held by database connections contended" | CHANGED (the GPU now waits on the database) |
| 2026-11-30 | A40 startup failure | REPORTED `19cd124`/`edda664` | FP8 KV cache on an Ampere card | Recipe fix | — | CORRECTED |
| 2026-12-02 | 44/44 CI GPU calls failed (404, then 105–137 s timeouts) | REPORTED `REPORT-surge…:59-64` | A static `RUNPOD_VLLM_URL` secret against a moving pod (DERIVED) | `a646c82` resolves the endpoint via the RunPod API | not yet observed | UNVERIFIED |

State at 2026-12-03 04:19Z: REPORTED RUNNING, `gpt-oss-20b`, 326 accepted in 24 h (`REPORT-surge…:28`).

---

## G. Claude Routines, fleet, workers

**Intended operation.**
- 12 routines across accounts, fired by the dispatcher.
- Sessions check in over MCP and claim bins.
- §84 reserves routines for Brain improvement, plus owner-directed goal bins (§118).

| date | observable failure | evidence | cause | correction | verification | class |
|---|---|---|---|---|---|---|
| 2026-09-19 | 8 of 12 surfaces registered; 4 blocked on an account holder | REPORTED `docs/FLEET-12-ACTIVATION-EVIDENCE.md:14-22` | People and identity | — | — | OPEN (structural dependency on third-party accounts) |
| 2026-09-27 | Airyn's connector died: a refresh response was lost during pool contention, and the client held a revoked token | REPORTED `docs/incidents/2026-09-27-airyn-connector-refresh.md` | DB contention plus non-atomic rotation | One-transaction rotation; 5-min replay window | — | CORRECTED (that path) |
| 2026-10-15 | Auth p95 15 s; sessions timed out at 30 s on connector open and were recorded as no-shows | REPORTED §64 (`ARCHITECTURE-RECORD.md:13003ff`) | DB slowness on the handshake | Recent-proof handshake; `SLOW_ANSWER` classed as infra | — | SUPPRESSED (tolerates slowness) |
| 2026-11-03 → 11-23 | Routines 0/12 while 15 READY owner-goal bins waited (READY since 11-14) | REPORTED §118 (`:17182-17215`) | Brain-only mode forbade them; the free lane was saturated | Owner-directed exception in `purposeAdmitsSql` | — | CHANGED |
| 2026-09-26 → 11-24 | Bins pinned to a QUARANTINED surface; 86,910 NO_SURFACE refusals since 10-07 | REPORTED §118 | Pins never released | `reconcileBins` releases after 6 h (`8af0d52`) | — | CORRECTED for pins |
| 2026-12-01 | 61 executable bins without an intent; ROUTINES "58 executable, 9 eligible, 0 active"; 214,635 cumulative NO_SURFACE refusals | REPORTED `execution-reliability/WORK-RECORD.md:24-36` | Page-then-filter; watermark stamping | §129 repairs 1–3 (#1479) | REPORTED: the abandonment bound fired on production (§15 of the record) | Partly CORRECTED |
| 2026-12-01 → 12-03 | Caleb 3-A..D QUARANTINED (sessions never check in); Factory surface 1 HUMAN_REAUTH_REQUIRED (40 probes); 999 → 1,271 intents blocked NO_SURFACE_SERVES_THIS_PROJECT (evaluation fixture projects) | REPORTED `WORK-RECORD.md:65-80`; `REPORT-surge…:30,173-175` | Account holders; no membership row | — (owner or account holders) | — | OPEN |

INFERENCE.
- Routine capacity is the highest-quality lane (68% acceptance, REPORTED `RESEARCH-ROUTING…:150`).
- Its availability depends on third-party accounts, OAuth refresh, and a routing stack of more than six layers (see the substrate file §3).
- Most recorded routine failures are routing or admission rules refusing work, not session failures.

---

## H. Factory

| date | observable failure | evidence | cause | correction | class |
|---|---|---|---|---|---|
| 2026-09-27 | Campaign tick lock froze the database (§A) | REPORTED | UNKNOWN | Restart | CAUSE-UNKNOWN |
| 2026-10 → 11-02 | 1 PR in 14 days; 18/286 October merges; 51 COMPLETE campaigns unmerged | REPORTED `docs/FACTORY-OPERATIONAL-AUDIT-2026-11-02.md:22-35` | Work bypassed Factory; "done" was never checked | Release gate, referee, `factory-release.yml` | CHANGED |
| 2026-12-02 | 227 campaigns produced PRs; 101/130 merges carried NOT_MET conditions; rollback 0/9 | REPORTED `INFRASTRUCTURE.md:44-62` | Release does not read the acceptance record | `ENG-NOTMET-MERGE` open; the referee rejected #1494 and #1498 | OPEN |
| 2026-12-03 | Plan stage empty: bin_5266b0989b5040489a03 used 12/12 attempts ("The plan has no units"); pool 0 running | REPORTED `REPORT-surge…:16,31,96` | UNKNOWN | none | OPEN / CAUSE-UNKNOWN |

---

## I. Hermes (operator agent, `northline-operator`)

| date | observable failure | evidence | correction | class |
|---|---|---|---|---|
| 2026-11-12 20:56Z | Fly autostop stopped the machine mid-run (opr_59db70fd); the result was lost | REPORTED `operator/server.py:45-50` | Autostop off; self-stop after 1,200 s idle; results kept for collection | CORRECTED (no recurrence found) |
| until 2026-11-12 | GPU recipe without a tool parser failed every operator call | REPORTED `docs/RUNPOD.md:29` | Recipe changed | CORRECTED |
| 2026-12-01 | Runs that reached none of the operator tools were recorded DONE, and the hourly report printed them as Hermes' state | REPORTED commit `ca9e339`; `server/services/operator/run.ts:270-282` | A run that reached no tool is a failed run | UNVERIFIED |

---

## J. Scheduler, dispatch tick, watchdog (§98, §129)

| date | observable failure | evidence | correction | class |
|---|---|---|---|---|
| 2026-11-02 | The watchdog was record-only (`continueWork: false`) | REPORTED `FACTORY-OPERATIONAL-AUDIT…:51-53` | §98 `watchUtilization` continues pools (11-09) | CHANGED |
| 2026-12-01 | A dispatch tick that never settled stopped supervision silently | REPORTED `WORK-RECORD.md:48-52` | Stuck at 5 min, abandoned at 20 min | CORRECTED (the bound fired on production: `DISPATCH_TICK_STUCK:STALLED=2`, `ABANDONED=1`, `WORK-RECORD.md:247`) |
| 2026-12-01 | `brain_operator_capacity` returned no reading for 36+ min after a restart (full read 311–336 s) | REPORTED `WORK-RECORD.md:53-55` | Measured `execution` lifecycle | UNVERIFIED |
| 2026-12-02/03 | Oldest ready queue item ~94–95 days; 5,329 → 5,601 ready | REPORTED `WORK-RECORD.md:180`; `REPORT-surge…:32` | `0a23be8` (backlog age counted over claimable rows) | CHANGED (the metric was redefined; the rows remain) |
| 2026-12-03 | Research slots idle beside 324 launchable ideas | REPORTED `REPORT-surge…:29` | `0a23be8` (slots "not idle while the free lane is backed up") | CHANGED: the watchdog now excuses the reading |

---

## K. Engineering session substrate

| date | observable failure | evidence | correction | class |
|---|---|---|---|---|
| 2026-10-08 → 11-02 | Sessions reported DONE on subsets, ended "waiting", and lost assignment text to compaction | REPORTED `CLAUDE.md` "Finishing an assignment" | finish-the-job hook, Ralph Loop, restore-objective hook, deadline scheduler (§112) | CHANGED (four session-level mechanisms added) |
| 2026-12-03 ~03:15Z | Container exit 137 killed the release job; DERIVED cause: memory pressure from concurrent full test runs | REPORTED `REPORT-surge…:159-163` | release-on-push | CORRECTED for release dispatch |

---

## L. Cross-cutting findings (INFERENCE, each resting on the rows above)

1. **Database contention is the most-recurring infrastructure mechanism.**
   - At least 11 dated manifestations, 2026-09-20 → 12-03.
   - Their causes span the pooler limit, host size, application waste, process memory/CPU and controller logic.
   - Only the 10-16 host resize has a recorded before/after production verification.
2. **Corrections frequently induced the next failure.**
   - The boot index migration (10-12).
   - The RunPod migration fix (11-15).
   - The free-lane saturation detector (11-05 → 11-26 → 12-03).
   - The startup hold (persisted target 2 until 12-03).
3. **Clocks: in-process vs cron.**
   - Functions that live in the Fly process tick reliably but pause on every restart (boot grace, 20-min integration warm-up).
   - Functions on GitHub cron run at ~10–20% of their nominal rate.
   - The repository's answer has been to add clocks, not to consolidate them.
4. **Monitoring has repeatedly reported success during outages.**
   - GPU green while 109 starts were refused (11-15).
   - GPU figures credited to the fallback for 5 days (11-19 → 11-24).
   - Hermes runs with no tools recorded DONE (12-01).
   - The watchdog redefined "idle" (12-03).
5. **"Verified on production" is rare.**
   - Most corrections in this file are REPORTED with tests only.
   - The REPORT of 2026-12-03 04:35Z states "Verified production corrections, this release: 0".
