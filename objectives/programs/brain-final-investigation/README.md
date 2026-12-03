# Brain final investigation: index

**Phase:** BOUNDED OPERATION under the master packet (`release-02.md`), 2026-12-03 07:39:38Z → 15:39:38Z. **Owner answer: [`15-final/OWNER-ANSWER.md`](15-final/OWNER-ANSWER.md).**
- Save the master packet verbatim as `release-02.md`, then continue under it.
- Branch: `claude/brain-final-investigation-i8u245`.
- Code baseline: canonical `production` @ `b2cec43` (2026-12-03 07:02 UTC).

**Start here:**
1. `release-01.md`: the owner's assignment, verbatim.
2. `CONVENTIONS.md`: what FACT, REPORTED, INFERENCE, HYPOTHESIS and UNKNOWN mean.
3. `WORK-RECORD.md`: what was done, and how to resume after any interruption.
4. `08-findings/preliminary-observations.md`: the short version.
5. `INITIALIZATION-REPORT.md`: the owner §14 readiness report.

## Map

| § | Folder / file | Contents | Status |
|---|---|---|---|
| 00 | [`00-governing/README.md`](00-governing/README.md) | The two glass balls; what is separate; what is suspended; the acceptance standard | done |
| | [`00-governing/owner-intents-current.md`](00-governing/owner-intents-current.md) | All 7 registered owner intents, verbatim, from `objectives/intents/registry.json` | done (generated) |
| 01 | [`01-history/planning-glass-ball.md`](01-history/planning-glass-ball.md) | Planning chronology, the 0.90 threshold history, ledger status, 12 recurring mechanisms (PLAN-M1…M12), unknowns | done |
| | [`01-history/opportunity-glass-ball.md`](01-history/opportunity-glass-ball.md) | Opportunity/research chronology, toolkit history, measured output over time, 8 mechanisms (OPP-M-A…H), unknowns | done |
| | [`01-history/infrastructure-history.md`](01-history/infrastructure-history.md) | Queue, scheduler, cron, Factory, Hermes, GPU/RunPod, free routes, DB, deploy: dated incidents and corrections | done |
| 02 | [`02-failures/chronology.md`](02-failures/chronology.md) | Cross-system incident register: 217 incidents F-001…F-218, index and per-month files | done |
| | [`02-failures/mechanism-groups.md`](02-failures/mechanism-groups.md) | Incidents grouped by underlying mechanism, with resolution class and categories A–J | done |
| | [`02-failures/git-and-deploy-statistics.md`](02-failures/git-and-deploy-statistics.md) | Commits, PRs, fix share, reverts, hot spots, deploy failure rate, cron delivery, size growth, parallel sessions | done |
| 03 | [`03-corrective-attempts/README.md`](03-corrective-attempts/README.md) | One row per corrective initiative: intended, implemented, claimed, actual, verdict | done |
| | `03-corrective-attempts/*.md` | One file per initiative: instruction fidelity, finish-the-job/Ralph, engineering connector, referee, black box and coverage, failure memory, coordinator, execution reliability, brain-architecture, Factory repair, durable continuation, autonomous engineering, surge/consolidation/suspension, evolution loop | done |
| | [`03-corrective-attempts/meta-pattern.md`](03-corrective-attempts/meta-pattern.md) | Why the attempts to fix Brain fail | done |
| 04 | [`04-architecture/execution-substrate.md`](04-architecture/execution-substrate.md) | Process topology, schedulers, queue/lease model, 49 workflows, routing, DB topology, deploy path, **43 orchestration mechanisms** | done |
| | [`04-architecture/database-contention.md`](04-architecture/database-contention.md) | 23 contention incidents, connection-budget arithmetic, mitigations and whether they held | done |
| | `docs/ARCHITECTURE-RECORD.md`, `docs/REPOSITORY-MAP.md` (outside this folder) | The repository's own architecture record, §8–§130 | source |
| 05 | [`05-task-chains/planning-chain.md`](05-task-chains/planning-chain.md) | Planning chain: stage by stage, with every handoff and where work is lost, stranded or detached | done |
| | [`05-task-chains/opportunity-chain.md`](05-task-chains/opportunity-chain.md) | Opportunity chain: discovery → investigation → verification → quantification → prioritization → downstream | done |
| 06 | [`06-production-state/reading-2026-12-03T0712Z.md`](06-production-state/reading-2026-12-03T0712Z.md) | Live production reading: revisions, deploys, capacity, report, active work, unknown vs zero | done |
| 07 | [`07-external-references/README.md`](07-external-references/README.md) | 9 requested and 12 additional references: verified, pinned SHAs, licences, relevance; one file each; `ACCESS.md` gives re-clone commands | done |
| 08 | [`08-findings/preliminary-observations.md`](08-findings/preliminary-observations.md) | The most important preliminary observations | done |
| | [`08-findings/technical-vs-intelligence.md`](08-findings/technical-vs-intelligence.md) | Representative failures classified A–J; conditions that prevent competent execution | draft |
| 09 | [`09-hypotheses/README.md`](09-hypotheses/README.md) | H1–H15 competing hypotheses, each with evidence for and against, code, existing correction and the smallest distinguishing experiment | draft |
| 10 | [`10-experiments/README.md`](10-experiments/README.md), [`TOOLKIT.md`](10-experiments/TOOLKIT.md), `scripts/gitstats/` | Experiment protocol; available tools and how to restore them; reproducible statistics scripts | ready; no experiments run |
| 11 | [`11-solutions/README.md`](11-solutions/README.md) | Sections B (common-cause map M1–M8), D (competing solutions), E (adversarial review), K (what not to build) | done |
| 12 | [`12-implementation/README.md`](12-implementation/README.md) | Section F: corrections F1–F7 and their production read-backs | done |
| 13 | [`13-acceptance/DECISION-STANDARD.md`](13-acceptance/DECISION-STANDARD.md) | Verdict rules, fixed before results | done |
| 14 | [`14-operation/CLOCK.md`](14-operation/CLOCK.md) | Window, schedules, suspension enforcement | done |
| | `14-operation/{routing-idle-routines,verification-defects,db-and-release,opportunity-chain-defects,objective-reader-and-noncash}.md` | The five investigations behind the fixes | done |
| | [`14-operation/planning-eval-fi1203.md`](14-operation/planning-eval-fi1203.md), `heldout-planning-set.json`, `fi1203-*.txt` | Held-out evaluation: set, readings, raw outputs | done |
| | [`14-operation/OBSERVATIONS.md`](14-operation/OBSERVATIONS.md) | 1 h, 3 h and 6 h observation points | done |
| 15 | [`15-final/`](15-final/) | Sections A, G, H, I, J, L, M, N; before/after; handover; **owner answer** | done |

