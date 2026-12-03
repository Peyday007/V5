# Database statement amplification, release-path failures, engineering critical path

Read at 2026-12-03 07:44–08:10Z. Code: `origin/production` = `53e70aa24` (07:36:57Z); the server
files read are identical to `b2cec43df`. Labels per `../CONVENTIONS.md`. Nothing here was read from
the production database. GitHub figures are REST (`gh api`), raw JSON in the session scratchpad
(`rel/`), not committed.

This file builds on `../04-architecture/database-contention.md` (topology, incident list) and
`../02-failures/git-and-deploy-statistics.md` (all-time Deploy and PR statistics). It does not repeat
them.

---

## 1. Database: statements per unit of useful work

### 1a. The two reported figures, located

| reported figure | where it lives | status | label |
|---|---|---|---|
| "~50,000 document lookups per hour" | `findDocumentByCanonicalName`, `server/repos/documents.ts:135-145`. The `COLLATE NOCASE` form scanned every document in the project, 50,000×/h at 13 s each (2026-11-05). | Fixed by #537 (`cf852ffd6`, index on `lower(canonical_name)`), #538 (`a690d24ba`, one read per name per recompute) and #542 (one batched statement per dependency check, `documents.ts:147-195`). All merged on 2026-11-05. After #538 the rate was still ~44,000/h (`documents.ts:122-127`); #542 batched it. 14 single-name call sites remain (`dependencies.ts:339,406`, `importer.ts:229,769,884,1017`, `agent/tools.ts`, `synthesis.ts:113`, `auditEngine.ts:674`, `routes/*`). Their current rate is UNKNOWN. | FACT (code, PR state); REPORTED (rates) |
| "verification path 132 of 162 statements per work-selection" | `verifierAdmission`, `server/services/research/auditAdmission.ts:211-230`. One uncached `work_items ⋈ work_leases` read per candidate, called by `claimWork`'s `admit` hook (`server/repos/workQueue.ts:625-631`) for every row of the candidate window. A refused verification stays QUEUED at the head of the queue, so every later take by the same worker reads it again. | **Not merged and not deployed.** The fix (commit `190a4dcac`) is in PR #1565: open, `mergeable_state=unstable`, Postgres check `in_progress` at 07:38Z. The production file has no `knownResearchers` (FACT, `git grep`). | FACT |
| "−81% statements per take" | PR #1565 body: measured locally on SQLite and Postgres (162 → ~30). The regression test `tests/verifierAdmissionReads.test.ts` counts only the lease read (5 repeated takes → 0 reads), not the whole take. | No production reading exists. | REPORTED |

FACT: the owner suspended the engineering program at about 06:55Z (`f3316206e`,
`objectives/programs/autonomous-engineering/CONSOLIDATION.md`). #1565 is carried there as "being settled,
justified under rule 4: the database saturation blocks both glass balls". Whether it merges is UNKNOWN.

### 1b. Where a free-lane take spends statements (FACT from code, INFERENCE for multipliers)

These paths are the ones behind the lane verdict "Brain database saturated", which is the only current
contention signal (`database-contention.md` §6.1).

1. **Each slot polls independently.** `slot()` (`freeLane/capacity.ts:656-687`) runs `takeOne`. If that claims
   nothing, it runs `takeOne({spillover:true})`, then sleeps `IDLE_SLEEP_MS = 20_000` (`capacity.ts:56`).
   There is no shared "nothing claimable" result between slots. Up to 24 slots exist (`capacity.ts:705-733`),
   so an idle lane runs up to 24 × 2 takes every 20 s. Each take repeats the same scans.
2. **Per take** (`worker.ts:3643-3815`):
   - `waitingTypes`: a GROUP BY over every claimable row (`worker.ts:3049-3058`);
   - `researchShiftsInForce`;
   - then up to 5 `ask`s, one work type each (`claimAsks`, `worker.ts:3026-3043`).
3. **Per ask, `claimWork`** (`workQueue.ts:508-748`):
   - up to 3 rounds of a window query, `ROW_NUMBER() OVER (PARTITION BY project_id, priority)` over every
     claimable row;
   - the query also carries a `liveGoalWorkItemSql()` subquery (`goals/goalWork.ts:192`);
   - pages of 8/16/32 rows. Then `admit` runs per candidate.
   - With an `admit` hook, a round that won nothing does not stop the loop (`workQueue.ts:744`).
