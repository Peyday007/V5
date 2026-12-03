# Git, PR and workflow-run statistics (2026-08-18 → 2026-12-03)

Labels per `../CONVENTIONS.md`. Every number below is **FACT** unless marked otherwise: it is the
output of a script in `../10-experiments/scripts/gitstats/` run on 2026-12-03 ~07:15Z against

- git: `production` = `b2cec43df` (2026-12-03T07:02:01Z), the branch named in `.github/CANONICAL_BRANCH`
  (that file was created at `42de0531b`, 2026-09-11T00:51Z; before it, releases came from
  `claude/zealous-hypatia-78a2yp` — REPORTED, `docs/ARCHITECTURE-RECORD.md:4917`).
- GitHub REST (`gh api`, `per_page=100&page=N`): all 1,566 PRs; every run of `deploy.yml` (1,574),
  `postgres-suite.yml` (1,840), `postgres-impacted.yml` (6), `release-on-push.yml` (3) and of the 11
  workflows with a `schedule:` trigger (complete histories, no 60-day truncation was needed).
  Raw JSON cached in the session scratchpad (`gitstats/`), not committed.

Reproduce (≈ 110 REST calls, < 3 min):

```
S=objectives/programs/brain-final-investigation/10-experiments/scripts/gitstats; D=/some/scratch/dir
$S/fetch-prs.sh $D
$S/fetch-runs.sh $D deploy.yml postgres-suite.yml release-on-push.yml postgres-impacted.yml agentrx.yml \
  cheap-lane.yml engineering-cycle.yml engineering-watch.yml evolution-eval.yml expansion-outreach.yml \
  factory-release.yml integrations.yml launch.yml neighbor-card.yml production-guard.yml
node $S/git-stats.mjs . production 2026-11-03T00:00:00Z     # §1 commits, §2 reverts, §3 hot spots, §6 churn, §7 merges
node $S/pr-stats.mjs $D 2026-12-03T07:15:00Z                # §1 PRs, §2 revert PRs, §7 concurrency
node $S/runs-stats.mjs $D . production 2026-12-03T07:15:00Z # §4 Deploy, Postgres suite, schedules
node $S/size-over-time.mjs . production 2026-08-23 2026-08-31 2026-09-15 2026-09-30 2026-10-15 2026-10-31 2026-11-15 2026-11-30 2026-12-03  # §5, §6
```

Weeks are ISO weeks starting Monday, UTC, labelled by the Monday. Commit weeks use committer date.

---

## 0. Headline numbers

