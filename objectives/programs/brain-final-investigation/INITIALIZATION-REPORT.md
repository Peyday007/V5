# Initialization report (owner §14), 2026-12-03

Labels follow `CONVENTIONS.md`. This report summarises the workspace. It does not conclude anything about viability.

## 1. Workspace location
- `objectives/programs/brain-final-investigation/` on the canonical branch `production`.
- The index is `README.md`.
- The resume protocol is `WORK-RECORD.md`.
- The owner's text is saved verbatim as `release-01.md`.

## 2. Historical evidence compiled
Compiled from the repository's records: git (all 5,883 commits), PRs, workflow runs, CLAUDE.md and the architecture record §8–§130, every program's releases, ledgers, work records, assessments and audits, `docs/diagnosis` and `docs/incidents`, and the owner intents.

| Section | Contents |
|---|---|
| `01-history/` | Planning, opportunity and infrastructure histories |
| `02-failures/` | 217 incidents (F-001…F-218), with every field the owner listed in §4; 23 mechanism groups (MG-01…MG-24); git and deploy statistics |
| `03-corrective-attempts/` | 14 initiatives, each with every field in §5; a meta-pattern |
| `04-architecture/` | 43 orchestration mechanisms; 49 workflows; DB contention (23 incidents) |

## 3. Material evidence that remains inaccessible or unread
- **Revision actually serving production: UNKNOWN.**
  - `/healthz` does not name a version.
  - The report's serving section was skipped.
- **Database:** pool size, tier and per-query load were not read.
  - There is deliberately no direct DB access while the DB is saturated.
  - Brain's `pg_stat_statements` equivalent was not queried.
- **Coordinator status:** timed out at 60 s and was not repeated.
- **Per-job Deploy failure causes:** not classified. Only the counts were read.
- **GitHub Actions disabled state of `engineering-watch.yml`:** UNKNOWN.
- **Fly.io machine logs:** no flyctl credential in this container.
- **External repositories:** GitHub API metadata was refused (403). These were verified with `git ls-remote` and clones instead.

## 4. Failure categories documented
- **Categories A–J:** all are used in `02-failures/mechanism-groups.md` and `08-findings/technical-vs-intelligence.md`.
- **Resolution classes:**
  - genuinely corrected
  - suppressed
  - wrongly declared resolved
  - changed manifestation
  - cause unknown

## 5. Task chains mapped
- **Planning chain:** `05-task-chains/planning-chain.md`.
- **Opportunity chain:** `05-task-chains/opportunity-chain.md`.
- For each stage, both maps give:
  - responsible system, implementation and files
  - inputs, outputs and state transitions
  - dependencies, resources, persistence, scheduling and verification
  - failure behaviour, recovery and downstream consumer
- They also mark every place work is lost, stranded, duplicated, wrongly completed or rejected, delayed, detached or manual.

## 6. External repositories
- **The owner's nine references** were verified, with pinned SHAs and licences.
  - All are MIT, Apache-2.0 or CC-BY, except the OpenAI article, which is © OpenAI.
- **Twelve additional references** were also verified.
- **Four were cloned locally**, then re-cloned per `07-external-references/ACCESS.md`:
  - Superpowers
  - DBOS
  - StrykerJS
  - Andon
- **Nothing was installed into Brain or integrated.**
- The capability matrix is in `07-external-references/README.md`.

## 7. Investigative tools
Full details are in `10-experiments/TOOLKIT.md`.
- **Available:**
  - git with full history, rg, gh REST
  - node, tsx, typecheck, test:impacted and test:pg
  - cloud_brain reads
  - engineering and finish CLIs
  - Superpowers 7.0.2, which was installed this session; it had been enabled but absent
  - independent subagents
- **Not installed:** mutation testing, dependency-cruiser and chaos tooling.
  - These are not installed by instruction until the master packet.

## 8. Actual production state (07:02–07:15 UTC; `06-production-state/reading-2026-12-03T0712Z.md`)
- **Revisions and deploys:**
  - The canonical tip was `b2cec43`. Its Deploy was queued.
  - The last successful Deploy was `4ddded99` at 06:43.
  - The serving revision is UNKNOWN.
- **Capacity and queue:**
  - Claude routines were 0 of 12 busy, reported as "unexplainedly idle".
  - The free lane was 10 of 5, with 5,604 items waiting, reported as "database saturated".
  - The oldest ready item was about 95 days old.
  - 1,192 intents were blocked as `NO_SURFACE_SERVES_THIS_PROJECT`.
  - The Factory surface was `REAUTH_REQUIRED`.
  - 0 of 67 checked outputs were consumed.
- **GPU:** RUNNING, with 317 claims accepted in 24 h.
- **Hourly report:** 35 sections were unread, yet it said "no bottleneck".
- **PRs and sessions:**
  - 71 PRs were open, 48 of them from Factory.
  - The surge session PR #1565 was still pushing.

## 9. Most important preliminary observations
These are in `08-findings/preliminary-observations.md`.
- **Neither chain has completed on production.**
  - The autonomous planner produced 0 usable plans on every objective-only test.
  - 0 of 78 evidence-backed openings were handed to planning and adopted.
- **Most failures are handoff, routing and verification failures, not the queue core.**
  - 123 of 217 incidents are recurrences.
  - About 16 corrections caused new failures.
  - The verification layer is the largest mechanism group.
- **The shared Postgres** is the most recurrent technical limit.
- **"Verified" has 12 meanings.**
  - Factory counts "verified" as `/healthz`.
  - 101 of 130 Factory merges carried NOT_MET conditions.
- **The suspension of autonomous engineering is not enforced in code.**
- **There is a measured model-capability gap on the autonomous planner** (G). However, operational failures are overwhelmingly non-model.
- **Fifteen competing hypotheses** are in `09-hypotheses/README.md`, each with its smallest distinguishing experiment.

## 10. Readiness for the master packet
**Ready.** When the master packet arrives:
1. Save it verbatim as `release-02.md`.
2. Map it onto H1–H15.
3. Run the read-only experiments listed in `WORK-RECORD.md` before any change.

## 11. Genuine blockers
- **None prevents the investigation from proceeding.**
- The inaccessible items in §3 are gaps to close during the investigation, not blockers. Fly.io logs and a direct DB measurement may later need a credential that only the owner holds.