4. **Per candidate, `admit`** (`worker.ts:3659-3760`):
   - Cached: `owningBin`, with a 10 min / 1 min TTL (`worker.ts:343-370`); `producerModels`, a 5 min snapshot
     (`worker.ts:543-583`); `failedHereBefore`, in memory (`worker.ts:3590`).
   - **Not cached:** `verifierAdmission`, one read per RESEARCH_VERIFY candidate. Also not cached:
     `planningJudgeAdmission`, `missionRequiredTier` and `passesInCurrentRound` for audit candidates
     (`auditAdmission.ts:118-185`).
5. **The declined-window fan-out.** When an ask declines ≥ `CLAIM_WINDOW = 56` rows:
   - it reads `waitingPackets`, up to 50 packets (`worker.ts:3081-3096`);
   - it then runs a **whole nested `ask` per packet** (`worker.ts:3775-3781`): another `claimWork`, with
     another window and another per-candidate admit.
   - INFERENCE: this is the multiplier that turns "150 verifications the worker researched itself" into
     132 lease reads in one take. One refused class at the head of the queue costs statements in proportion
     to the backlog, each time an idle slot polls.

INFERENCE (rests on items 1–5):
- Statements per take scale with *refused* backlog, not with claimable work.
- An idle lane with a large backlog of rows it may not take is the most expensive state per useful claim.
- That matches the readings: "saturated" with 5,355–5,576 waiting and the lane held (`database-contention.md`
  incidents 21–22).

### 1c. Other loops: frequency and measured cost

| path | frequency | statements per pass | label / source |
|---|---|---|---|
| Dispatch tick | every 10 s (`dispatch/loop.ts:171`) | About 30 passes before routing, e.g. `enforceBrainOnly`, `watchDisplacedWork`, `supersedeStaleIntents`, `touchLiveness`, `settleDeliveryProofs`, `fleetSnapshot`, rearm/reopen/revive, `resolveStrandedFactoryBins`, connector reconciliation (`loop.ts:282-640`). Then, for each claimed intent, about 6–12 statements (`loop.ts:684-1175`). Per-tick total UNKNOWN. A bin refused on every tick was counted 86,910 times (2026-10-07 → 11-23). | FACT (structure); REPORTED (`freeLane/worker.ts:407-414`) |
| Coordinator supervision | ≤ 1 per 5 min, after a settled dispatch tick (`loop.ts:1335-1346`) | It stacked statements behind a stuck tick (12-02) and was moved behind settlement in #1513. | REPORTED |
| Russell tick | every 30 s (`russell/loop.ts:184`), 57 passes, 20 deferrable | UNKNOWN | REPORTED (prior file) |
| Goal briefing (report) | per call | Bounded by a test: fewer than small + 80 statements, and fewer than 400 for one goal (`tests/goalsReadCost.test.ts:209-213`). It was about 10,000 per call before the per-kind rewrite. | FACT (budget); REPORTED (old figure) |
| Goal-plan continuation | every 5 min, about 60 goals | 70k + 70k + 48k per-opening statements in 45 min (11-30). Batched in #1397. | REPORTED |
| Claim filing (`brain_submit_claims`) | per submission | Not measured anywhere found. | UNKNOWN |

### 1d. Connection budget, from code at `53e70aa24`

| process / role | pool | source |
|---|---|---|
| App server (one Fly machine, `min_machines_running = 1`, `fly.toml:44`) | `BRAIN_DATABASE_POOL_SIZE`, default 10 (`server/config.ts:81-91`). Control plane `min(2, floor(n/2))` when n ≥ 4 (`server/db/infra.ts:213-218`). Workload = 8 (`postgres.ts:337-338`). | FACT |
| Hosted verification during Deploy (a separate node process over `flyctl ssh`) | 2 (`scripts/verify-hosted.ts:4720`) | FACT |
| Operator and workflow scripts over `flyctl ssh` | 1 each (`BRAIN_DATABASE_POOL_SIZE=1` at the call sites; see the prior file) | FACT |
| Free-lane slots | do not own connections; 3 slots per workload connection, so 24 slots on 8 (`capacity.ts:705-733`) | FACT |
| Supabase session pooler | 15 clients, measured 2026-09-20; current value UNKNOWN | REPORTED |

Arithmetic (INFERENCE):

