# Execution substrate at HEAD

Scope: how work actually executes — process topology, schedulers and triggers, the queue/lease model, model
routing, database topology and connection budget, deployment path, and a count of custom orchestration mechanisms.

- **HEAD read:** `b2cec43` (merge of PR #1566, 2026-12-03T07:02Z). All `path:line` citations are at this SHA. FACT.
- **Method:** code and git history read in this checkout; a small number of read-only `gh run list` calls on
  `Peyday007/V5` taken 2026-12-03 ~07:05Z. No production or database query was made.
- Labels follow `../CONVENTIONS.md`. Companion files: `../01-history/infrastructure-history.md`,
  `database-contention.md`.

---

## 1. Process topology

| where | what runs there | started by | evidence |
|---|---|---|---|
| **Fly app `northline-brain`** (region `iad`, one machine, `performance-2x` dedicated vCPU, 8 GB, `min_machines_running = 1`, `auto_stop_machines = false`) | One Node process: HTTP API, MCP server (worker check-in, claims, operator tools), and every in-process loop in §2. Also the `flyctl ssh console` scripts that 40 workflows run *inside the same machine* (§5). | `deploy.yml` → `flyctl deploy` | FACT: `fly.toml:13-14,43-45,100-174`; `server/index.ts:830-1040` |
| **Fly app `northline-cheap`** | OmniRoute "free switchboard": OpenAI-compatible gateway stacking free providers (Groq, Cerebras, NVIDIA etc.; route `auto/best-coding`). | `cheap-lane.yml` (`deploy`, hourly `runpod-auto`/heal) | FACT: `.github/workflows/cheap-lane.yml:1-60`; `server/services/cheap/lane.ts:1-40,331-334` |
| **Fly app `northline-operator`** | "Hermes" — the operator agent (Hermes Agent image + `operator/server.py`), private (`.flycast`), stops itself when idle (1,200 s). Brain starts a run (Russell `operator` pass, hourly per agents.yml notice). | `agents.yml` | FACT: `operator/server.py:1-60`; `.github/workflows/agents.yml:28,157,189` |
| **Fly app `northline-agents`** | Sellbird + Browser Use (§104), CPU. | `agents.yml` | FACT: `.github/workflows/agents.yml:1-10` |
| **Fly app `northline-browser`** | Playwright MCP research browser. | `browser.yml` | FACT: `.github/workflows/browser.yml:1-6` |
| **Supabase** (Postgres + Storage + PostgREST + session-mode pooler) | Authoritative rows and document bytes. Compute size at HEAD: UNKNOWN (REPORTED resized Nano→Small 2026-10-16 20:28Z, `docs/DATABASE-BOTTLENECK-2026-10-16.md:120-135`). | external | REPORTED |
| **RunPod** | One vLLM GPU pod supervised by Brain (`superviseRunpodPod`, called from the free-lane controller). At 2026-12-02 ~09:40Z: `gpt-oss-20b`, RTX A5000-class, $0.22/h, under `BRAIN_RUNPOD_AUTHORIZATION=continuous`. | Brain (in-process) + `cheap-lane.yml` (`runpod-*` jobs) | FACT code: `server/services/freeLane/capacity.ts:910`, `server/services/cheap/runpodPod.ts`; REPORTED state: `objectives/programs/autonomous-engineering/INFRASTRUCTURE.md:18` |
| **GitHub Actions** (49 workflow files) | Release pipeline (Deploy, Postgres suite, release-on-push, Factory release), scheduled maintenance (12 cron workflows), operator read/write consoles (ssh into the Fly machine), engineering watch/survey/ablation with model secrets. | push / PR / cron / dispatch / workflow_run (§4) | FACT: `.github/workflows/` (49 `.yml`) |
| **Claude Code Routines** (fleet) | Remote Claude sessions fired by the dispatcher (`server/services/dispatch/fire.ts`, beta `experimental-cc-routine-2026-04-01`); they check in over MCP and claim bins (research, Factory stages). Policy target 12 routines; REPORTED 0/12 active at 2026-12-02 09:4xZ and 3/12 at 2026-12-03 04:1xZ. | Brain dispatch tick | REPORTED: `INFRASTRUCTURE.md:25-26`; `REPORT-surge-2026-12-03T0400Z.md:30` |
| **Direct Claude Code sessions** (owner-driven) | Most code changes; merge their own PRs; formerly held release orchestration as a background process in the session container (lost on container exit 137, 2026-12-03 ~03:15Z). | the owner | REPORTED: `REPORT-surge-2026-12-03T0400Z.md:159-163`; `docs/FACTORY-OPERATIONAL-AUDIT-2026-11-02.md` (94% of PRs from sessions, 10-19→11-02) |

INFERENCE (from rows above): the "execution substrate" is not one system. Core queue and loops run in **one Node
process on one Fly machine**; peripheral clocks and the whole release path run on **GitHub Actions**; inference runs
on **two external Fly apps plus RunPod**; human-quality work runs in **Claude Routines** that Brain can fire but
cannot observe until they check in; and engineering itself still largely runs in **interactive Claude sessions**.

---

## 2. Schedulers and triggers inside the Brain process

All started from `server/index.ts` after `listen` (`server/index.ts:830-1040`). FACT unless marked.

| loop | cadence | owner file | notes |
|---|---|---|---|
| Dispatcher tick | 10 s (`DISPATCH_TICK_MS`) | `server/services/dispatch/loop.ts:171,1308` | Brain-only enforcement, displaced-work watch, model-output watch, improvement activation fallback, account autoscaler, program unblock, supersede, liveness write, delivery-proof settle, fleet snapshot, re-arm, routing, fire. Stuck-tick record at 5 min / abandon at 20 min (§129 item 6). |
| Russell tick | 30 s (`RUSSELL_TICK_MS`), claimed via `claimCycle` lease | `server/services/russell/loop.ts:184,1174,4231` | **57 named passes** (FACT: distinct `runPass(report,'…')` names in `russell/loop.ts`), incl. `goals`, `launch`, `research-funnel`, `operator` (Hermes), `coordinator`, `idle-watch` (watchdog), `reconcile-bins`, `writeback`, `improvement-loop`. 20 are `DEFERRABLE_UNDER_PRESSURE` (`:1039`). |
| Lineage recovery | ≤ every 15 min | `russell/loop.ts:187`, `dispatch/lineageRecovery.ts` | throttled after §61 measured 280,205 calls. |
| Factory remote loop | 20 s | `server/services/factory/remoteLoop.ts:3042,3083` | stage-as-bin pipeline for Claude Routines; keep-alive timer `:2780`. |
| Factory local loop / dispatch heartbeat | tick + 15 s heartbeat | `server/services/factory/loop.ts:236`, `factory/dispatch.ts:70,247` | local executor path. |
| Free-lane adaptive pool + controller | controller every 30 s; N slots per model, each looping `takeOne` | `server/services/freeLane/capacity.ts:993`, `freeLane/worker.ts:3259` | grows ×2 / halves / holds (§86); `SAFETY_CEILING` 256 (`capacity.ts:51`); also drives the RunPod supervisor (`:910`). |
| Free-lane stage capacity | 60 min | `freeLane/worker.ts:4102,4114` | |
| Commercial knowledge loop | own interval, after boot grace, skips while SHEDDING | `server/services/knowledge/pipeline.ts:323`; `server/index.ts:990-995` | §122 |
| Connect refresh | 5 s | `server/services/connect/loop.ts:37,44` | connected-site delta feed |
| Integrations loop | 5 min tick; health hourly, Neighbor Card 15 min, sales desk 15 min, inbox sync, browser capabilities; **nothing in a process's first 20 min** | `server/services/integrations/loop.ts:28-45,123` | duplicates GitHub crons `integrations.yml`, `neighbor-card.yml` as "a second door" (`loop.ts:7-10`) |
| DB stall timer / stall profiler | interval | `server/db/infra.ts:722,905` | measurement |
| DB pressure state (§63) | evaluated from statement timings | `server/db/pressure.ts` (252 lines) | SHEDDING when p90 ≥ 10 s or ≥3 failures in 2 min; recovers after 5 clean min |
| Boot work | once per process | `server/index.ts:837-1040` | `recordProcessStart`, `recoverDispatchAtBoot`, `repairLaunches`, `resumePulledPackets`, self-model scan, recompute-all — most behind a 10-min boot grace staggered 2 min (`russell/loop.ts:4110,4155`; `freeLane/capacity.ts:777`) |

**Boot grace interacts with release frequency.** `deploy.yml` restarts the app twice per released commit
(`flyctl deploy`, then `flyctl apps restart` in "Restart it, so persistence means something", `deploy.yml:821-836`).
FACT (gh, read 07:05Z): Deploy runs per day 11-30: 32, 12-01: 54, 12-02: 62 (success 21/32/35). INFERENCE: at ~35
releases/day, ~70 process starts/day × 10 min free-lane/optional-pass grace ≈ 700 min/day under boot grace, and the
integrations loop's 20-min warm-up overlaps a large fraction of every day. The GPU audit already measured "Brain
restarts every ~20–30 min … each holding the lane at 2 slots for 10 min" (REPORTED,
`docs/audits/2026-11-24-gpu-capacity.md:75`).

