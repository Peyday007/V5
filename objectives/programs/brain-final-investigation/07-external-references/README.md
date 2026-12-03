# 07 — External engineering references

Prepared 2026-12-03. Brain repository read at `b2cec43df` (2026-12-03T02:02:01-05:00).
All external content is **untrusted reference material** (CONVENTIONS.md rule 6); nothing here is integrated, installed or run.

## How each row was verified (FACT sources)

- **Exists / HEAD SHA / default branch**: `git ls-remote --symref https://github.com/<repo> HEAD`, run 2026-12-03.
  `gh api repos/...` was **refused** in this session (HTTP 403 "GitHub access to this repository is not enabled for this
  session"; unauthenticated api.github.com also 403 via the proxy), so GitHub API fields (stars, releases objects) were
  not read through the API.
- **Last commit date**: `git log -1 --format=%cI` on a depth-1 clone (full clone for the four in `/home/user/external-refs`,
  blobless `--no-checkout` clone in the scratchpad for the rest).
- **License**: the repository's own license file at that HEAD (`git show HEAD:LICENSE*`), cross-checked with the npm
  registry `license` field where a package exists.
- **Releases**: `git ls-remote --tags` (latest tag) and `https://registry.npmjs.org/<pkg>` (latest version + publish date);
  weekly downloads from `https://api.npmjs.org/downloads/point/last-week/<pkg>` (read 2026-12-03).
- **Stars**: read from the github.com HTML page via WebFetch 2026-12-03 where shown; otherwise UNKNOWN.

## Table

| # | Reference | Verified | HEAD SHA (default branch) | Last commit | License | Maturity signal | Mechanism it addresses | Brain failure it could address | Adoption risk | Local clone |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | [obra/superpowers](https://github.com/obra/superpowers) — [notes](superpowers.md) | Y 2026-12-03 | `22f0b463e7a5` (main) | 2026-11-03 | MIT | 331.7k stars (page); tag v7.0.2; 39 tags | Agent skills: root-cause-first debugging, evidence-before-claims verification, subagent review loops | Premature "done"; symptom fixes; verification false positives | Low — already enabled in Brain (`.claude/settings.json:175`); prompt-level only, not enforcement | `/home/user/external-refs/superpowers` |
| 2 | [dbos-inc/dbos-transact-ts](https://github.com/dbos-inc/dbos-transact-ts) — [notes](dbos-transact-ts.md) | Y 2026-12-03 | `c01e310ab7ae` (main) | 2026-12-02 | MIT | 1.5k stars; npm `@dbos-inc/dbos-sdk` 5.7.0 (2026-11-24), 834k/wk | Postgres-checkpointed durable workflows, step output memoization, recovery of PENDING workflows, queues with concurrency/rate limits, scheduled workflows with backfill | Non-durable continuation; lost work at handoffs; cron drops | Medium-high — second scheduler + tables on the DB already saturated; rejected once in ARCHITECTURE-RECORD §129 | `/home/user/external-refs/dbos-transact-ts` |
| 3 | [temporalio/temporal](https://github.com/temporalio/temporal) + [sdk-typescript](https://github.com/temporalio/sdk-typescript) — [notes](temporal.md) | Y 2026-12-03 | server `17adf903465c`; SDK `4ae229651dc6` | 2026-12-03 / 2026-12-02 | MIT / MIT | 24.9k stars (server); server v1.32.2; npm `@temporalio/client` 1.27.0, 6.56M/wk | Durable execution via event-sourced workflow history; activity retries/timeouts/heartbeats; schedules | Same as DBOS, plus heartbeat-timeout semantics for long workers | High — separate server cluster or paid Cloud; rejected in §129 | none (not directly comparable code) |
| 4 | [stryker-mutator/stryker-js](https://github.com/stryker-mutator/stryker-js) — [notes](stryker-js.md) | Y 2026-12-03 | `8f24ef0be3a2` (master) | 2026-10-29 | Apache-2.0 | 3.5k stars; npm `@stryker-mutator/core` 10.1.1 (2026-10-23), 7.9M/wk | Mutation testing: measures whether tests detect injected faults; vitest runner, TS checker, incremental mode | Verification false positives (tests that pass whatever the code does) | Low as a dev-only tool; cost = CPU time on 1,113 test files | `/home/user/external-refs/stryker-js` |
| 5 | [chaos-mesh/chaos-mesh](https://github.com/chaos-mesh/chaos-mesh) — [notes](chaos-mesh.md) | Y 2026-12-03 | `d15bc75bcd2d` (master) | 2026-12-01 | Apache-2.0 | 8.0k stars; CNCF incubating; v2.8.9 | Kubernetes fault injection (pod/network/IO/time chaos) | Recovery-path testing | High / inapplicable — Brain runs on fly.io, not Kubernetes | none |
| 6 | [Netflix/chaosmonkey](https://github.com/Netflix/chaosmonkey) — [notes](chaosmonkey.md) | Y 2026-12-03 | `eaa28fb761c0` (master) | 2024-10-03 | Apache-2.0 | 17.3k stars; v2.1.3; 7 tags; low activity | Random instance termination, requires Spinnaker | Restart/recovery testing (concept only) | Inapplicable — requires Spinnaker | none |
| 7 | [asatarin/testing-distributed-systems](https://github.com/asatarin/testing-distributed-systems) — [notes](testing-distributed-systems.md) | Y 2026-12-03 | `918f4b5e50b4` (main) | 2026-11-22 | CC-BY-4.0 | ~2.7k stars; curated list, active | Index of approaches: Jepsen, DST, fault injection, model checking, papers | Choosing a test method for lease/handoff/recovery defects | None (reading list) | none |
| 8 | [PrimeFoldTools/andon](https://github.com/PrimeFoldTools/andon) — [notes](andon.md) | Y 2026-12-03 | `427569ea9880` (main) | 2026-12-02 | MIT | 172 stars; v0.1.2; 2 tags; young solo project | Stop-hook that blocks done-claims without bound verification evidence; defect ledger with control status | Premature "done"; "configured is not running" | Low to read; moderate to adopt (Python hooks beside Brain's Node hooks; known bypasses documented) | `/home/user/external-refs/andon` |
| 9 | [OpenAI — Harness engineering](https://openai.com/index/harness-engineering/) — [notes](harness-engineering.md) | Y 2026-12-03 (WebFetch) | n/a (article, 2026-02-11, Ryan Lopopolo) | n/a | © OpenAI (article) | Practitioner report, one team, 5 months | Repo-as-system-of-record, short agent map, mechanical invariant enforcement, background "garbage collection" agents | CLAUDE.md growth/drift; repeated defect classes | None (ideas) | none |
| 10–21 | Additional references | see [additional.md](additional.md) | | | | | | | | |

Additional references (details, SHAs and licenses in [additional.md](additional.md)): graphile-worker, pg-boss, Inngest,
Trigger.dev, Restate, PgBouncer + Supabase Supavisor docs, dependency-cruiser, cockatiel, Jepsen + Maelstrom,
Antithesis (DST), Google SRE book ch. 22 "Addressing Cascading Failures".

## Files

- [superpowers.md](superpowers.md) · [dbos-transact-ts.md](dbos-transact-ts.md) · [temporal.md](temporal.md) ·
  [stryker-js.md](stryker-js.md) · [chaos-mesh.md](chaos-mesh.md) · [chaosmonkey.md](chaosmonkey.md) ·
  [testing-distributed-systems.md](testing-distributed-systems.md) · [andon.md](andon.md) ·
  [harness-engineering.md](harness-engineering.md) · [additional.md](additional.md) · [ACCESS.md](ACCESS.md)

## Cross-cutting observations (INFERENCE unless marked)

1. **FACT** — Brain already evaluated Temporal and DBOS and decided "retain and repair; adopt no workflow engine"
   (`docs/ARCHITECTURE-RECORD.md:17995-18016`, §129, 2026-12-01). Any recommendation to adopt one must answer the three
   reasons recorded there (remote MCP-claiming workers; cluster/spend; second scheduler on the saturated DB).
2. **FACT** — Brain's queue retry backoff has no jitter (`server/repos/workQueue.ts:128-132`); SRE ch. 22 names
   randomized backoff as a retry-storm control. Whether this matters in production is UNKNOWN (no measurement read here).
3. **REPORTED** — Brain connects through the Supabase pooler in session mode with a shared limit of 15 clients
   (`docs/ARCHITECTURE-RECORD.md:4008-4041`, `:8633`); the Brain app pool defaults to 10 (`server/config.ts:81-83`, FACT).
   PgBouncer/Supavisor transaction-mode docs (additional.md) are the directly relevant external reference for
   connection-pool saturation.
4. **REPORTED** — GitHub drops scheduled workflow runs (`.github/workflows/engineering-watch.yml:30-33`: due four times,
   fired zero, 2026-12-02). DBOS (`automaticBackfill`) and graphile-worker (`fill=`/`backfillPeriod`) both treat missed
   cron ticks as data to backfill from a durable `last fired` record — the comparable design for Brain's cron drops.
5. INFERENCE — the "session declares done prematurely" failure is addressed externally only by prompt discipline
   (superpowers) and heuristic stop hooks (andon); Brain's `finish-job.mjs` (runs evidence itself) is already stricter
   than either, so the external value there is in andon's documented *bypass classes* and its defect-ledger control
   status, not in replacing Brain's hook.

## Capability matrix: owner's §9 topics → where each is addressed (INFERENCE from the notes files; nothing adopted)

| Topic | References that address it |
|---|---|
| Durable execution | DBOS, Temporal, Inngest / Trigger.dev / Restate (`additional.md`) |
| Persistent workflows | DBOS (Postgres-checkpointed workflows), Temporal (event-sourced history) |
| Transactional handoffs | DBOS (step output committed with workflow state), graphile-worker and pg-boss (job enqueued in the same Postgres transaction as the write that produces it) |
| Idempotency | DBOS (workflow id as idempotency key), Temporal (workflow id reuse policy), Brain's own §20 |
| Distributed state management | Temporal, Jepsen / Maelstrom (consistency checking) |
| Workflow recovery | DBOS (recovery of PENDING workflows on restart), Temporal (replay) |
| Resource isolation | PgBouncer / Supavisor (pool per workload), Google SRE ch. 22 |
| Backpressure | Google SRE ch. 22 (load shedding, queue limits), DBOS queues (concurrency / rate limits) |
| Circuit breaking | cockatiel (circuit breaker, bulkhead, timeout, retry policies for TS) |
| Endpoint discovery | none of the references is specific; Temporal task queues and DBOS queues route work to whichever worker polls — the nearest analogue to Brain's `NO_SURFACE_SERVES_THIS_PROJECT` routing failure. GAP: no dedicated reference prepared |
| Infrastructure lifecycle management | Chaos Mesh / Chaos Monkey (termination and recovery as a tested lifecycle), Temporal worker versioning |
| Dependency management | dependency-cruiser (module dependency rules); graphile-worker / pg-boss job dependencies |
| Reliable scheduling | DBOS scheduled workflows with backfill, Temporal schedules, pg-boss cron — all replace GitHub cron (3–43 % delivery) |
| Mutation testing | StrykerJS (vitest runner) |
| Integration verification | testing-distributed-systems index, Jepsen / Maelstrom, Antithesis (DST); Brain's own §125 rehearsal |
| Controlled failure injection | Chaos Mesh, Chaos Monkey, Antithesis |
| Architectural enforcement | dependency-cruiser; OpenAI harness engineering (mechanical invariant enforcement); Andon (stop-hook bound to evidence) |
| Systematic root-cause investigation | Superpowers `systematic-debugging`; Andon defect ledger |
