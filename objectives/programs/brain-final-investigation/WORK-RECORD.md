# Work record: Brain final investigation

The append-only log of what was done, when, and by whom. Newest entries go at the bottom.

## How to resume (read this first after any interruption)

1. Read `release-01.md`, the owner's initialization text, verbatim. Also read `release-02.md` (the master packet) if it exists.
2. Read `README.md`, the index and the current phase, and `CONVENTIONS.md`, the evidence labels.
3. Read this file's newest entry. It says what is done, what is in flight and what comes next.
4. Re-establish the toolkit from `10-experiments/TOOLKIT.md`:
   - `git fetch --unshallow`
   - `npm ci`
   - `claude plugin install superpowers@claude-plugins-official`
   - the clones listed in `07-external-references/ACCESS.md`
5. The branch is `claude/brain-final-investigation-i8u245`. Everything is pushed after each phase.

## 2026-12-03: initialization (session_01QF5Tk9KWVMzf3QW4uAxnth)

- **06:5x UTC.** Received the owner's initialization assignment and saved it verbatim as `release-01.md`.
  - The canonical tip was `b2cec43`.
  - The checkout was shallow (261 commits) and was unshallowed to 5,883 commits.
- **Workspace created** at `objectives/programs/brain-final-investigation/`:
  - 14 numbered sections
  - `CONVENTIONS.md`, which labels evidence as FACT, REPORTED, INFERENCE, HYPOTHESIS or UNKNOWN
- **Seven read-only compilation agents launched in parallel**, one per evidence area:
  - planning glass ball (history and chain)
  - opportunity glass ball (history and chain)
  - corrective-attempt programs
  - infrastructure and execution substrate
  - cross-system failure chronology
  - git, PR and deploy statistics
  - external references
- None of the agents modifies code or queries production.
- **07:02–07:15 UTC: light production reading.** Results are in `06-production-state/reading-2026-12-03T0712Z.md`.
  - The coordinator status read timed out at 60 s under database saturation and was not repeated.
- **Toolkit established.** Recorded in `10-experiments/TOOLKIT.md`.
  - `npm ci` was run.
  - The Superpowers 7.0.2 plugin was installed. The settings enabled it, but it had been missing from the container.
- **Not done, by instruction:**
  - no solution selected
  - no production change
  - no session interrupted. The surge session, PR #1565, is still active; see `00-governing/README.md`.
- 07:00–08:2x UTC: all seven agents completed; outputs reviewed and committed. Lead session wrote the index (`README.md`), preliminary observations, technical-vs-intelligence classification and hypotheses H1–H15. PR #1567 (docs only) opened against `production`.
- Gaps carried into the master-packet phase (not blockers): Deploy failures not classified per job; git fix/capability split not hand-validated; DB-side measures (pool size, tier, `pg_stat_statements`) not read; coordinator status unread (timed out); serving revision unknown; whether `engineering-watch.yml` is disabled in GitHub unknown.
- Next on master packet: save it verbatim as `release-02.md`; map its demands onto H1–H15; run the read-only experiments first (H2 trace, H7 transaction table, H15 invariant table, H6 cause/catch tally, H9 deploy classification) before any change.

## 2026-12-03: bounded operation under the master packet (`release-02.md`), 07:39:38Z → 15:39:38Z

- **Clock and schedules:** `14-operation/CLOCK.md`. Decision standard fixed at 08:05Z: `13-acceptance/DECISION-STANDARD.md`.
- **Investigations:** five, in `14-operation/*.md`. Common causes, solutions, adversarial review and what not to build: `11-solutions/README.md`.
- **Corrections:**
  - PR #1569 (F1–F6), merged at 08:18Z and live at about 11:09Z after a flaky Postgres shard was re-run;
  - PR #1573, the evaluation reads objective plans, merged at 12:2xZ;
  - F7: the suspended engineering workflows were disabled.
  - Read-backs: `12-implementation/README.md`.
- **Held-out evaluation `fi1203`:** five goals live on production. Readings in `14-operation/planning-eval-fi1203.md`.
- **Final sections:** `15-final/` (A, G, H, I, J, L, M, N, BEFORE-AFTER, HANDOVER, OWNER-ANSWER). Sections B, C, D, E, F and K are in `11-solutions/`, `07-external-references/` and `12-implementation/`.
- **Interruptions:**
  - The worker restarted at about 08:22Z, and the session sat idle until 10:41Z.
  - The worker restarted again at about 12:07Z; the session resumed on its watcher.
- **To resume:**
  1. Re-read `release-02.md` §78–§83 and `15-final/M-verdict.md`.
  2. Then check the last fi1203 reading and whether a research-funnel pass ran after 11:09Z.