| case | pooler clients | of 15 |
|---|---|---|
| steady state | 10 | 10 |
| during a Deploy verification | 10 + 2 | 12 |
| plus three concurrent ssh workflows | 10 + 2 + 3 | 15 |

The binding constraint for the lane is the **8 workload connections**, not the pooler. A take that spends
about 160 statements in sequence holds one of the 8 for its whole duration. The checkout queue then fills
whenever several idle slots poll at once.

### 1e. Top 3 redundant query sources a small change removes (INFERENCE; not implemented)

1. **Uncached verifier independence read (`auditAdmission.ts:217-222`).**
   - Change: merge #1565's `190a4dcac` alone (about 30 lines). It remembers a refusal per (worker, fragment).
     The refusal cannot change, because `work_leases` is append-only.
   - Better: express the rule inside the claim SQL for `RESEARCH_VERIFY`
     (`AND NOT EXISTS (SELECT 1 FROM work_items f JOIN work_leases l … WHERE l.worker_id = ?)`). Refused rows
     then never enter the window.
   - Effect: −81% statements per affected take (REPORTED, local). It also removes the trigger for item 2 on
     that class.
2. **The declined-window per-packet re-ask (`worker.ts:3775-3781`).**
   - Change: cap the nested asks, for example at 3 packets. Or skip them when every decline reason is
     worker-specific (`NOT_INDEPENDENT`, "the other free worker takes this role"), because another packet's
     rows of the same type are declined for the same reason.
   - Effect: removes up to 50 extra `claimWork` calls per ask (each a window query plus admits) per idle slot
     per 20 s. Size UNKNOWN without a tally; it is the largest multiplier in the path.
3. **Per-slot duplicate idle polling (`capacity.ts:681-682`).**
   - Change: when one slot's `takeOne` and its spillover both find nothing, mark the pool "empty until t+20 s".
     Sibling slots then sleep instead of repeating the same `waitingTypes`, window and admit scans.
     A newly enqueued item already wakes nothing today, so latency is unchanged.
   - Effect: the idle lane's claim statements fall by about the number of idle slots in a pool, for example
     ×12 down to ×1 with 12 idle slots.

---

## 2. Release path: the last 100 Deploy runs

Window: runs 46654681383 (2026-12-01T13:16:58Z) to 47059433436 (2026-12-03T07:37:20Z). All are
`workflow_dispatch` on `production`. FACT unless marked.

| conclusion | runs |
|---|---|
| success | 53 |
| failure | 34 |
| cancelled | 12 |
| in progress | 1 |

**Of the 53 successes, only 26 released.** In the other 27 the `Deploy to Fly` job was skipped because the
canonical tip moved (superseded). Four of those 27 had already passed the whole gate:

| superseded green run | gate time |
|---|---|
| 47052171627 | 20 min |
| 46811572269 | 41 min |
| 46805422363 | 51 min |
| 46789044725 | 23 min |

**The 12 cancelled runs** have no jobs. They were pending in concurrency group `brain-release`
(`cancel-in-progress: false`, `deploy.yml:83-85`) and replaced by a newer dispatch.

**Duplicate dispatches of the same SHA:**
- `08fbbbb99`: 46845013353 and 46845020174, 3 s apart;
- `e8b5993a6`: 17 s apart;
- `3a3118bdb`: twice, plus one cancelled;
- `49ed80ad5`: one failure and two cancelled.

### 2a. The 34 failures by cause

Source: the failing job, the step, and the job log (`actions/jobs/{id}/logs`). For Postgres-evidence
failures, the failing shard of the `postgres-suite.yml` run on the same SHA.

| cause | runs | detail |
|---|---|---|
| Both backends red on a real test | 14 | goalPlan ×2, tickOverlap ×2 (one SHA, dispatched twice), historicalMemory\* ×3, dispatchTickStuck + rehearsalPositive, coordinator, integrationRegistry, investmentCommitteeWorld, instructionReferee ×2, factoryPermissions |
| Postgres suite only | 10 | See the breakdown below. |
| SQLite suite only | 8 | rehearsalPositive ×2, rehearsalComparable ×2, dispatchTickStuck ×2, integrationRegistry, moneyTree |
| Deploy job, after the gate | 2 | 46726447947: the Deploy refused to roll production back, because a newer SHA had already been released (a race between dispatches). 46820639191: released, then the post-deploy pass failed "authorization checks", so the verdict was "RELEASED, VERIFICATION COULD NOT RUN". |
| flyctl / build / migration | 0 | — |