---

## 3. Queue and lease model (statement-level ownership)

| mechanism | table(s) | ownership primitive | evidence |
|---|---|---|---|
| Work items (research/plan/verify/audit units) | `work_items`, `work_leases` | `UPDATE … SET lease_generation = lease_generation+1 WHERE id=? AND lease_generation=?`; heartbeat/complete/fail/release guarded by `id, state='LEASED', worker_id (from principal), lease_id, lease_generation, lease_expires_at > now`. CHECK: lease columns non-null iff LEASED; UNIQUE `(work_item_id, lease_generation)`. Expired lease = claimable by predicate; no sweeper required. At-least-once. | FACT: `server/db/migrations/015_work_queue.sql:17,73-122,144-169`; `docs/QUEUE.md:1-80`; `server/repos/workQueue.ts` (1,454 lines); `docs/ARCHITECTURE-RECORD.md` §19 (line 370) |
| Bins (worker-sized assignments for Claude Routines / free lane) | `bins` | same CAS-on-`lease_generation` + CHECK constraint | FACT: `server/db/migrations/024_bins.sql:80-125`; `server/repos/bins.ts` (4,781 lines) |
| Dispatch outbox | `bin_dispatch` | one intent per (bin, generation); PENDING → SENT; `next_attempt_at`, `last_error_kind` | FACT: `024_bins.sql:151`; §129 |
| Fire slots | `fleet_routines.fire_generation` | CAS guarded on state and `retry_at`; "can under-fire, cannot over-fire" | REPORTED/FACT: §23 (line 897) |
| Russell cycle | `russell_cycle` | `claimCycle({owner})` lease | FACT: `russell/loop.ts:1174,4234` |
| Factory campaign tick | `factory_campaigns` | `extendCampaignTick` row lease | FACT: `server/repos/factory.ts:726`; incident `docs/incidents/2026-09-27-factory-tick-lock.md` |
| Effects | idempotency tables (migration 016) | `UNIQUE (scope_hash, key_fingerprint)`, `INSERT … ON CONFLICT DO NOTHING`; UNKNOWN outcomes never auto-retried | FACT: `server/db/migrations/016_idempotency.sql`; §20 |
| Free-lane slots | in-process `ModelPool`; targets persisted in `free_lane_capacity` | process-local; each slot claims `work_items` via ordinary `claimWork` | FACT: `freeLane/capacity.ts:690-740`; migration 135 |

