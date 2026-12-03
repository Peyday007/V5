# Black box / deterministic enforcement, coverage-by-construction, permanent failure prevention, continuous adversarial testing

Scope: `objectives/programs/autonomous-engineering/release-03.md` §§3–6 (received 2026-12-03 ~00:55Z) and its
implementation: `bench/engineering/assignment.ts` (`admit`), `bench/engineering/ablation.ts` + `safeguards.ts`,
`reconcileMap` in `bench/engineering/survey.ts`, the referee/failure-memory/coordinator gates of 2026-12-03, and the
`ablation` job in `.github/workflows/engineering-watch.yml`. Labels per `../CONVENTIONS.md`.

## 1. Problem

REPORTED (`release-03.md:20-33`), the owner's statement of the pattern:
"A system is given a sound objective → An implementation is built → Component tests pass → The implementation is
deployed → The system is considered operational → Material responsibilities remain unfulfilled → The owner discovers
the deficiencies → Additional repairs are manually commissioned → Similar problems recur."
The owner asked that deterministic software enforce mandatory transitions and evidence, AI operate the black box,
every responsibility be mapped, every failure carry a lifecycle to verified prevention, and safeguards be ablated.

## 2. What was implemented (2026-12-02 20:38Z – 2026-12-03 06:41Z)

| element | evidence |
|---|---|
| Assignment record gate `admit()` at DISPATCH/EXECUTE/REVIEW/COMPLETE/VERIFY/AUTHORIZE (release 02) | FACT `b8fd04488`, `d09eaaf06` (2026-12-02) |
| Bypass inventory: 8 paths, 3 letting unsupported completion stand | REPORTED `autonomous-engineering/WORK-RECORD.md` §8.1 |
| Referee gates on LIVE / COMPLETE / merge; coordinator DONE without verdict refused | FACT `af95a56a1`, `58b6a3b27` |
| Failure memory: REPAIRED is not VERIFIED; silence does not verify; vanished ≠ VERIFIED; operator verify needs ≥12 chars of evidence | FACT `e20f4b210`, `46f23bf8f`, `cb7b3ad22` |
| Safeguard ablation: switch each registered guard off in a worktree; impacted tests must fail; SURVIVED → Factory assignment | FACT `b52df51b4`, `fa3587a08`, `05a3b00ae`; workflow job `ablation` (`engineering-watch.yml:123-151`, `--commission 2`) |
| Coverage by construction: a responsibility omitted by a later survey run is carried forward as an experiment | FACT `45d236200` |
| `bench/**/*.ts` under typecheck (103 latent errors found) | REPORTED WORK-RECORD §8.1–8.2 |
| Pre-merge Postgres (impacted) gate; release-on-push; watch's own `next-tick` clock | FACT #1562 (`fe2099518`), `552422ea2`, `51ea7acba` |
| Safeguard registry | FACT `bench/engineering/safeguards.ts`; REPORTED 32 guards at 04:30Z |

## 3. Tests and claims

- REPORTED (WORK-RECORD §8.4; `REPORT-surge…` §A row 2): ablation 23/24 KILLED, later 30/32 KILLED; two SURVIVED
  became assignments (FACTORY-REMOTE-COMPLETE-HOLD; WATCHDOG-REPAIR-IS-NOT-VERIFIED).
- REPORTED: each correction carries a regression test confirmed to fail on the old code.
- REPORTED (`REPORT-surge…` §F): failure-protection matrix — several rows "Code verified; production pending"; four
  rows **Unprotected** or "Contained, not corrected" (CI GPU endpoint drift, DB saturation, Factory plan bins
  exhausting attempts, Factory rollback 403).

## 4. Production record

- REPORTED (`REPORT-surge…` §A row 2, 04:35Z): "None is verified on production yet": Deploy 47017058471 (ecc464e)
  failed; 47028731161 (7fbce5c) failed at the Postgres gate; 47033276333 (b25de19) in gate.
- REPORTED (`AUDIT-consolidation…T0430Z.md:101`): release-03 corrections "**Not on production**".
- FACT: no later file in the repository records the outcome of Deploy 47033276333 or 47042802741. UNKNOWN whether any
  release-03 enforcement reached production before the program was suspended.
- REPORTED (WORK-RECORD §8.4): the release of this very program reproduced the owner's pattern: "component tests
  passed, then the integrated gate failed" — twice, from gaps in the developer gate.
- REPORTED (`CONSOLIDATION-AUDIT-2026-12-03.md:81`; `REPORT-surge…` §K.7): survey memory not persisted
  (`remembered:false` in runs 47020889754, 47032364004), so coverage-by-construction's map, which lives on the memory
  branch, was not being retained across ticks at that time.
- REPORTED (`AUDIT-consolidation…` §6): the bench watch's `engineering-verified` tag is not `admit('VERIFY')`-gated;
  bypasses in scheduling and research paths not inventoried.

## 5. Where the enforcement lives (structural observation)

- FACT: `admit()`, ablation, coverage map and survey live in `bench/engineering/` (6,931 lines) and run in GitHub
  Actions, not in the Brain server. The production gates (referee, failure memory, coordinator) are in `server/`.
- INFERENCE: the "black box" is split between a CI harness that the server does not run and server gates that the
  harness ablates. Ablation proves a test notices a removed guard; it does not prove the guard sits on every path
  (the 8-path inventory was manual and self-declared incomplete).
- FACT (`engineering-watch.yml:144-147`): "Cancelling this run or disabling the workflow stops it; the cron and
  workflow_run above start it again." With the ablation job's `--commission 2`, each tick may commission Factory work.
  Whether the workflow was disabled at suspension is UNKNOWN (GitHub not queried); the file at HEAD `b2cec43` still
  has all three triggers.

## 6. Complexity introduced

- FACT: one more verification vocabulary (KILLED / SURVIVED / UNCOVERED / BASELINE_RED; admit stages), a safeguard
  registry that a test pins to source text (`tests/engineeringAblation.test.ts`), a memory branch shared by two
  sessions' jobs, three workflow clocks.
- REPORTED: ablation under 4-way load produced false BASELINE_RED; fixed by retry (`05a3b00ae`).
- REPORTED: the release-03 session's subagents ran broad test selections in the session container; exit 137 at
  ~03:15Z killed the session's release job (`REPORT-surge…` §K.3).

## 7. Verdict

**Unknown in production; correct in direction.** The bypasses found were real and the corrections are plausible
root-cause fixes with fail-on-old tests (REPORTED). None is shown on production in the repository record. The
program was itself subject to the pattern it was built to prevent (merged, gate red, not deployed, responsibilities
open at suspension). Same failure category recurred: YES, during its own release.
