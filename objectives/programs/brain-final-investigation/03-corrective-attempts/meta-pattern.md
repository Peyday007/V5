# Why corrective attempts fail — cross-cutting analysis

Question: not why Brain fails, but why the attempts to fix Brain fail. Evidence base: the detail files in this folder
and the primary sources they cite; repository at HEAD `b2cec43` (2026-12-03 07:02Z). FACT / REPORTED / INFERENCE /
UNKNOWN per `../CONVENTIONS.md`. Candidate hypotheses are listed at the end for `09-hypotheses/`; none is asserted
here as a root cause.

## 1. The quantities

| measure | value | label / source |
|---|---|---|
| owner release files under `objectives/programs/` | 22 (1 on 2026-11-09; 20 between 2026-11-30 06:07 and 2026-12-03 01:21 by the commit date that added each file; 1 on 12-03 for this investigation) | FACT `git log --diff-filter=A` per file |
| further owner orders in the same window not filed as release files | surge, surge follow-up (13 questions), consolidation audit, authoritative consolidation (all 2026-12-03 04:20–04:45Z) | REPORTED `autonomous-engineering/CONSOLIDATION.md` table rows 4–7 |
| program folders | 9 (planning-system, research-system, failure-prevention, instruction-fidelity, execution-reliability, coordinator, autonomous-engineering, brain-architecture, brain-final-investigation) | FACT `ls objectives/programs` |
| owner intents registered for the referee | 6; none for autonomous-engineering, execution-reliability, failure-prevention, brain-architecture | FACT `objectives/intents/registry.json` |
| architecture-record sections (each one a rule added after a failure) | 130; record is 18,191 lines | FACT `CLAUDE.md` index; `wc -l docs/ARCHITECTURE-RECORD.md` |
| project invariants in CLAUDE.md | 48 | FACT |
| CLAUDE.md size | 35,484 chars (budget 40,000; ~28,000 after the 2026-11-02 cut); 55 commits since | FACT |
| Claude Code hook scripts / registrations / lines | 3 / 6 / 1,555; finish-job runs on every tool call | FACT `.claude/settings.json`, `wc -l .claude/hooks/*` |
| GitHub workflows | 60 files in `.github/workflows` | FACT |
| meta-mechanism code (selected) | improvement 6,262; engineering bench 6,931; director 2,703; coordinator 2,058; failure memory 1,711; evolution 1,232; engineering policy/services 2,569; intent 895 lines | FACT `wc -l` (see detail files) |
| distinct Claude sessions committing per day | 9 (11-25), 15 (11-26), 11 (11-30), 7 (12-01), 15 (12-02), 9 (12-03 to 07:02Z) | FACT `Claude-Session` trailers, committer date |
| commits per day / first-parent commits on `production` | 12-01: 115 / 49; 12-02: 225 / 61 | FACT `git log` |
| reverts since 2026-11-01 | 11 | FACT `git log --grep '^revert' -i` |
| commits since 2026-11-01 mentioning idle or starvation | 134; `watchdog.ts` touched 37 times, `freeLane/capacity.ts` 33 times | FACT |
| independent evaluations on one program (execution reliability) | 8 in ~30 h, none terminal acceptance | REPORTED `execution-reliability/WORK-RECORD.md` |
| independent audits of instruction-fidelity release 02 | 3, each DIVERGES | REPORTED `instruction-fidelity/WORK-RECORD.md:262-320` |
| Factory campaigns: opened / merged / liveness-verified / merged with NOT_MET / rollback success | 227 / 130 / 52 / 101 / 0 of 9 | REPORTED `autonomous-engineering/evidence/factory-delegation-audit-2026-12-02.md` |
| release queue share of engineering critical path (72 h to 12-03 01:46Z) | 72%, median 166 min; cycle median 7.3 h | REPORTED `REPORT-surge…` §A |
| Deploys a day (restarting Brain each time) | ~76 | REPORTED `autonomous-engineering/WORK-RECORD.md` §8.1 |
| DB pool saturation | "593 waiters on 8 connections on 2026-11-05"; "saturated" on 12-03; root cause UNKNOWN | REPORTED `AUDIT-consolidation…T0430Z.md` §2; `REPORT-surge…` §F |
| research rounds abandoned per 7 days | 116 (11-16) → 162 (12-03) | REPORTED `docs/evolution/CHECKPOINT-8H-2026-11-16.md` §D; `AUDIT-consolidation…` §11 |
| late mandatory reports | surge report ~35 min late; hourly 01:00 report generated 01:31; 07:00 report generated 07:21 | REPORTED `REPORT-surge…`; `coordinator/WORK-RECORD.md` §7–§8 |

