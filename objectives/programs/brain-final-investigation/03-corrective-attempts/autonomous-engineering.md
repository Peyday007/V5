# Autonomous engineering incubation (releases 01–03, 2026-12-02 → 2026-12-03)

Scope: every file in `objectives/programs/autonomous-engineering/` — `release-01.md` (2026-12-02 09:23Z),
`release-02.md` (20:15Z), `release-03.md` (2026-12-03 00:55Z), `WORK-RECORD.md`, `REPORT.md`,
`REPORT-2026-12-02-delegation.md`, `REPORTS-release-02.md`, `REPORTS-release-03.md`, `REPORT-surge-2026-12-03T0400Z.md`,
`CLAIM-AUDIT-2026-12-02.md`, `CONSOLIDATION.md`, `CONSOLIDATION-AUDIT-2026-12-03.md`,
`AUDIT-consolidation-2026-12-03T0430Z.md`, `SCORECARD.md`, `CAPABILITY-MATRIX.md`, `MEASUREMENTS.md`, `BLOCKERS.md`,
`INFRASTRUCTURE.md`, `ACCEPTANCE-CHANGES.md`, `evidence/` (33 files). Code: `bench/engineering/` (6,931 lines),
`.github/workflows/engineering-incubation.yml`, `engineering-watch.yml`. Labels per `../CONVENTIONS.md`.
Release-03 enforcement details are in `black-box-and-coverage.md`; the surge and suspension in
`surge-consolidation-suspension.md`.

## 1. Problem and why chosen

- REPORTED (`release-01.md:1-12`): "eliminate the owner's need to individually diagnose problems, coordinate
  engineering sessions, transfer prompts, supervise repairs and repeatedly discover incomplete implementations";
  responsibility to be earned through demonstrated competence; actual and demonstrated capability "equally important".
- REPORTED (`release-02.md`): six concurrent capabilities, time targets, milestone reports at 15 min, 1, 3, 6, 12 h,
  responsibility map, prediction tracking, early feasibility decision (§15).
- REPORTED (`release-03.md`): make the black box mechanically enforceable, coverage by construction, permanent failure
  prevention, continuous adversarial testing, whole-system diagnosis, operational handover, 14 acceptance properties.
- INFERENCE: this was the fourth layer of meta-engineering in three days (after instruction fidelity, failure
  prevention, execution reliability and the coordinator, all 2026-12-01) and its stated object was the failure of those
  layers to close loops.

## 2. Sessions and branches (who did the work)

| session | branch | instructions it held | fate | source |
|---|---|---|---|---|
| `session_01QF5Tk4jsothf6yMyf3C2JE` | `…incubation-ygomwi` | release 01 ("the owner submitted it twice") | archived; wrote INFRASTRUCTURE, Factory delegation audit, #1515 | REPORTED `INFRASTRUCTURE.md:6-11`, `CONSOLIDATION.md` |
| `session_01QF5Tk97o3auVvvbRBtTrky` | `…incubation-mu2nng` | releases 01, 02 | archived 04:30Z 12-03; held the 12-h report trigger and unreleased commits | REPORTED `CONSOLIDATION.md`, `CONSOLIDATION-AUDIT…` |
| `session_01QF5Tk832Wr1gavneZSiZMt` | `…reliability-4rheye` | release 03, surge, surge follow-up, consolidation | appointed authoritative ~04:45Z; last merge #1564 06:42Z | REPORTED `CONSOLIDATION.md`; FACT `4ddded993` |

- REPORTED (`CONSOLIDATION-AUDIT-2026-12-03.md:10-16`): the mu2nng session "never" received release 03 or the surge;
  "This session cannot safely assume its responsibilities without its instructions." The two sessions edited the same
  survey tooling and memory branch and kept separate report streams.

## 3. What was implemented (FACT, git)