## Owner's §3 subsystems → where each history is

| Subsystem | Files |
|---|---|
| Planning glass ball | `01-history/planning-glass-ball.md`, `05-task-chains/planning-chain.md` |
| Opportunity glass ball | `01-history/opportunity-glass-ball.md`, `05-task-chains/opportunity-chain.md` |
| Instruction fidelity | `03-corrective-attempts/instruction-fidelity.md` |
| Referee | `03-corrective-attempts/referee-and-judging.md` |
| Black box | `03-corrective-attempts/black-box-and-coverage.md` |
| Failure memory | `03-corrective-attempts/failure-memory.md` |
| Research toolkit | `01-history/opportunity-glass-ball.md` §3 |
| Scheduler | `01-history/infrastructure-history.md` §D, §J; `04-architecture/execution-substrate.md` |
| Coordinator | `03-corrective-attempts/coordinator.md` |
| Factory | `01-history/infrastructure-history.md` §H; `03-corrective-attempts/factory-repair-path.md` |
| Hermes | `01-history/infrastructure-history.md` §I |
| GPU infrastructure | `01-history/infrastructure-history.md` §F |
| Free model routes | `01-history/infrastructure-history.md` §E |
| Autonomous engineering | `03-corrective-attempts/autonomous-engineering.md`, `black-box-and-coverage.md` |
| Infrastructure resilience | `01-history/infrastructure-history.md`; `04-architecture/database-contention.md` |
| Engineering surge, session consolidation, strategic suspension | `03-corrective-attempts/surge-consolidation-suspension.md`; `00-governing/README.md` |
| Cross-system failures | `02-failures/chronology.md`, `02-failures/mechanism-groups.md` |

## Source index (original evidence, outside this folder; referenced, not copied)

| Kind | Where |
|---|---|
| Standing rules | `CLAUDE.md`; `docs/ARCHITECTURE-RECORD.md` §8–§130 |
| Owner instructions per program | `objectives/programs/*/release-NN.md` (planning-system 01–04, research-system 01–06, instruction-fidelity 01–03, autonomous-engineering 01–03, coordinator 01–02, failure-prevention 01, execution-reliability 01, brain-architecture 01) |
| Ledgers and work records | `objectives/programs/*/LEDGER.md`, `WORK-RECORD.md` |
| Assessments and audits | `objectives/programs/research-system/ASSESSMENT-2026-12-02.md`, `AUDIT-2026-12-01.md`; `objectives/programs/autonomous-engineering/CLAIM-AUDIT-2026-12-02.md`, `CONSOLIDATION-AUDIT-2026-12-03.md`, `AUDIT-consolidation-2026-12-03T0430Z.md`, `MEASUREMENTS.md`, `SCORECARD.md`, `REPORT*.md` |
| Diagnoses and incidents | `docs/diagnosis/`, `docs/incidents/`, `docs/*DIAGNOSIS*`, `docs/*RECOVERY*`, `docs/*DURABILITY*`, `docs/CLAUDE-CODE-INCOMPLETE-ASSIGNMENTS-*` |
| Owner intents | `objectives/intents/registry.json` (`npm run intent -- verify`) |
| Git, PRs and Actions | `git log` (after `git fetch --unshallow`); `gh api repos/Peyday007/V5/...`; scripts in `10-experiments/scripts/gitstats/` |
| Production | `cloud_brain` MCP tools (light reads only); hourly owner report rows |

## Rules in force for this program
- No new application, service, dashboard or supervisory mechanism. These are files only.
- No production architecture change, no surge restart, no interruption of productive sessions, and no solution selected before the master packet.
- Every statement carries an evidence label (`CONVENTIONS.md`).
