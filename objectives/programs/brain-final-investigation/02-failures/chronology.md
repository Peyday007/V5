# Historical failure chronology — index

Material production failures of Brain, 2026-08-24 → 2026-12-03, compiled 2026-12-03 from repository records only
(no production query). Labels per [../CONVENTIONS.md](../CONVENTIONS.md).

| file | period | rows | IDs |
|---|---|---|---|
| [chronology-2026-08-09.md](chronology-2026-08-09.md) | Aug-Sep | 53 | F-001 - F-053 |
| [chronology-2026-10.md](chronology-2026-10.md) | Oct | 49 | F-054 - F-102 |
| [chronology-2026-11.md](chronology-2026-11.md) | Nov | 85 | F-104 - F-188 |
| [chronology-2026-12.md](chronology-2026-12.md) | Dec 1-3 | 30 | F-189 - F-218 |
| **total** | | **217** | F-103 unused |

Grouping by underlying mechanism: [mechanism-groups.md](mechanism-groups.md) (23 groups, MG-01 - MG-24; MG-22 unused).
Git, PR and workflow-run counts: [git-and-deploy-statistics.md](git-and-deploy-statistics.md) (separate compilation).

## How to read a row

Columns: ID · date (UTC) · subsystem · intended operation · actual/observable failure · evidence · immediate cause ·
underlying cause · correction (SHA/PR/§) · verification method · claimed resolution · actual resolution (later
evidence) · recurred? · correction → new failure? · status · MG.

- **Label of a cell:** REPORTED (the cited record says it) unless marked **git✓** = FACT (commit exists with that date,
  `git log -1 <sha>`, read 2026-12-03) or **INF** = INFERENCE by this investigation. `—` = the record says nothing;
  `UNKNOWN` = the question was asked and no record answers it. No unknown is written as zero.
- **recurred?** names the later row(s) where the same mechanism reappeared; `(of F-x)` marks a row that is itself a
  recurrence of F-x; `(shape)` means same mechanism, different component.
- **correction → new failure?** `yes → F-x` = this row's correction introduced F-x; `**yes** (from …)` = this row was
  introduced by an earlier correction.
- **Initial diagnosis** (assignment field) is in the immediate-cause cell; where it was later shown wrong, the
  underlying-cause or actual-resolution cell says so (e.g. F-117, F-131, F-148).
- **Status vocabulary:** CORRECTED (fix shipped, no later recurrence found in scope) · CORRECTED (verified) (a measured
  production result is cited) · CORRECTED-UNVERIFIED · CORRECTED → new failure · RECURRED · PARTLY CORRECTED ·
  INCORRECTLY DECLARED RESOLVED · TEMPORARILY SUPPRESSED · CHANGED MANIFESTATION · SUPERSEDED · CAUSE UNKNOWN ·
  DETECTED · OPEN · EXTERNAL · ACCEPTED RISK/TRADE-OFF · NEAR-MISS. "No later recurrence found" is bounded by the
  records read, not proof of absence.
- One row = one consequential incident. Repeated error messages of one incident are one row; a reappearance after a
  correction is a new row linked to the first.

## Abbreviations of sources

| abbr | path |
|---|---|
| AR | `docs/ARCHITECTURE-RECORD.md` (line numbers as of 2026-12-03) |
| FPR / FPWR | `objectives/programs/failure-prevention/release-01.md` (R01-R30 seed observations, lines 138-167) / `…/WORK-RECORD.md` |
| failureMemory.ts | `server/domain/failureMemory.ts` (mechanism statuses) |
| INC-0211 / INC-0311 | `docs/CLAUDE-CODE-INCOMPLETE-ASSIGNMENTS-2026-11-02.md` / `…-11-03-ENFORCEMENT.md` |
| FAUD | `docs/FACTORY-OPERATIONAL-AUDIT-2026-11-02.md` |
| CONN / AIRYN / CALEB | `docs/CONNECTION-DURABILITY-2026-10-15.md` / `docs/AIRYN-DURABILITY-2026-10-15.md` / `docs/CALEB-DURABILITY-2026-10-16.md` |
| incident docs | `docs/incidents/2026-09-27-airyn-connector-refresh.md`, `2026-09-27-factory-tick-lock.md`, `RUNPOD-2026-11-15.md` (RUNPOD) |
| PREC | `docs/PLANNING-RECOVERY-2026-11-14.md` (RC-1..RC-8, P-1..P-12) |
| IREC / IREC-E | `docs/INTELLIGENCE-RECOVERY-2026-11-14.md` / `…-11-15-evening.md` |
| DIAG | `docs/diagnosis/BRAIN-FAILURE-DIAGNOSIS-2026-11-17.md` (F1-F7) |
| STARVE | `docs/RESEARCH-STARVATION-DIAGNOSIS-2026-11-26.md` |
| INTEG | `docs/INTELLIGENCE-INTEGRATION-DIAGNOSIS-2026-11-26.md` |
| EXEC / COORD / IFID / AE / PLAN | `objectives/programs/{execution-reliability,coordinator,instruction-fidelity,autonomous-engineering,planning-system}/WORK-RECORD.md` |

## Counts (INFERENCE from the row cells)

- 217 incidents: Aug-Sep 53, Oct 49, Nov 85, Dec 1-3 30. The rate per day rises: ~1.2/day (Sep), ~1.6 (Oct),
  ~2.8 (Nov), ~10 (Dec 1-3 — partly because the December work records log at finer grain).
- 123 rows are recurrences or recurred later; 32 rows sit on a correction→new-failure link; 4 rows are explicitly
  INCORRECTLY DECLARED RESOLVED (F-018, F-138, F-180, F-205) and F-195 is a production recurrence of a failure the
  failure memory recorded PREVENTED.
- Largest groups: MG-10 verification/misdiagnosis 22, MG-06 scheduling starvation 20, MG-09 release pipeline 18,
  MG-05 no-caller/contract breaks 17, MG-07 connector continuity 17, MG-04 stranded state 14, MG-01 DB saturation 13.

## Coverage and limits

- Sources read: the AR (§8-§130), incident and diagnosis documents listed above, durability/recovery documents,
  failure-prevention ledger and seed observations, failure memory mechanisms, and the WORK-RECORDs of
  execution-reliability, coordinator, instruction-fidelity, failure-prevention, autonomous-engineering, planning-system
  and research-system; `git log` for SHA verification.
- Not read: GitHub Actions logs and run artefacts (run ids are cited as the records give them, not re-opened);
  production database rows; Brain's `engineering_interventions` and `project_events` tables. Exact times are given
  only where a record states them.
- Dates marked `≈` were inferred from the surrounding section/commit, not stated.
- December rows were written by the sessions that met them, on the day; few have independent later evidence yet.
