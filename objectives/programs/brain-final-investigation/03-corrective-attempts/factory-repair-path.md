# Automatic corrective assignments: Factory repair path, operator `submit_fix`, director commissions, program repairs

Scope: Factory (`server/services/factory/`, 30,041 lines of TypeScript), `factory-release.yml`, §58 unattended
release, §106/§109 operator and director (`server/services/operator/director.ts` 2,085 lines,
`server/domain/engineeringDirector.ts` 618 lines), the standing director (#1543), and the Factory "program repair"
campaigns. Primary evidence: `objectives/programs/autonomous-engineering/evidence/factory-delegation-audit-2026-12-02.md`
(GitHub REST audit of all 235 `factory/*` PRs, 2026-09-22 → 2026-12-02). Labels per `../CONVENTIONS.md`.

## 1. Problem and why chosen

- REPORTED (§109, `docs/ARCHITECTURE-RECORD.md:16243-16265`, owner's order 2026-11-12): Hermes must diagnose
  weaknesses "then direct engineering resources to fix them without owner intervention … DO NOT BUILD A PARALLEL
  FACTORY … Do not treat a merged pull request as proof". §106's `brain_operator_submit_fix` had no register row, no
  measurement, nothing came back.
- REPORTED (§87, 2026-11-03): nothing in Brain submitted to Factory except a person.
- FACT: Factory unattended release from merge to verified LIVE: `391cefead` (2026-10-08).

## 2. What was implemented

| date | mechanism | evidence |
|---|---|---|
| 2026-10-08 | Factory release unattended | FACT `391cefead` |
| 2026-11-03 | §87 improvement loop → Factory | REPORTED §87 |
| 2026-11-12 | §109 director: diagnose → decide intervention → commission → route → measure → DELIVERED_UNMEASURED / RESOLVED | REPORTED §109 |
| 2026-11-12 | standing director commissions when the operator's runs act on nothing | REPORTED §109 |
| 2026-12-02 | standing director commissions idle-line ENGINEERING findings (ENG-ROLLBACK-2, ENG-NOTMET-MERGE, ENG-RELEASE-LANE "had sat uncommissioned for a day") | FACT PR #1543 (`cead7d2de`) |
| 2026-12-02 | cause-less code questions routed to investigation-first Factory work instead of web research | REPORTED PR #1515 (`autonomous-engineering/REPORT.md` §4) |
| 2026-12-02/03 | survey and ablation commission up to 2 Factory assignments per tick | REPORTED `autonomous-engineering/WORK-RECORD.md` §7; FACT `engineering-watch.yml` `--commission 2` |

## 3. Production record (REPORTED from the audit unless marked)

| measure | value |
|---|---|
| Factory campaign PRs opened | 227 |
| merged | 130 (62 by bot, 68 with the owner's credential; "a person cannot be told apart from a Claude session on the [owner] account") |
| merged and release-verified (bot, `RELEASE-VERIFY: LIVE`) | 52 (23% of attempted) — and LIVE means "serving revision contains the merge and `/healthz` answers 200" |
| merged with ≥1 acceptance condition NOT_MET in their own body | 101 of 130 |
| automatic rollback | failed 9 of 9 (`403 GitHub Actions is not permitted to create or approve pull requests`); one log line "RELEASE: ROLLED_BACK" (#178) is false; 10 revert branches, none merged |
| regression-revert campaigns Brain opened after measuring a regression | 5; 1 merged (by the owner account, 3.3 days later); 4 open 4–13 days, so the regressing changes remain live |
| open and stalled | 42; 19 wait on a person's grant; 11 failed the gate; 2 refused by the referee |
| follow-up attempts (2nd/3rd) | 38 PRs, 18 merged-verified (47%), two later measured as regressions |
| "Program repair" PRs (requirement failed its checks after release) | 17; 1 verified; recurring after a merged repair: OPP-04, RES-15-5, AUTO-20-1, CAP-16-3 ("3 repairs did not hold") |
| operator diagnosis | 10 interventions: 1 delivered (unverified after deploy failure), 2 not started, 3 blocked on a person or permission; 4 "root cause" questions about Brain's own code sent to web research (answered with megaproject studies and .NET ThreadPool docs) and closed REJECTED (`autonomous-engineering/WORK-RECORD.md` §1) |
| §111 note | "Of the operator's first nine commissions none was RESOLVED" (`ARCHITECTURE-RECORD.md:16643`) |
| Factory plan stage, 2026-12-02/03 | 14 plan bins exhausted attempts "because no worker submitted a plan"; `bin_5266b…` 12/12 "The plan has no units" (`REPORTS-release-02.md` 6-hour; `REPORT-surge…` §A row 6) |
| first survey-commissioned delegated correction | PR #1550: commissioned ~22:15Z 12-02, merged 00:37Z, deployed 01:14Z 12-03, no person involved; Brain's loop: DELIVERED_UNMEASURED / MEASURING; "not yet a verified correction" |
| delegated campaigns completed to a verified improvement during the incubation | 0 (REPORTED `REPORT-surge…` §A row 4, §J) |

## 4. A watch fix merged unreviewed broke every session's release

- FACT: `17db88b05` (2026-12-02 12:55Z, author "Brain engineering watch") "capability-07-unfulfillable-leads:
  server-side engineering fix (watch, unreviewed)", merged as PR #1530 (`41257ab46`, 14:39Z) under the owner's GitHub
  account (person vs session indistinguishable, per the audit).
- FACT: reverted by `2069e67da` (16:06Z, execution-reliability session): "It blocks every Deploy of the canonical
  branch (Deploy 46908494147 failed on it, and the Postgres suite with it)."
- REPORTED (`ACCEPTANCE-CHANGES.md` AC-5): "the first merged watch fix broke a planner world test the acceptance never
  ran; it was reverted".

## 5. Analysis

- INFERENCE (from §3): the loop *initiates* corrective work reliably and at volume; it rarely *closes* it. The two
  binding failures are on the outcome side: (a) the release path does not read the acceptance status the review
  produced, and "verified" is a liveness check; (b) reversal (rollback and regression reverts) depends on permissions
  and grants the automated path does not hold.
- INFERENCE: "a person's decision" holds inside Factory (no automatic-release grant; plan bins "waiting for a
  person") contradict the owner's standing order "never make me merge it" and CLAUDE.md rule 11. The order was
  written into CLAUDE.md for sessions (11-02) but not into Factory's grant model; 38 owner-account merges and 19 open
  PRs show the gap.
- INFERENCE: repeated attempts against the same deficiency after a merged attempt (7 chains listed in the audit) are
  the improvement loop correctly noticing the metric did not move; the program-repair recurrences show the same.
  Measurement works; the corrective step frequently treats symptoms.

## 6. Verdict

**Incorrectly declared resolved at the PR level; unknown at the outcome level.** Factory "LIVE" was repeatedly
reported as delivery; the outcome was not measured for any PR on GitHub (audit, "Inferences"). Same failure category
recurred: YES (program repairs that "did not hold"; follow-up attempts after merged attempts).