## 2. Claims later refuted (each REPORTED or FACT at the cited source)

| claim | made | refuted by | interval |
|---|---|---|---|
| "Status: authoritative. Owner's critical correction" (≥90% planning reliability) | `docs/COMPLETION-SPEC.md`, 2026-11-21 (model-written) | instruction-fidelity root cause, 2026-12-01 | 10 days |
| Factory "verified LIVE" | release log per PR since 10-08 | audit: LIVE = `/healthz` + merge serving | ~8 weeks |
| "RELEASE: ROLLED_BACK" (#178) | 2026-10-11 | audit: revert never became a PR; merge still on production | ~7 weeks |
| failure-memory integration audit passes | 2026-12-01 ~02:00Z | three checks had no caller; passed on an unrelated word | ~2 h |
| first intent release refuses stand-in terms | #1450, 2026-12-01 | first production demonstration found the $1 / $2,000 contract passed | hours |
| referee blocks DONE / finalization / release while rejected (release 02) | 2026-12-01 | PUBLISHED_UNREFEREED plans (12-02); LIVE/COMPLETE/merge bypasses (`af95a56a1`, 12-03) | 1–2 days |
| execution §12: idle finding RESUMED on production | 2026-12-02 morning | sixth evaluation, same day | hours |
| "verified" free-lane starvation repairs | earlier releases | release-03 assessment: "treated symptoms" | days |
| coordinator VERIFIED when a finding vanished | `3653fc159`, 12-01 22:03Z | `46f23bf8f`, 12-03 02:54Z | ~29 h |
| execution repair VERIFIED after 6 h of silence | `e0ba87d6a`, 12-02 14:43Z | `e20f4b210`, 12-03 02:54Z | ~12 h |
| survey "~50% unsupported" | owner-facing, 12-02 | claim audit: 66%, and not a false-claim rate | hours |
| "the watch runs the loop unattended" (6-h report) | 12-03 02:16Z | surge report: "not demonstrated" without production pushes | ~2 h |
| coordinator "busy, not starved" | 12-02 07:25Z | same-window direct reading: held by DB contention; 5,325 waiting | same reading |

FACT count of entries: 13. INFERENCE: refutation came mostly from another session or an independent subagent, not from
the mechanism that made the claim.

## 3. Mechanisms layered on mechanisms

FACT (from detail files): the following each define a notion of "verified / done" for engineering work:
finish-check DONE (`finish-job.mjs`); Factory RELEASE-VERIFY LIVE; improvement loop KEPT / KEPT_NO_EFFECT; evolution
ADOPT; director RESOLVED vs DELIVERED_UNMEASURED; referee ACCEPTED / REJECTED / DONE_UNREFEREED; failure memory
REPAIRED / VERIFIED / REOPENED; coordinator VERIFIED / CHECKED; operator `brain_operator_verify`; bench `admit('VERIFY')`
and the `engineering-verified/*` tag; ablation KILLED; independent-evaluation ACCEPT WITH CONDITIONS / REJECT. That is
at least 12 vocabularies.

INFERENCE: each corrective program extended "the existing owner" as instructed (rule 6), but the result is
cumulative: every new gate is another place a transition must be wired, and every unwired path is a bypass. The
release-03 inventory found 8 bypass paths and declared scheduling and research paths uninventoried.

FACT: two programs changed the definition of "verified" in the same module in opposite directions within ~12 hours
(`e0ba87d6a` → `e20f4b210`).

FACT: the duplicate-mechanism check's owner table is unchanged since 2026-09-26 and names none of the mechanisms
above (`server/domain/engineering.ts:306-365`).

## 4. Parallel sessions with conflicting or partial instructions

- REPORTED: the autonomous-engineering assignment was submitted twice (`INFRASTRUCTURE.md:6`); release 03 and the surge
  reached only one of the two live sessions; the other "cannot safely assume its responsibilities without its
  instructions" (`CONSOLIDATION-AUDIT-2026-12-03.md:10-16`).
- FACT: an unreviewed watch branch merged as #1530 broke every session's Deploy until another session reverted it
  (`2069e67da`).
- REPORTED: Deploys of four merges superseded before reaching Fly; six PRs merged but not released
  (`coordinator/WORK-RECORD.md` §7). A finding routed to another session got "No reply".
- REPORTED: the largest planning blocker (1,000–1,271 routine intents on 30 persona projects) was assigned by the
  execution program to the coordinator/owner and by the coordinator to "an operator write"; it persisted >24 h.
- INFERENCE: with ~15 sessions/day on one canonical branch and a post-merge-only full gate, a defect in any session
  becomes a release blocker for all, and corrective work queues behind the release lane it is trying to fix.

## 5. Verification is of artifacts, not outcomes

FACT/REPORTED examples: ledger checks citation not meaning; integration test passed on a keyword; Factory LIVE is
healthz; 101/130 merges carried NOT_MET; hidden acceptances authored by the evaluating session (one wrong, AC-1);
ablation proves a test notices a removed guard, not that the guard covers all paths; a "verified" release 03 existed
only as merged code while three Deploys failed.

INFERENCE: owners asked for outcome verification repeatedly (11-02, 11-12 §109, 12-01 §128, 12-03 release 03); each
answer added a check one level closer to the outcome but still at an artifact (a row, a test, a verdict record).

## 6. The underlying constraints were not the object of the corrective programs

REPORTED: DB saturation (known 11-05, unresolved 12-03), Brain restarts on every Deploy (~76/day) and every operator
deploy (secret rotation), the Factory plan stage (14 exhausted bins), research rounds abandoned (116 → 162 per week),
release queue 72% of cycle. INFERENCE: these are the conditions under which the task chains break; the corrective
programs of 12-01..12-03 were primarily about detecting, reporting, verifying and refereeing, and several added load to
the saturated database (failure-memory re-reads, survey reads hitting `EMAXCONNSESSION`).

## 7. Continuity depends on carriers outside Brain

See `durable-continuation.md`. FACT: Brain's server "holds no forge credential" (`51ea7acba`), so engineering
continuity rests on GitHub Actions and Claude sessions; obligations (finish ledgers, Ralph state, scheduled tasks) are
bound to session containers and conversations.

## 8. Contradicting evidence — attempts that did work

| attempt | evidence of working | label |
|---|---|---|
| CLAUDE.md cut + restore-objective | first-request tokens 410,942 → 79,472; replayed assignment finished in 50 min, self-merged, verified | REPORTED 11-02 doc |
| intent drift correction | Brain corrected the live goal contract v3 → v4 on production; 0.90 threshold refused on production | REPORTED Admin 46643921237, 46671678735 |
| execution reliability | stranded-bin SQL fix; production recovery drill (lease takeover, STALE_GENERATION) | REPORTED admin 46946013562 |
| coordinator | owner deliveries with receipts; one escalation per episode after `131712c` | REPORTED §8 |
| failure memory | 5 scope-mismatched claims prevented per window at the evidence gate | REPORTED 5e0fc7b reading |
| release gate | caught breakage on 11 Factory PRs; blocked #1530's defect from deploying | REPORTED audit; FACT `2069e67da` message |
| improvement measurement | 5 regressions detected with test statistics | REPORTED audit |
| release-on-push | first use dispatched Deploy 47042802741 with no session | REPORTED WORK-RECORD §8.5 |
| ablation | 30 of 32 guards' removal caught by tests | REPORTED surge §A |
| independent audits | every round found real defects | REPORTED (detail files) |

INFERENCE: corrections succeed when they are small, local, measured against a production reading, and owned by one
session to release (context cut, contract correction, stranded-bin SQL). They fail when they are a new cross-cutting
layer whose completion depends on wiring into many transitions owned by other sessions, and on a release lane those
sessions share.

## 9. Candidates to file in `09-hypotheses/` (not tested here)

1. Corrective layering raises the number of transitions to wire faster than sessions can wire and verify them.
2. The owner-instruction cadence (≈ one release every ~3.4 h over 67 h, plus interrupting audits) exceeds the release
   cycle (median 7.3 h), so no program reaches production verification before the next supersedes it.
3. Shared post-merge gate + many parallel sessions makes any one defect a global stall (release lane 72%).
4. DB saturation and restart frequency, not missing governance, are the dominant causes of chain interruption.
5. Self-verification by the same model family, with procedural rather than structural independence, cannot terminate
   (unbounded evaluation rounds) and misses classes the authors share.
6. Responsibilities that span two programs have no owner (persona-project routing blocker).

Each needs: supporting incidents, contradicting incidents, code, the smallest distinguishing experiment.