The 10 Postgres-only failures:
- airynDurability ×4. On two SHAs a re-run passed, so this test is flaky.
- rehearsalPositive + coordinator.
- rehearsalPositive.
- dispatchTickStuck.
- researchFunnelRepairs.
- freeLaneCapacity.
- **1 runner shutdown (infra)**: 46996115534 / job 143870290372, "The runner has received a shutdown signal".

By test, counting runs (a run can count twice):

| test | runs | test | runs |
|---|---|---|---|
| rehearsalPositive / rehearsalComparable | 7 | historicalMemory\* | 3 |
| dispatchTickStuck | 4 | freeLaneCapacity | 3 |
| tickOverlap | 4 | goalPlan, integrationRegistry, coordinator, instructionReferee, moneyTree | 2 each |
| airynDurability | 4 | | |

INFERENCE: tests whose names and logs show timing sensitivity (rehearsal* at 57 s per test, tick/stuck,
airyn) account for about 19 of the test-caused failure counts. The rest are real regressions merged red and
repaired after merge, e.g. #1536, #1537, #1557, #1560, #1564.

**No failure in 100 runs was caused by flyctl, the image build or a migration.** The release path's failures
are almost entirely the post-merge full gate.

### 2b. Merge → live (PRs merged into `production`, 2026-12-01 13:00Z → 12-03 07:36Z)

Method: for each merged PR, the first released Deploy run created after `merged_at` whose head contains the
merge commit (`git merge-base --is-ancestor`); latency = that run's `updated_at` − `merged_at`.

| measure | value |
|---|---|
| PRs measured | 90 (1 not yet live, 1 missing locally) |
| median | **99 min** |
| p75 | 157 min |
| p90 | 226 min |
| min / max | 33 / 260 min |
| released-run wall time (26 runs) | median 38 min, range 29–98 min |

INFERENCE: about 38 min of the median is the gate plus the deploy. About 60 min is waiting for a commit that
is both green and still the tip.

For comparison, `git-and-deploy-statistics.md` §4c gives 0.68 h (41 min) as the median over all of history,
and 0.66 h for the week of 11-30 up to 07:15Z. So this two-day window is about 2.4× slower than the history.

### 2c. PR #1562 → #1564: why the new selection missed the test

FACT:
1. #1562 (merged 05:27:50Z, `fe2099518`) changed `package.json` `test:pg` to
   `scripts/test-impacted.mjs --postgres`, and added `postgres-impacted.yml`.
2. On #1562 itself, the new PR check (run 47041490108) selected 6 Postgres-reaching tests (engineering\*,
   factoryRelease, integrationRegistry) and passed in 2.5 min. The session's local `test:impacted` ran 14 files.
3. `tests/factoryPermissions.test.ts:81` asserted
   `pkg.scripts['test:pg']).toContain('scripts/test-postgres.sh run')`, reading `package.json` with
   `fs.readFileSync`.
4. That test failed on both backends:
   - Postgres suite 47042760993, shard 1 (job 144034975177, 05:45:59Z);
   - Deploy 47042802741, SQLite shard 4.
   Production stayed on `db70d58` (released 05:29:40Z).
5. #1564 (opened 06:41:51Z, merged 06:42:41Z) changed the assertion. #1563 (same fix from another branch)
   was closed unmerged.