- Blind-defect suite, server-side engineering loop, delegation judgment, headless delegate (blocked on a token), real-
  repo harness, collector/report: `bench/engineering/*` (2026-12-02, merged via #1520 and successors).
- Engineering watch (3-hour tick; discovers failing feasibility cases, engineers them on a worktree, pushes a branch
  or tags the attempt): `.github/workflows/engineering-watch.yml`.
- Whole-system survey of 11 systems with code-decided grounding; assignment-record gate `admit()`; read-only
  investigator; survey memory; follow-up of commissions: `b8fd04488` … `30a7fae64` (2026-12-02 20:38–21:20Z).
- Standing director commissions idle-line ENGINEERING findings: #1543.
- Release 03 (see `black-box-and-coverage.md`): referee gates, ablation, coverage map, failure-memory verification,
  free-lane and watchdog repairs, stale-plan report, test-impacted selection, pre-merge Postgres gate, release-on-push,
  watch self-clock: #1555, #1557, #1560, #1562, #1564.
- FACT: 225 commits on 2026-12-02 and 71 on 2026-12-03 (to 07:02Z) across all sessions; 15 distinct Claude sessions
  appear in commit trailers on 2026-12-02 (`git log`, committer date, UTC).

## 4. Claims vs what happened

| claim / target | what happened | source |
|---|---|---|
| server-side models can engineer | 11/12 small blind cases (free route), 10/10 reached (GPU); held-out 5/5; real Brain defect b01 0/1 ("declared fixed twice"); r01 fixed but "overfit" 6/7 hidden; r02 never fixed; 9 false completion declarations | REPORTED `REPORT.md` §3, `CAPABILITY-MATRIX.md` §A |
| watch fix is safe to merge | first merged watch fix (#1530, "watch, unreviewed") broke the canonical gate for every session; reverted | FACT `17db88b05`, `41257ab46`, `2069e67da` |
| Factory delegation works | 227 campaigns, 130 merged, 52 liveness-verified, 101/130 merged with NOT_MET conditions, rollback 0/9 | REPORTED `evidence/factory-delegation-audit-2026-12-02.md` |
| survey discovers defects | 299 checked claims, 198 refused (66%); hand audit of one run: 18 of 34 refusals were checker false negatives, 2 demonstrably false; later run: 107 of 131 ungrounded (82%) | REPORTED `CLAIM-AUDIT-2026-12-02.md`; `REPORT-surge…` §I |
| GPU lane in the survey | 44/44 calls failed (stale pod URL 404, then empty tool calls / 524) | REPORTED `CLAIM-AUDIT…`, WORK-RECORD §8.5 |
| milestone reports | 1-h, 3-h, 6-h delivered; 11 PM Detroit surge report ~35 min late; 12-h (08:15Z) UNKNOWN | REPORTED `REPORTS-release-02.md`; `REPORT-surge…` header |
| predictions trustworthy (§8 of release 02) | "Predictions recorded before work: 4; settled: 0" (23:15Z) | REPORTED `REPORTS-release-02.md` 3-h report |
| "Is it independently managing Brain?" | "No … No piece of work it handed out has reached a verified production correction yet" (23:15Z); "it initiates cycles; it does not yet close them" (04:35Z) | REPORTED `REPORTS-release-02.md`; `REPORT-surge…` §J |
| first delegated correction | #1550 deployed 01:14Z with no person; DELIVERED_UNMEASURED | REPORTED WORK-RECORD §7 |
| repairs performed by the server (release 03) | "All 10 release-03 repairs were done by this session's subagents" | REPORTED `AUDIT-consolidation…` §7 |
| release-03 corrections on production | "Not on production" at 04:30Z; three Deploys failed (ecc464e, 7d9afdd, 7fbce5c); outcome of b25de19 and later not recorded | REPORTED `AUDIT-consolidation…:101,120` |
| verification gap in the harness itself | `bench/` never typechecked; 103 latent errors | REPORTED WORK-RECORD §8.1 |
| early feasibility (§15) | "PROMISING BUT UNPROVEN"; "If that cannot happen without a person, the operating model is NOT CURRENTLY VIABLE as a manager of Factory" | REPORTED `REPORTS-release-02.md` |

## 5. Acceptance changes (the harness judging itself)

- REPORTED (`ACCEPTANCE-CHANGES.md`): AC-1 a hidden acceptance asserted a value the outcome never stated (the
  evaluator was wrong); AC-2 the judge read test results through colour codes; AC-3 typecheck added; AC-4 public
  acceptance could not see benchmark-fitting; AC-5 the first merged watch fix broke a test the acceptance never ran;
  AC-6 delivered branches verified only through hidden cases. Six changes to how work is judged in ~24 h.

## 6. Responsibilities left unmet at suspension (REPORTED, `AUDIT-consolidation…` §8, §11; `REPORT-surge…` §K, §L)

Release-03 production verification; DB saturation root cause (UNKNOWN); research → planner handoff (162 rounds
ABANDONED in 7 days; 324 launchable ideas beside free slots); Factory plan stage (14 exhausted bins); rollback 403;
survey memory not persisted; CI GPU endpoint; 3–6 h and 6–12 h milestones; the 12-hour report; one delegated campaign
carried to a measured verdict.

## 7. Complexity and failure mechanisms introduced

- FACT: a new self-perpetuating CI loop with three clocks that commissions Factory work (`engineering-watch.yml`).
- FACT: a second engineering scheduler/assignment system (`bench/engineering/assignment.ts` `admit`) parallel to
  Factory's, the improvement loop's and the director's records (see `meta-pattern.md` §3).
- REPORTED: concurrent subagent test runs in the session container → exit 137 → lost release job.
- REPORTED: survey commissions up to 2 Factory assignments per tick and ablation up to 2; duplicates across the two
  commission paths "[UNKNOWN] … Not audited" (`AUDIT-consolidation…` §9).
- REPORTED: more load on the shared production database through the survey's reads ("pooler EMAXCONNSESSION",
  `CLAIM-AUDIT…` Cause 3) while DB saturation was the top throughput limiter.

## 8. Verdict

**Not demonstrated; suspended.** The incubation produced real measurements (a useful negative: delegation initiates
but does not close; Factory "verified" is liveness) and real defects found. Against its own release-02 §15 criterion
(one delegated loop closed to a verified production correction), the criterion was not met before suspension
(#1550 unmeasured). It reproduced the owner's §1 pattern during its own release.