| measure | value |
|---|---|
| commits reachable from `production` | 5,883 (4,205 non-merge, 1,678 merge) |
| merge commits by kind | 632 "Merge pull request", 373 "Merge remote-tracking branch", 91 "Merge branch", 82 other |
| PRs | 1,566 (#1–#1566): 1,415 merged, 80 closed unmerged, 71 open |
| PRs by head prefix | `claude/*` 1,199 (1,165 merged); `factory/*` 244 (140 merged, 56 closed, 48 open); other 123 (110 merged) |
| PR open → merge | median 0.00 h, p75 0.33 h, p90 1.15 h |
| fix-class share (broad rule) | 10.3 % of non-merge commits; 12.2 % of merged PR titles |
| reverts on `production` | 10 commits (9 genuine reverts + 1 revert-of-revert); 5 revert PRs merged, 5 open |
| Deploy runs (all) | 1,574: 969 success, 492 failure, 112 cancelled, 1 running → **33.7 % failure rate** |
| Deploy on `production` | 1,405: 836 / 463 / 105 / 1 → **35.6 %**; 204 red streaks; longest 206.4 h |
| merge → successful Deploy | median 0.68 h, p90 5.05 h (1,359 PRs measured) |
| Postgres suite on `production` | 1,588: 1,031 / 142 failure / 413 cancelled → 12.1 % failure rate |
| scheduled runs delivered vs cron | 3.4 %–42.9 % of expected fires (≈ 3 runs/day/workflow whatever the cron) |
| size at `b2cec43df` | server 561,645 LOC; tests 349,917; docs 658,798 lines (1,432 files, 44.2 MB) |

---

## 1. Volume and fix share

**Classification rule (commits, `git-stats.mjs`; PR titles, `pr-stats.mjs`).** A non-merge commit is
*fix* if its subject matches, case-insensitively,
`\b(fix(es|ed|ing)?|repair…|revert…|hotfix|guard…|restore…|regression|broken|bug|crash…|unblock…|rollback|roll back|correct…|stop(s|ped)? .*(fail|loop|crash|leak|hang|stall)|deadlock|leak(s)?|race)\b`
(exact regex `FIX_RE` in the script). Otherwise *docs/record* if every changed file is under `docs/`,
`objectives/` or is `*.md`, or the subject starts with Record/Work record/Docs/Consolidation/Report/Audit.
Everything else is *other* ("capability or maintenance"). Subjects here are prose, not Conventional
Commits, so this is a lexical proxy. Sensitivity: a narrow rule `\b(fix(es|ed)?|revert|hotfix|repair)\b`
matches 257 commits (6.1 %) instead of 433 (10.3 %). **INFERENCE:** the true repair share is
under-counted by both rules, because many repairs are written as statements ("A claim is its owner's…")
— treat 6–10 % as a floor.

### 1a. Commits per week (`production`)

| week | commits | non-merge | fix | docs/record | other | fix share | "Merge pull request" commits |
|---|---|---|---|---|---|---|---|
| 08-17 | 65 | 65 | 4 | 6 | 55 | 6.2% | 0 |
| 08-24 | 132 | 132 | 15 | 28 | 89 | 11.4% | 0 |
| 08-31 | 159 | 159 | 14 | 50 | 95 | 8.8% | 0 |
| 09-07 | 443 | 374 | 26 | 85 | 263 | 7.0% | 2 |
| 09-14 | 370 | 303 | 19 | 62 | 222 | 6.3% | 11 |
| 09-21 | 455 | 331 | 25 | 100 | 206 | 7.6% | 13 |
| 09-28 | 140 | 96 | 10 | 13 | 73 | 10.4% | 3 |
| 10-05 | 255 | 149 | 15 | 11 | 123 | 10.1% | 55 |
| 10-12 | 194 | 132 | 11 | 30 | 91 | 8.3% | 37 |
| 10-19 | 140 | 92 | 5 | 14 | 73 | 5.4% | 38 |
| 10-26 | 100 | 99 | 9 | 13 | 77 | 9.1% | 0 |
| 11-02 | 320 | 284 | 33 | 27 | 224 | 11.6% | 23 |
| 11-09 | **1,480** | 839 | 114 | 69 | 656 | 13.6% | 251 |
| 11-16 | 669 | 468 | 62 | 6 | 400 | 13.2% | 61 |
| 11-23 | 462 | 341 | 23 | 39 | 279 | 6.7% | 61 |
| 11-30 (3 days) | 499 | 341 | 48 | 57 | 236 | 14.1% | 77 |
| **total** | 5,883 | 4,205 | 433 (10.3%) | 610 (14.5%) | 3,162 (75.2%) | | 632 |

Note: week 10-26 has 98 merged PRs but 0 "Merge pull request" commits — those PRs were squash/rebase
merged (FACT: 1,415 merged PRs vs 632 merge-PR commits).

### 1b. PRs per week (GitHub API; merged = by `merged_at` week)

| week | opened | merged | merged, fix-class title | fix share | merged from `factory/*` | closed unmerged |
|---|---|---|---|---|---|---|
| 09-07 | 3 | 2 | 0 | 0.0% | 0 | 0 |
| 09-14 | 16 | 14 | 0 | 0.0% | 0 | 0 |
| 09-21 | 37 | 17 | 0 | 0.0% | 2 | 0 |
| 09-28 | 64 | 19 | 3 | 15.8% | 10 | 0 |
| 10-05 | 64 | 60 | 8 | 13.3% | 4 | 1 |
| 10-12 | 46 | 46 | 4 | 8.7% | 3 | 0 |
| 10-19 | 68 | 62 | 2 | 3.2% | 0 | 0 |
| 10-26 | 101 | 98 | 9 | 9.2% | 8 | 1 |
| 11-02 | 223 | 218 | 24 | 11.0% | 11 | 55 |
| 11-09 | **331** | **314** | 53 | 16.9% | 54 | 9 |
| 11-16 | 289 | 265 | 24 | 9.1% | 34 | 9 |
| 11-23 | 149 | 141 | 12 | 8.5% | 10 | 1 |
| 11-30 (3 days) | 175 | 159 | 34 | **21.4%** | 4 | 4 |

PR merge latency (created → merged): median 0.00 h, p75 0.33 h, p90 1.15 h. **INFERENCE:** most PRs are
opened and merged by the same session in one motion; a PR is a merge vehicle, not a review gate.

---

## 2. Reverts

Method: commits on `production` whose subject begins `Revert` or whose body contains
`This reverts commit X`; time-to-revert = revert committer time − X committer time (`git-stats.mjs`).
PRs: titles matching `^revert|rollback|roll back` (`pr-stats.mjs`).

| revert commit | time (UTC) | what it reverted | reverted change landed | time-to-revert | cause stated in the revert (REPORTED from its message) |
|---|---|---|---|---|---|
| `2069e67da` (PR #1536) | 12-02 16:06 | `17db88b05` "capability-07-unfulfillable-leads: server-side engineering fix (watch, unreviewed)" | 12-02 12:55 | 3.2 h | failed `tests/investmentCommitteeWorld`, "blocks every Deploy" (Deploy run 46908494147) |
| `7e9275153` (PR #1116) | 11-18 23:06 | `be9cf9986` Construction cap P4 rework (#1114) | 11-18 22:21 | 0.8 h | "CI re-read still composed a different set" |
| `9d110770f` (PR #1113) | 11-18 21:11 | `6954d9c58` Construction cap P4 (#1105) | 11-18 20:21 | 0.8 h | "a re-read must read the same plan" |
| `90232cb2c` | 11-14 11:19 | cashHttp assertion change (no trailer) | — | UNKNOWN | superseded by #885 |
| `601373b0f` | 11-12 03:08 | `49f0892d1` Free lane pool-share cap | 11-12 03:07 | 0.0 h | (none given; same-session undo) |
| `fabd5b20f` | 11-12 00:04 | `78b995ac4` (the revert of #758) | 11-11 20:01 | 4.1 h | revert-of-revert: #758 re-applied |
| `78b995ac4` (PR #761) | 11-11 20:01 | PR #758 (Factory campaign fcp_e60b337d) | — | UNKNOWN (no trailer) | merged by mistake (wrong PR number); goalPlan statement budget 159 > 120 |
| `dd1906057` (via factory PR #609) | 11-07 22:06 | `badbbb25` (PR #597) source-type refusal re-ask | — | UNKNOWN (no trailer) | Factory regression detector: owner interventions/day regressed (z = 2.27) |
| `7666246bc` (PR #158) | 10-08 20:12 | PR #156 cash commercial screening | — | minutes (PR #158 created 20:10:33Z) | merged by mistake (PR number typo) |
| `636155e20` | 09-17 11:18 | an audit transport on a branch | — | UNKNOWN | cleanup, not a defect revert |

Open, unmerged Factory revert PRs ("Revert the Brain improvement merged as…"): #1119 (11-19), #1176
(11-20), #1310 (11-25), #1380 (11-28); also #1565 is open (title mentions "rollback 403").

**Counts (FACT):** 9 revert commits of earlier changes (excluding the revert-of-revert), in 5 distinct
incidents after 2026-11-07 that reached `production` and broke a gate (#597, #758, #1105, #1114,
17db88b05) plus 2 mis-merges (#156, #758 — #758 counted in both). Measured time-to-revert where a
trailer exists: 0.0–4.1 h. **INFERENCE:** three of the ten reverts were caused by a merge of the wrong
or an unreviewed change by an agent session (#156, #758, 17db88b05), not by a failing test being missed.

---

## 3. Churn hot spots (server/, excluding `*.test.ts`)

Method: count of non-merge commits on `production` whose `--numstat` touches the file
(`--no-renames`, so a rename starts a new history). Recent window = since 2026-11-03 (2,169 commits).
"Fix commits" = the 433 fix-class commits of §1.

| rank | all time | n | since 11-03 | n | in fix commits | n | fix / all for that file |
|---|---|---|---|---|---|---|---|
| 1 | server/domain/types.ts | 188 | server/services/goals/plan.ts | 149 | server/services/improvement/loop.ts | 15 | 36.6% |
| 2 | server/services/goals/plan.ts | 172 | server/services/freeLane/worker.ts | 100 | server/services/goals/plan.ts | 14 | 8.1% |
| 3 | server/services/russell/loop.ts | 133 | server/services/cash/goalScenario.ts | 92 | server/repos/bins.ts | 12 | 14.1% |
| 4 | server/services/cash/goalScenario.ts | 106 | server/services/planning/sessionPlanning.ts | 75 | server/domain/types.ts | 11 | 5.9% |
| 5 | server/services/freeLane/worker.ts | 100 | server/services/cash/construct.ts | 68 | server/services/research/packetRunner.ts | 11 | 14.5% |
| 6 | server/services/cash/discovery.ts | 92 | server/services/cash/discovery.ts | 51 | server/services/planning/sessionPlanning.ts | 10 | 13.3% |
| 7 | server/repos/bins.ts | 85 | server/services/russell/loop.ts | 45 | server/services/russell/loop.ts | 10 | 7.5% |
| 8 | server/services/cash/operate.ts | 77 | server/services/goals/portfolio.ts | 43 | server/services/factory/ownership.ts | 10 | **66.7%** |
| 9 | server/services/research/packetRunner.ts | 76 | server/domain/types.ts | 43 | server/services/engineering/watchdog.ts | 9 | 24.3% |
| 10 | server/services/planning/sessionPlanning.ts | 75 | server/services/improvement/loop.ts | 41 | server/services/factory/repair.ts | 9 | **52.9%** |
| 11 | server/repos/research.ts | 74 | server/services/engineering/watchdog.ts | 36 | server/services/dispatch/loop.ts | 8 | 14.3% |
| 12 | server/services/cash/construct.ts | 74 | server/services/cash/operate.ts | 35 | server/domain/sessionPlanning.ts | 8 | 25.8% |
| 13 | server/services/factory/remoteLoop.ts | 63 | server/services/freeLane/capacity.ts | 34 | server/services/freeLane/worker.ts | 8 | 8.0% |
| 14 | server/services/cash/validation.ts | 63 | server/services/goals/pathways.ts | 33 | server/services/quant/knowledge.ts | 8 | 25.0% |
| 15 | server/services/dispatch/loop.ts | 56 | server/domain/sessionPlanning.ts | 31 | server/services/feeds/run.ts | 8 | 23.5% |
| 16 | server/services/bins/service.ts | 50 | server/services/goals/routeProposal.ts | 30 | server/services/planning/planningMeter.ts | 7 | 33.3% |
| 17 | server/index.ts | 47 | server/services/quant/knowledge.ts | 30 | server/services/factory/remoteLoop.ts | 7 | 11.1% |
| 18 | server/mcp/researchTools.ts | 46 | server/repos/research.ts | 29 | server/services/goals/pathways.ts | 6 | 18.2% |
| 19 | server/services/goals/portfolio.ts | 43 | server/mcp/planningTools.ts | 29 | server/services/cash/goalScenario.ts | 6 | 5.7% |
| 20 | server/services/improvement/loop.ts | 41 | server/services/goals/reconstruction.ts | 29 | server/services/cash/discovery.ts | 6 | 6.5% |

### Modules "fixed" repeatedly (module = `server/<a>/<b>/` or the file)

| module | fix commits | all commits | fix share |
|---|---|---|---|
| server/services/factory/ | 45 | 263 | 17.1% |
| server/services/cash/ | 42 | 596 | 7.0% |
| server/services/goals/ | 40 | 387 | 10.3% |
| server/services/research/ | 30 | 248 | 12.1% |
| server/services/improvement/ | 22 | 58 | **37.9%** |
| server/services/quant/ | 22 | 125 | 17.6% |
| server/services/russell/ | 18 | 274 | 6.6% |
| server/services/planning/ | 14 | 87 | 16.1% |
| server/services/freeLane/ | 13 | 136 | 9.6% |
| server/repos/bins.ts | 12 | 85 | 14.1% |
| server/services/operator/ | 11 | 79 | 13.9% |
| server/services/feeds/ | 11 | 74 | 14.9% |
| server/services/dispatch/ | 10 | 97 | 10.3% |
| server/services/engineering/ | 9 | 41 | 22.0% |
| server/services/selfmodel/ | 9 | 21 | **42.9%** |
| server/services/fleet/ | 8 | 50 | 16.0% |

**INFERENCE:** the self-improvement/autonomy machinery (`improvement/`, `selfmodel/`, `factory/`,
`engineering/`) has the highest fix share (17–43 %), i.e. the subsystems meant to make Brain repair
itself are the ones most often repaired. `goals/plan.ts` is the single most-edited file of the last
30 days (149 commits ≈ 5/day) — a change magnet, though only 8 % of its commits are fix-class.

---

## 4. Workflows

### 4a. Deploy (`deploy.yml`, `workflow_dispatch` only for all 1,574 runs)

Method: run `conclusion` per ISO week of `created_at`; failure rate = failure / (success + failure);
cancelled excluded. Only the latest attempt of a re-run is visible through the runs list (UNKNOWN: how
many earlier attempts were re-run). Before 09-11 the branch was `claude/zealous-hypatia-78a2yp`
(159 runs: 127 / 26 / 6) and 9 runs came from other branches.

| week | runs (all) | success | failure | cancelled | failure rate | of which on `production` |
|---|---|---|---|---|---|---|
| 08-24 | 65 | 48 | 17 | 0 | 26.2% | 0 |
| 08-31 | 45 | 38 | 6 | 1 | 13.6% | 0 |
| 09-07 | 112 | 91 | 13 | 8 | 12.5% | 53 (13.7%) |
| 09-14 | 60 | 10 | 45 | 5 | **81.8%** | 60 |
| 09-21 | 89 | 21 | 47 | 21 | 69.1% | 89 |
| 09-28 | 22 | 8 | 14 | 0 | 63.6% | 22 |
| 10-05 | 52 | 26 | 21 | 5 | 44.7% | 52 |
| 10-12 | 42 | 13 | 26 | 3 | 66.7% | 42 |
| 10-19 | 52 | 18 | 31 | 3 | 63.3% | 52 |
| 10-26 | 80 | 24 | 48 | 8 | 66.7% | 80 |
| 11-02 | 196 | 147 | 41 | 8 | 21.8% | 196 |
| 11-09 | 294 | 189 | 90 | 15 | 32.3% | 294 |
| 11-16 | 196 | 152 | 26 | 18 | 14.6% | 196 |
| 11-23 | 110 | 90 | 17 | 3 | 15.9% | 110 |
| 11-30 (3 days) | 159 | 94 | 50 | 14 | 34.7% | 159 |
| **total** | 1,574 | 969 | 492 | 112 | **33.7%** | 1,405 (35.6%) |

From 09-14 to 11-01 the canonical Deploy failed more often than it succeeded in every week but one
(10-05). Successful Deploy wall time: median 26.2 min, p90 42.9 min. On `production`, 1,405 runs cover
1,287 distinct SHAs; 104 SHAs ran more than once, 19 SHAs succeeded more than once, 29 SHAs failed and
then succeeded on the same SHA (**INFERENCE:** flaky test or infrastructure failure — a re-dispatch with
no code change fixed it).

### 4b. Red streaks on `production` (consecutive failed Deploy runs; cancelled runs neither break nor extend)

204 streaks. Top by length / duration:

| failed runs | distinct SHAs | first failed run (id, time) | first failed SHA | next success run (id, time) | red for |
|---|---|---|---|---|---|
| 44 | 41 | 39568951435, 10-21 08:23 | `827d81f1d` (merge #270) | 40967786418, 10-29 22:46 (`88d7c9cde`, #334 "…industry-angle test is deterministic") | **206.4 h (8.6 days)** |
| 44 | 43 | 35236117130, 09-17 14:49 | `6b8d34f67` | 35558774398, 09-21 05:13 | 86.4 h |
| 21 | 19 | 38261724350, 10-12 14:16 | `dcee3e736` | 38968867822, 10-16 22:00 (`4f6ecb3aa`, merge #217) | 103.7 h |
| 12 | 11 | 35930072296, 09-23 22:45 | | 35993156347, 09-24 12:00 | 13.3 h |
| 10 | 9 | 43406666565, 11-13 10:07 | | 43566591843, 11-14 07:04 | 21.0 h |
| 8 | 7 | 41175178800, 10-31 06:05 | | 41247047338, 10-31 22:33 | 16.5 h |
| 3 | — | 36848138527, 10-01 10:16 | | 10-03 00:28 | 38.2 h |

**INFERENCE (rests on the table):** for ≈16.5 of the 48 days between 09-17 and 11-04 (86.4 + 103.7 + 206.4 h) nothing merged to
`production` could be released, while merging continued (41–44 distinct SHAs failed per long streak).
The 10-21 → 10-29 streak ended with a test-determinism commit, i.e. the gate itself was red for 8.6 days.

### 4c. Merge → successful Deploy

Method: for each PR merged into `production` (1,410), find the first successful `production` Deploy
created after `merged_at` whose `head_sha` is at or after the merge commit on
`git rev-list --first-parent production`; latency = that run's `updated_at` − `merged_at`.
1,359 measured; 50 merge SHAs not on the first-parent chain (rebase/fast-forward merges) skipped; 1 had no later
successful Deploy containing it at fetch time (07:15Z).

| merged in week | PRs | median h | p90 h |
|---|---|---|---|
| 09-14 | 7 | 51.16 | 78.22 |
| 09-21 | 5 | 33.28 | 34.02 |
| 09-28 | 9 | 7.92 | 10.32 |
| 10-05 | 58 | 1.31 | 8.16 |
| 10-12 | 45 | 3.74 | 77.76 |
| 10-19 | 62 | 4.08 | **179.61** |
| 10-26 | 98 | 5.04 | 63.80 |
| 11-02 | 218 | 0.43 | 1.30 |
| 11-09 | 292 | 0.47 | 1.85 |
| 11-16 | 265 | 0.65 | 1.38 |
| 11-23 | 140 | 0.89 | 1.98 |
| 11-30 | 158 | 0.66 | 1.63 |
| **all** | 1,359 | **0.68** | **5.05** (p75 1.35, max 206.4) |

### 4d. Postgres suite (`postgres-suite.yml`) on `production`

1,588 runs (1,556 `push`, 32 `workflow_dispatch`): 1,031 success, 142 failure, **413 cancelled**
(26 %, superseded by a newer push — concurrency cancel), 2 running. Failure rate 12.1 %. 1,577
distinct SHAs; no SHA passed twice (consistent with the "never twice on a passed SHA" rule).
Successful wall time median 22.3 min, p90 43.9 min.

| week | runs | success | failure | cancelled | failure rate |
|---|---|---|---|---|---|
| 09-07 | 84 | 49 | 4 | 31 | 7.5% |
| 09-14 | 65 | 48 | 1 | 16 | 2.0% |
| 09-21 | 99 | 42 | 6 | 51 | 12.5% |
| 09-28 | 26 | 15 | 1 | 10 | 6.3% |
| 10-05 | 59 | 21 | 5 | 33 | 19.2% |
| 10-12 | 55 | 40 | 9 | 6 | 18.4% |
| 10-19 | 62 | 52 | 8 | 2 | 13.3% |
| 10-26 | 98 | 81 | 8 | 9 | 9.0% |
| 11-02 | 216 | 180 | 12 | 24 | 6.3% |
| 11-09 | 282 | 188 | 34 | 60 | 15.3% |
| 11-16 | 250 | 167 | 29 | 54 | 14.8% |
| 11-23 | 133 | 92 | 4 | 37 | 4.2% |
| 11-30 | 159 | 56 | 21 | 80 | 27.3% |

**INFERENCE:** in 09-14 … 10-26 the Postgres suite was mostly green (2–19 %) while the SQLite Deploy
was mostly red (45–82 %); the long red periods were not Postgres-only failures. The cause of the
divergence is UNKNOWN here (job-level logs not fetched).

New on 2026-12-03 (FACT): `release-on-push.yml` 3 runs, 3 success; `postgres-impacted.yml` 6 runs
(`pull_request`), 4 success, 1 cancelled, 1 running.

### 4e. Scheduled workflows: delivered vs expected

Method: expected = number of cron fire times (cron string(s) in the file at `b2cec43df`) in the window
from the last commit that changed a `cron:` line (`git log -1 -G cron:`), capped at 30 days, to
2026-12-03T07:15Z; observed = runs with `event=schedule` in that window.

| workflow | cron | window start | expected | observed | delivered | median gap (min) | max gap (min) |
|---|---|---|---|---|---|---|---|
| factory-release.yml | `7,22,37,52 * * * *` | 11-03 07:15 | 2,880 | 99 | **3.4%** | 426 | 1,309 |
| evolution-eval.yml | `13,43 * * * *` ; `27 */6 * * *` | 11-16 00:51 | 898 | 78 | 8.7% | 304 | 897 |
| integrations.yml | `7 * * * *` | 11-11 18:58 | 517 | 61 | 11.8% | 484 | 1,325 |
| neighbor-card.yml | `17 * * * *` | 11-11 08:42 | 526 | 62 | 11.8% | 493 | 1,212 |
| launch.yml | `17 * * * *` | 11-11 06:55 | 528 | 63 | 11.9% | 488 | 1,383 |
| expansion-outreach.yml | `47 * * * *` | 11-11 08:46 | 527 | 64 | 12.1% | 471 | 1,300 |
| cheap-lane.yml | `41 * * * *` | 11-05 07:06 | 672 | 86 | 12.8% | 448 | 1,301 |
| production-guard.yml | `17 * * * *` | 11-03 07:15 | 720 | 92 | 12.8% | 457 | 1,212 |
| engineering-cycle.yml | `41 */6 * * *` | 11-22 03:46 | 45 | 19 | 42.2% | 727 | 1,463 |
| agentrx.yml | `41 */6 * * *` | 11-19 07:03 | 56 | 24 | 42.9% | 728 | 1,463 |
| engineering-watch.yml | `23 */3 * * *` | 12-02 10:19 | 7 | **0** | 0.0% | — | — |

Scheduled runs per week, all time (event=schedule):

| week | production-guard (hourly) | factory-release (15 min) | cheap-lane (hourly) | evolution-eval (30 min) | engineering-cycle (6 h) | launch (hourly) | integrations (hourly) |
|---|---|---|---|---|---|---|---|
| 09-07 | 18 | | | | | | |
| 09-14 | 40 | | | | | | |
| 09-21 | 37 | | | | | | |
| 09-28 | 31 | | | | | | |
| 10-05 | 29 | 15 | | | | | |
| 10-12 | 36 | 42 | | | | | |
| 10-19 | 36 | 42 | | | | | |
| 10-26 | 31 | 34 | | | | | |
| 11-02 | 25 | 28 | 14 | | | | |
| 11-09 | 25 | 26 | 25 | | | 17 | 15 |
| 11-16 | 22 | 24 | 23 | 36 | 2 | 22 | 22 |
| 11-23 | 19 | 20 | 19 | 34 | 14 | 19 | 20 |
| 11-30 (2.3 days) | 5 | 5 | 5 | 8 | 3 | 5 | 4 |

**FACT:** every hourly-or-faster schedule in this repository is delivered at roughly the same rate,
3 ± 1 runs per day per workflow (median gap 5–8 h), independent of whether its cron asks for 24 or 96
runs a day, and that rate has declined from ~5.7/day (09-14) to ~2.7/day (11-23). On 12-01 and 12-02
the hourly workflows received 1–2 scheduled runs each. **INFERENCE:** any design that relies on a
GitHub cron for liveness (Factory release every 15 min, production guard hourly, engineering watch every
3 h) is in practice running every 5–8 hours with gaps up to 23 h; the repo's own comments already note
this (REPORTED: `.github/workflows/engineering-watch.yml:30`, `evolution-eval.yml:33`).
`factory-release.yml` gets most of its runs from `pull_request_target` (1,643) and `workflow_run`
(1,116) rather than schedule (236).

---

## 5. Size of the system

Method: last first-parent commit of `production` before each date 23:59:59Z; LOC = newline count of
text files via `git grep -I -c '' <sha> -- <dir>/` (binary excluded); counts via `git ls-tree -r`.
Test files = `*.test.ts(x)` anywhere.

| date | sha | server | client | tests | scripts | .github | docs (lines) | objectives (lines) | SQLite migr. | PG migr. | test files | workflows | server .ts files | CLAUDE.md lines |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 08-23 | `d2ef71b39` | 40,713 | 10,323 | 11,782 | 0 | 0 | 282 | 0 | 12 | 0 | 24 | 0 | 105 | 459 |
| 08-31 | `2460be34a` | 71,491 | 10,775 | 27,865 | 4,589 | 554 | 9,599 | 0 | 23 | 14 | 43 | 3 | 171 | 876 |
| 09-15 | `4fab57dda` | 158,726 | 22,865 | 87,669 | 26,296 | 2,286 | 32,563 | 55 | 60 | 51 | 136 | 16 | 330 | 4,098 |
| 09-30 | `cc924ab32` | 278,046 | 34,726 | 153,541 | 35,292 | 4,479 | 46,834 | 2,993 | 99 | 90 | 243 | 27 | 569 | 12,447 |
| 10-15 | `014d9253b` | 314,493 | 38,673 | 185,183 | 39,561 | 5,645 | 49,419 | 3,683 | 117 | 108 | 315 | 30 | 643 | 13,944 |
| 10-31 | `01f77078d` | 345,879 | 40,906 | 200,237 | 41,472 | 6,590 | 51,135 | 4,302 | 132 | 123 | 376 | 33 | 721 | 14,611 |
| 11-15 | `f76dbc783` | 472,439 | 45,711 | 277,282 | 48,264 | 8,264 | 76,957 | 13,206 | 155 | 146 | 766 | 40 | 996 | 478 |
| 11-30 | `2c4241979` | 547,753 | 45,711 | 341,714 | 56,130 | 9,782 | 658,446 | 24,742 | 165 | 156 | 1,066 | 45 | 1,098 | 511 |
| 12-03 | `b2cec43df` | **561,645** | 45,711 | **349,917** | 58,266 | 10,252 | 658,798 | 101,181 | **170** | **161** | **1,109** | **49** | 1,119 | 520 |

Observations (FACT unless labelled): `server/` grew 13.8× in 15 weeks (~5,300 LOC/day average).
`client/` has not changed in line count since 11-15. Test LOC ≈ 0.62 × server LOC. CLAUDE.md reached
14,611 lines on 10-31 and was cut to 478 by 11-15 (the material moved to `docs/ARCHITECTURE-RECORD.md`,
REPORTED by CLAUDE.md "§8–130"). The workflow count on disk (49 `.yml` at HEAD) differs from the 51
registered workflows in the API (2 registered files no longer exist on HEAD: `egress-diagnose.yml`,
`model-exam.yml`).

---

## 6. Documentation volume and churn ratio

| date | docs/ files | docs/ `.md` | docs/ MB | objectives/ files | objectives/ `.md` | objectives/ MB |
|---|---|---|---|---|---|---|
| 08-31 | 28 | 28 | 0.5 | 0 | 0 | 0.0 |
| 09-15 | 141 | 62 | 10.5 | 2 | 1 | 0.0 |
| 09-30 | 180 | 90 | 12.2 | 70 | 1 | 0.2 |
| 10-31 | 201 | 111 | 12.5 | 93 | 1 | 0.4 |
| 11-15 | 256 | 162 | 15.3 | 103 | 2 | 0.8 |
| 11-30 | **1,432** | 276 | **44.2** | 111 | 8 | 1.3 |
| 12-03 | 1,432 | 276 | 44.2 | 191 | 53 | 5.5 |

The 11-15 → 11-30 jump in `docs/` (+1,176 files, +581k lines) is mostly JSON evidence under
`docs/investigation-2026-11-26/` and `docs/planning-session-reliability-2026-11-26/` (FACT: the largest
single files that week are `…/raw/E-010/probes.json` ×2, 9,106 lines each; `docs/planning-failure-map/map.json`, 8,338).

**Churn (added + deleted lines, non-merge commits, all time; `git-stats.mjs`)** — code = non-test files
under `server|client|scripts|.github|command|operator|agents/`; tests = `tests/` or `*.test.ts(x)`;
docs = `docs/`, `objectives/`, `*.md`:

| code | tests | docs | other (package-lock, data, fixtures…) | docs : tests : code |
|---|---|---|---|---|
| 849,888 | 388,339 | 824,429 | 127,327 | **0.97 : 0.46 : 1** |

Weekly churn (lines) from the same run:

| week | code | tests | docs |
|---|---|---|---|
| 08-17 | 52,605 | 12,696 | 1,147 |
| 08-24 | 44,317 | 17,884 | 10,741 |
| 08-31 | 37,457 | 16,612 | 10,195 |
| 09-07 | 93,692 | 38,536 | 18,842 |
| 09-14 | 135,142 | 58,307 | 22,465 |
| 09-21 | 60,024 | 26,989 | 13,735 |
| 09-28 | 18,312 | 10,321 | 3,146 |
| 10-05 | 37,039 | 19,346 | 3,205 |
| 10-12 | 20,829 | 12,116 | 3,103 |
| 10-19 | 32,669 | 6,295 | 1,486 |
| 10-26 | 25,527 | 8,817 | 1,429 |
| 11-02 | 28,571 | 15,045 | 36,607 |
| 11-09 | 124,935 | 66,847 | 19,256 |
| 11-16 | 58,903 | 45,548 | 1,746 |
| 11-23 | 49,975 | 18,902 | **581,891** |
| 11-30 | 29,891 | 14,078 | 95,435 |

**INFERENCE:** excluding the single 11-23 week (generated JSON evidence), docs churn ≈ 0.29 × code
churn; including it, documentation churn equals code churn over the project's life.

---

## 7. Parallel sessions

Two measures (they disagree, and both are reported):

**(a) Merge-commit subjects** `Merge pull request #N from Peyday007/claude/…` (`git-stats.mjs`): 37 days
with ≥ 1; median 4 distinct `claude/*` branches merged per day; max 13 on 2026-11-19; 130 distinct
branches. Undercounts: squash/rebase merges leave no such subject.

**(b) GitHub PRs** (`pr-stats.mjs`): concurrency = max number of `claude/*` PRs simultaneously open
during the day (interval created_at → merged_at/closed_at/now); distinct heads = distinct `claude/*`
head branches merged that day.

| week | max open `claude/*` PRs at once | distinct `claude/*` heads merged | max distinct heads merged in a day |
|---|---|---|---|
| 09-07 | 2 | 2 | 2 |
| 09-14 | 6 | 7 | 6 |
| 09-21 | 7 | 11 | 8 |
| 09-28 | 9 | 7 | 6 |
| 10-05 | 12 | 17 | 6 |
| 10-12 | 14 | 16 | 5 |
| 10-19 | 16 | 17 | 8 |
| 10-26 | 20 | 48 | 16 |
| 11-02 | 17 | 27 | 10 |
| 11-09 | 17 | 30 | 11 |
| 11-16 | **22** | **188** | **38** |
| 11-23 | 20 | 37 | 20 |
| 11-30 | 20 | 19 | 10 |

Peak days: distinct heads merged 11-17 = 38, 11-18 = 32, 11-20 = 29, 11-19 = 28; simultaneously open
`claude/*` PRs 11-19 = 22, 11-18 = 21, 10-31/11-22/11-24 = 20.

Caveats: from mid-November many sessions used one branch per PR (e.g. on 11-17, 46 merged `claude/*`
PRs came from ~37 differently named branches, 8 from `claude/practical-darwin-*`), so distinct heads is
an **upper bound** on sessions and simultaneously-open PRs a **lower bound** (a session without an open
PR is invisible). Session counts proper are UNKNOWN from git/GitHub alone.

---

## 8. Limits of this file

- Fix/capability split is lexical (§1); no manual sample was audited — UNKNOWN precision/recall.
- Deploy failure causes (which job/step failed) were not fetched; per-job data would need
  `actions/runs/{id}/jobs` for 492 runs.
- Re-run attempts are invisible except through `run_attempt` on the latest attempt.
- Hot-spot counts break at renames (`--no-renames`).
- Scheduled-run expectations use the cron at HEAD; for windows before the last cron change, see the
  per-week table rather than the delivered %.