Why the selection missed it — two independent gaps:
1. **The text-read rule did not cover root files.** `scripts/test-impacted.mjs:155` (production) adds a
   "source-text" edge only for `readFileSync('server|scripts|client|bench|.github/…')`. A root-level
   `package.json` read was invisible, so neither the SQLite nor the Postgres selection included the test.
   - This rule had been added at 03:34Z the same morning (#1557, `b2125e1c8`) after the identical failure
     shape on `instructionReferee.test.ts` (Deploy 47017058471).
   - The fix for root files (`4c66d3172`) is in **unmerged** #1565. FACT: the gap is still open on
     `production`.
2. **The Postgres gate filters to tests that reach `server/db/` by design** (`test-impacted.mjs:188-197`).
   `factoryPermissions.test.ts` imports only `node:fs` and `vitest`. INFERENCE: even with the root-file rule,
   the PR check would not run it. Only the SQLite `test:impacted` would, and that runs in the session, not as
   a PR check.

Cost:
- #1562's merge → live was 138 min (released by 47054755015 at 07:46:19Z).
- The fix's own green Deploy (47052171627) was superseded by #1566, merged one minute before it finished.
  It deployed nothing. Its 20-minute gate was spent, and the next release took 43 more minutes.

---

## 3. Engineering critical path: 5 recent session corrections

Columns:
- **first commit**: the earliest author date among the PR's non-merge commits. This is a lower bound on
  work start; sessions commit just before pushing.
- **trigger**: the red that prompted the fix, where there was one.

| PR | what | trigger (red) | first commit | PR open | merged | live (Deploy run) |
|---|---|---|---|---|---|---|
| #1513 | Coordinator supervision only after a tick settles | — | 08:26:25 | 08:26:28 | 08:50:06 (+24 m) | 10:22:31 (46853985545), **+92 m** |
| #1537 | dispatchTickStuck test fix | PG shard 5 red 16:23:50 (46922398884) | 16:58:46 | 16:58:50 | 16:58:57 | 19:00:34 (46933029002, **attempt 2**), **+121 m** |
| #1548 | Dispatch backoff keeps its intent | — | 22:51:21 | 22:51:42 | 00:05:17 (+74 m) | 00:41:57 (47000328314), +36 m |
| #1557 | Restore the canonical gate | Deploy 47017058471 red 02:34:19; PG 02:30:49 | 02:39:26 | 02:44:11 | 03:34:43 (+50 m, 10 commits) | 04:43:52 (47033276333), +69 m |
| #1564 | factoryPermissions guard | PG 05:45:59; Deploy 05:50:36 | 05:29:48 | 06:41:51 | 06:42:41 | 07:46:19 (47054755015), +63 m |

Where the wall clock goes (INFERENCE from the table):

| stage | time | note |
|---|---|---|
| red → fix PR open | 35–56 min | Only partly visible. The session reads logs, reproduces and fixes. |
| PR open → merge | 0–74 min (median 7 s) | The PR is not a gate. #1548's and #1557's 50–74 min are commits added while open. |
| merge → live | 36–121 min (median 69 m) | The largest stage in 4 of 5 cases. |

Within merge → live:
- about 30–40 min is the gate itself;
- the rest is waiting on a red or superseded tip (#1564, #1537);
- one release needed a manual re-run (#1537, attempt 2);
- one first had to wait 54 min for a Deploy to be dispatched at all (#1513: merged 08:50, but its SHA's
  Deploys at 08:50 failed on flaky airynDurability, and the re-dispatch came at 09:44).

`release-on-push.yml` (from #1562, three runs at the time of the prior file) now dispatches Deploy on push.
Its effect on the dispatch gap is UNKNOWN; there are too few runs.

---

## 4. The three smallest changes with the largest effect (INFERENCE; ranked; none implemented)

1. **Merge the verifier-refusal cache alone** (`190a4dcac` from #1565, about 30 lines plus its test). Better
   still, move the independence predicate into the RESEARCH_VERIFY claim SQL.
   - Effect: removes 132 of 162 statements per affected take (REPORTED, local), on the path behind the
     current "saturated" verdict.
2. **Stop idle slots repeating each other, and cap the declined-window per-packet re-ask** (`capacity.ts:681`,
   `worker.ts:3775-3781`): one pool-wide "empty until t+20 s" flag, and at most 3 nested packet asks.
   - Effect: the idle-lane claim load drops by roughly the number of idle slots. The up-to-50× per-ask
     fan-out is removed.
3. **Release path:**
   - (a) Extend the text-read edge to root files (`4c66d3172`, 3 lines). It is unmerged, and the same class
     broke the gate twice on 12-03.
   - (b) When a fully green Deploy is superseded only by commits whose own Deploy is still running, release
     the green SHA (forward-only; the rollback guard already exists) instead of skipping it.
   - Effect: four green runs in 100 deployed nothing. The median 99 min merge → live is dominated by waiting
     for a commit that is both green and the tip. Trade-off: one extra restart per such release (boot load,
     `database-contention.md` §6.4).

## 5. Not established

- Per-statement production tallies, current pool depth, the pooler limit and the production
  `BRAIN_DATABASE_POOL_SIZE` (no production reading was taken).
- Claim filing's statement cost.
- The dispatch tick's per-tick total.
- Whether the timing-sensitive tests fail through load or through logic. Only airynDurability is shown to
  pass on re-run.