INFERENCE: the core claim/lease primitive is sound and single-statement (no read-then-write). What sits on top of it is
**layered**: work_items under bins under dispatch intents under fire slots under routine/account/fleet policy, plus
purpose admission (`purposeAdmitsSql`, §84/§118), worker routing (`worker_routing`, `docs/ROUTING.md`), brain-only
mode, owner-directed exceptions, quarantine/probe state per surface. Each layer is a separate place where work can
stop with "nothing broken". The REPORTED production failures of 2026-12-01 (§129 items 1–3: 61 bins with no intent
behind ~1,000 held intents; watchdog disagreeing with dispatcher; 1,934 re-arm stamps in 11 min) were all in the
layers above the CAS, not in it.

---

## 4. Every `.github/workflows` file (49)

Trigger key: **D** = `workflow_dispatch`, **C** = cron, **P** = push, **PR** = pull_request(_target), **WR** =
workflow_run, **ssh** = runs `flyctl ssh console` into `northline-brain` (FACT: 40 files).

| file | triggers | purpose | ssh |
|---|---|---|---|
| admin.yml | D | four setup operations via `scripts/admin.sh` | ssh |
| agentrx.yml | C `41 */6`, D | AgentRx diagnoses failed trajectories, files them for Hermes | ssh |
| agents.yml | D | deploy/connect `northline-agents` and `northline-operator` (Hermes) | ssh |
| bench.yml | D, P (`claude/**` etc.), WR Deploy | planning bench on runners | |
| browser.yml | D | deploy/connect `northline-browser` | ssh |
| capability.yml | D | drive capability kernel | ssh |
| cash-report.yml | D | read Cash sprint rows | ssh |
| chain-watch.yml | D | acceptance chain read | ssh |
| cheap-lane.yml | C `41 * * * *`, D | OmniRoute deploy/heal; RunPod launch/report/auto/survey/cycle | ssh |
| closeout-report.yml | D | Russell closeout read | ssh |
| connect-report.yml | D | connected-site read | ssh |
| connection-report.yml | D | pools, incidents, `pg_stat_*` | ssh |
| deploy.yml | D (concurrency `brain-release`) | canonical guard → SQLite suite (4 shards) → wait for Postgres evidence → pre-flight → `flyctl deploy` → hosted verify → restart → verify → hand-off (Factory release, plan integrity, evaluator) | ssh |
| design.yml | D | design kernel | ssh |
| dispatch-diagnose.yml | D | dispatcher reads during a deploy | ssh |
| engineering-cycle.yml | C `41 */6`, WR Deploy, D | §115 forge cycle measurement | ssh |
| engineering-incubation.yml | P (`claude/**`, paths), D | server-side model engineering experiments | |
| engineering-watch.yml | C `23 */3`, WR "Postgres suite", D (+ self-dispatch `next-tick`) | watch tick, survey, ablation with GPU/free models | |
| evolution-eval.yml | WR Deploy, C `13,43 * * * *` and `27 */6`, D | independent evaluator for experiments | ssh |
| expansion-outreach.yml | C `47 * * * *`, D | Instantly outreach read | ssh |
| factory-release.yml | PR_target (factory/campaign/*), WR Deploy, C `7,22,37,52`, D | gate/merge/deploy/verify/rollback Factory campaigns | ssh |
| factory.yml | D | operate Factory | ssh |
| fast-cash-goal.yml | D | Fast Cash goal | ssh |
| fleet.yml | D | register accounts/routines, read fleet | ssh |
| goal-budget-proof.yml | D | GOAL_BUDGET journey | ssh |
| goals.yml | WR Deploy, D | read/decide goals | ssh |
| inboxes.yml | D | §110 inbox procurement | ssh |
| integrations.yml | C `7 * * * *`, D | integration registry keys/health | ssh |
| labor-report.yml | D | labor map read | ssh |
| launch.yml | C `17 * * * *`, D | three businesses' launch stages | ssh |
| logs.yml | P (`logs/**`), D | read app log / machine events | |
| manufacturing.yml | D | manufacturing programme | ssh |
| neighbor-card.yml | C `17 * * * *`, D | Neighbor Card pass (also in-process) | ssh |
| packet-report.yml | D | packet read | ssh |
| packets.yml | D | guarded re-audit | ssh |
| planning-eval.yml | D | production planning evaluation | ssh |
| postgres-impacted.yml | PR → production | impacted tests on Postgres | |
| postgres-suite.yml | P production, D | full suite on Postgres, **8 shards** + verdict | |
| production-guard.yml | C `17 * * * *`, D | production matches canonical | |
| productivity-report.yml | D | fleet productivity read | ssh |
| puzzle-report.yml | D | puzzle kernel read | ssh |
| release-on-push.yml | P production, D | dispatch Deploy for canonical tip (added 2026-12-03, `51ea7ac`) | |
| routing.yml | D | worker routing admin | ssh |
| step10-activation.yml | D | routine trigger credential | ssh |
| step10.yml | D | Step 10 dispatch acceptance | ssh |
| step12a-acceptance.yml | D | acceptance verdict | ssh |
| step12a-inspect.yml | D | read production | |
| step12b-acceptance.yml | D | acceptance verdict | ssh |
| verify-capability.yml | D | packet vs capability contract | ssh |

Notes (FACT): CLAUDE.md says the Postgres suite runs "as four `vitest --shard` jobs"; `postgres-suite.yml:101-137`
runs eight. Documentation drift.

**Scheduled-trigger reliability (FACT, gh read-only, 2026-12-03 ~07:05Z).** Scheduled runs since 2026-12-01T07:00Z
(48 h): `cheap-lane` 2 (due ~48), `production-guard` 2 (~48), `integrations` 2 (~48), `factory-release` 2 (~192),
`evolution-eval` 3 (~104), `engineering-watch` 0 (~16). Daily scheduled runs of the hourly `production-guard`
2026-10-24 → 12-02: 1–7 per day, typically 3–4 (due 24). INFERENCE: GitHub cron in this repository delivers roughly
10–20% of due hourly runs and has done so since at least late October; any function that depends on a cron alone is
effectively running a few times a day.

---

## 5. Model routing

| lane | route | who uses it | evidence |
|---|---|---|---|
| Claude Routines (subscription) | fired sessions claim bins via MCP | Brain-improvement work (§84), owner-directed goal bins (§118), Factory stages | FACT: `server/domain/binPurpose.ts` (§84, §118) |
| Free lane | OmniRoute `northline-cheap` → free providers; route `auto/best-coding`; two Brain-side workers `free-lane-a/-b` | PLAY_RESEARCH/GRUNT research items (fragment, verify, synthesize, audit) | FACT: `server/services/freeLane/worker.ts`; §85 |
| GPU slot | RunPod vLLM (`gpt-oss-20b` at 12-02) as a lane slot with a free-model fallback | same items, GPU-suitable roles | FACT: `server/services/cheap/runpod.ts`, `runpodPod.ts`; REPORTED model: `INFRASTRUCTURE.md:18` |
| Cheap screening | `server/services/cheap/lane.ts` closed tasks, two-model agreement, daily budget | sorting signal only, never evidence | FACT: `lane.ts:1-22` |
| Hermes operator | `northline-operator`, thinks with free switchboard or GPU | operator decisions through Brain's operator MCP tools | FACT: `operator/server.py:1-15` |
| Engineering watch/survey (CI) | free route and GPU from Actions runners via secrets (`RUNPOD_VLLM_*`, `OMNIROUTE_API_KEY`); GPU endpoint resolved via RunPod API since `a646c82` (2026-12-03) | bench/engineering | REPORTED: `INFRASTRUCTURE.md:24`; `REPORT-surge…:59-64` |
| Paid Anthropic/OpenAI providers | `server/providers/claude.ts`, `openai.ts` | implemented, not selected (no key) | REPORTED: `INFRASTRUCTURE.md:20` |

Concurrency of the free lane is a controller output bounded by the database: `slotShare = floor(poolMax × 3 / models)`
with `SLOTS_PER_DB_CONNECTION = 3` (`freeLane/capacity.ts:705-711`); GPU takes the remainder of the same budget
(`poolShare`, `:722-733`). Halving on "Brain database saturated", holding on "database connections contended"
(`:161,175`). See `database-contention.md`.

---

## 6. Database topology and connection budget (summary; detail in `database-contention.md`)

| quantity | value | label |
|---|---|---|
| App pool ceiling | `BRAIN_DATABASE_POOL_SIZE`, default **10** (`server/config.ts:81-91`); production override UNKNOWN (deployment secret) | FACT default; UNKNOWN prod |
| Control-plane carve-out | 2 of the ceiling when ceiling ≥ 4 (`server/db/infra.ts:213-218`) → workload pool 8 | FACT |
| Checkout timeout | 10 s default (`server/config.ts:111-121`) | FACT |
| Server bounds | `statement_timeout` 2 min, `idle_in_transaction_session_timeout` 2 min, `client_connection_check_interval` 10 s | REPORTED §61 |
| Pooler | Supabase session-mode, **pool_size 15** shared by app + every operator script + hosted verifier | REPORTED 2026-09-20 (`server/db/adapters/postgres.ts:949-962`); not re-measured |
| `max_connections` | 60 (57 usable) at 2026-09-20 | REPORTED, pre-resize |
| Operator scripts | 1 client each (`BRAIN_DATABASE_POOL_SIZE=1` at call sites in ~20 workflows) | FACT |
| Hosted verifier | pool 2 | REPORTED `server/config.ts:101-105` |

---

## 7. Deployment path

1. Merge to `production` (canonical, `.github/CANONICAL_BRANCH`). `postgres-suite.yml` starts on the push (8 shards).
2. `release-on-push.yml` (since 2026-12-03 05:08Z, `51ea7ac`) runs `scripts/release-wait.ts --deploy-on-push` and
   dispatches `deploy.yml` for the tip unless a Deploy of it is queued/in flight/released/failed. Before that, every
   Deploy was dispatched by hand or by a session background process. FACT: `release-on-push.yml:1-72`.
3. `deploy.yml` (concurrency `brain-release`): canonical/superseded guard → SQLite suite in 4 shards → wait for
   completed Postgres evidence on the exact SHA (timeout 160 min) → pre-flight against the cloud DB → refuse to
   overwrite a newer revision → `flyctl deploy` → hosted verification → restart → verification after restart →
   verdict → hand-off (Factory release pass, plan integrity, evaluator). FACT: `deploy.yml:83-1204`.
4. Factory campaigns use `factory-release.yml` (typecheck, impacted tests, build, full Postgres suite on merged tree,
   merge, Deploy, verify, rollback). Rollback by PR has failed 9/9 with HTTP 403 (REPORTED `INFRASTRUCTURE.md:57-62`).
5. Guard rails: GitHub environment deployment-branch policy on `production` (REPORTED exercised, §28 line 4879ff).

FACT (gh): last 200 Deploy runs (2026-11-26 → 12-03): 124 success, 59 failure, 16 cancelled, 1 queued. Latest:
47042802741 (fe20995) failure, 47052171627 (4ddded9) success, 47054755015 (b2cec43) queued at 07:02:54Z.
REPORTED: Deploy median 35 min, p90 45 min (`objectives/programs/execution-reliability/WORK-RECORD.md:84`);
merge→verdict ~50–60 min, RELEASE_QUEUE 72% of engineering critical path (`REPORT-surge…:13,124-128`).

---

## 8. Custom orchestration mechanisms (count)

Counted by this investigation from code at `b2cec43`; "mechanism" = a component whose job is to schedule, queue,
lease, retry, watch, verify or re-drive work. Not exhaustive (UNKNOWN residual), but every row is cited.

| # | mechanism | kind | path |
|---|---|---|---|
| 1 | Work-item queue + leases | queue | `server/repos/workQueue.ts` |
| 2 | Bins + leases | queue | `server/repos/bins.ts` |
| 3 | Dispatch outbox | queue/retry | `bin_dispatch`, `server/services/dispatch/loop.ts` |
| 4 | Fire-slot CAS + router | scheduler | `dispatch/router.ts`, `dispatch/fire.ts` |
| 5 | Re-arm of deferred intents | retry | `dispatch/rearm.ts` |
| 6 | Account autoscaler | controller | `dispatch/scaler.ts` |
| 7 | Lineage recovery | recovery | `dispatch/lineageRecovery.ts` |
| 8 | Delivery proof / surface proof / probes / quarantine | verifier | `dispatch/deliveryProof.ts`, `surfaceProof.ts`, `surfaceEligibility.ts` |
| 9 | Secret reconcile | reconciler | `dispatch/secretReconcile.ts` |
| 10 | Dispatcher tick (+ stuck/abandon supervision) | scheduler/watchdog | `dispatch/loop.ts` |
| 11 | Russell tick (57 passes, cycle lease) | scheduler | `server/services/russell/loop.ts` |
| 12 | Watchdog / utilization watch | watchdog | `server/services/engineering/watchdog.ts` |
| 13 | Coordinator | router/escalator | `server/services/coordinator/coordinator.ts` |
| 14 | Research packet runner + idle-packet sweep | scheduler/recovery | `server/services/research/packetRunner.ts` |
| 15 | Planning continuation (+ judge sweep) | scheduler/recovery | `server/services/planning/sessionPlanning.ts`, `goals/plan.ts` |
| 16 | Research launch pass / research funnel | scheduler | `russell/loop.ts` (`launch`, `research-funnel`) |
| 17 | Factory remote loop | scheduler | `server/services/factory/remoteLoop.ts` |
| 18 | Factory local loop + scheduler + recovery + stranded | scheduler/recovery | `factory/loop.ts`, `scheduler.ts`, `recovery.ts`, `stranded.ts` |
| 19 | Factory release (Actions) incl. rollback | verifier/release | `.github/workflows/factory-release.yml`, `scripts/factory-release.ts` |
| 20 | Free-lane adaptive pool + controller | scheduler/controller | `server/services/freeLane/capacity.ts` |
| 21 | Free-lane worker retry/cool-down/refund | retry | `freeLane/worker.ts` |
| 22 | Free-lane coverage / displaced-work watch / model-output incidents | watchdog | `freeLane/coverage.ts` |
| 23 | RunPod supervisor (start/stop/restart/migrate/recreate) | controller/recovery | `server/services/cheap/runpodPod.ts` |
| 24 | Cheap-lane gateway heal (Actions) | recovery | `cheap-lane.yml` |
| 25 | Effects engine (idempotency, recovery leases) | retry/idempotency | `server/services/effects/` |
| 26 | DB pressure shedding (§63) | controller | `server/db/pressure.ts` |
| 27 | Infra incident recorder + restart window | recorder | `server/services/infra/incidents.ts` |
| 28 | Boot redrive (`recoverDispatchAtBoot`, `repairLaunches`, `resumePulledPackets`) | recovery | `server/index.ts:830-1040` |
| 29 | Integrations loop | scheduler | `server/services/integrations/loop.ts` |
| 30 | Commercial knowledge loop | scheduler | `server/services/knowledge/pipeline.ts` |
| 31 | Connect refresh loop | scheduler | `server/services/connect/loop.ts` |
| 32 | Improvement loop + activation fallback | scheduler | `server/services/improvement/` |
| 33 | Hermes operator runs | agent scheduler | `server/services/operator/run.ts`, `operator/server.py` |
| 34 | Failure memory guard | verifier | `server/domain/failureMemory.ts` |
| 35 | Intent referee | verifier | `server/services/intent/gate.ts` |
| 36 | Deploy pipeline incl. hosted verification | verifier/release | `deploy.yml`, `hosted-verify.sh`, `scripts/verify-hosted.ts` |
| 37 | Release-on-push / release-wait | release scheduler | `release-on-push.yml`, `scripts/release-wait.ts` |
| 38 | Engineering watch (tick, survey, ablation, self-dispatch clock) | scheduler/verifier | `engineering-watch.yml`, `bench/engineering/watch.ts`, `scripts/watch-clock.ts` |
| 39 | Evolution evaluator | verifier | `evolution-eval.yml`, `scripts/evolution.ts` |
| 40 | Production guard | verifier | `production-guard.yml` |
| 41 | Engineering cycle / AgentRx | measurement→work | `engineering-cycle.yml`, `agentrx.yml` |
| 42 | Session hooks: finish-the-job + Ralph Loop, restore-objective, engineering-guard | session orchestration | `.claude/hooks/*.mjs` |
| 43 | Deadline scheduler (one-shot scheduled tasks) | scheduler | `server/services/engineering/deadline.ts`, §112 |

**Count: 43 distinct orchestration mechanisms** (FACT for each row's existence; the grouping is this investigation's
judgment). Size indicators (FACT): server TypeScript 533,649 lines; 1,113 test files; 170 SQLite + 161 Postgres
migrations; `docs/ARCHITECTURE-RECORD.md` 18,191 lines of which §27 (Factory) alone spans lines 2354–4879; the five
largest orchestration files (`russell/loop.ts` 4,268, `bins.ts` 4,781, `freeLane/worker.ts` 4,132,
`factory/remoteLoop.ts` 3,151, `dispatch/loop.ts` 1,433) total 17,765 lines.

Duplicated clocks (FACT): Neighbor Card runs in-process (`integrations/loop.ts:30-35`) **and** on `neighbor-card.yml`
hourly; the engineering watch has three clocks (cron, `workflow_run` on Postgres suite, self-dispatch); evolution-eval
has cron + `workflow_run` + Deploy hand-off dispatch; factory-release has PR, `workflow_run`, cron and hand-off.

INFERENCE for hypothesis "excessive custom orchestration": §129 (2026-12-01) evaluated Temporal and DBOS and chose
"retain and repair; adopt no workflow engine" (REPORTED, `ARCHITECTURE-RECORD.md:17995ff`). The evidence above is
consistent with a substrate where each failure produced an additional watcher/clock/re-drive rather than removal of
a layer; it does not by itself show that a smaller substrate would fail less. That comparison is UNKNOWN and belongs
in `09-hypotheses/`.
