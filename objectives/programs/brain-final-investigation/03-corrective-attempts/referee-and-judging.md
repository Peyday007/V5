# Independent refereeing and judging: intent referee, hidden cases, committee, blind review, independent audits

Scope: `brain_intent_referee` / `brain_intent_judge_claim` (§128, see `instruction-fidelity.md`), §111 hidden-case
evaluator (`evolution-eval.yml`, `evolution_hidden_cases`), §117 investment committee
(`server/services/goals/committee.ts`), §127 blind review (`reviewsVisibleTo`, `blindReviewOf`), Factory review
rounds, and the practice of "independent evaluation by a separate subagent". Labels per `../CONVENTIONS.md`.

## 1. Problem each was meant to solve

| mechanism | date | problem (REPORTED from its § text) |
|---|---|---|
| §111 hidden-case evaluator | 2026-11-15 | "Of the operator's first nine commissions none was RESOLVED"; a fix was measured only after release; nothing chose between alternatives (`docs/ARCHITECTURE-RECORD.md:16633-16650`) |
| §117 committee | 2026-11-23 | a plan reported "reach 0.98" resting on one invalid leg (§116 audit, `docs/ARCHITECTURE-RECORD.md` §116); reviewers' agreement was not evidence |
| §127 blind review | 2026-11-30 | reviewers read another reviewer's verdict before forming their own |
| §128 referee | 2026-12-01 | proxy objectives passing every ledger (see `instruction-fidelity.md`) |
| independent-subagent audits | used from 2026-12-01 | a session grading its own work |

## 2. What was implemented (FACT, code paths)

- §111: `domain/evolution.ts` (452 lines), `services/evolution/experiments.ts` (780 lines for the services folder),
  `evolution-eval.yml`; hidden cases in the database only; `selectVariant` is code.
- §117: six deterministic roles; "No vote. Any FAIL fails"; the committee "can only take [acceptance] away"
  (`ARCHITECTURE-RECORD.md:17116-17140`).
- §127: a reviewer holding a live lease sees no other verdict until it records.
- §128: `server/services/intent/gate.ts` — deterministic rules plus a **recorded** semantic verdict from an
  independent principal. REPORTED (`autonomous-engineering/WORK-RECORD.md` §1): "No model runs it server-side."

## 3. Production record

| claim | what happened | label / source |
|---|---|---|
| §111 loop would adopt winning variants | Checkpoint 2026-11-16: "Experiments initiated / completed / alternatives rejected / adopted: **0 / 0 / 0 / 0**" | REPORTED `docs/evolution/CHECKPOINT-8H-2026-11-16.md:57` |
| hidden cases are independent of implementers | "Every hidden acceptance so far was written by the evaluating session (Claude). One was wrong (AC-1)" | REPORTED `autonomous-engineering/REPORT.md` §9 item 6; `ACCEPTANCE-CHANGES.md` AC-1 |
| hidden cases catch overfitting | Real-repo fix r01 passed the visible acceptance, scored 6/7 on the hidden check, "overfit" | REPORTED `REPORT.md` §3 |
| a review PASS means the work meets acceptance | 101 of 130 merged Factory PRs carry ≥1 acceptance condition rendered NOT_MET in their own body (e.g. #1360 "A01, A02 NOT_MET, review round 2 PASS"); "The release path does not read this status" | REPORTED `autonomous-engineering/evidence/factory-delegation-audit-2026-12-02.md:96-100` |
| Factory "verified" | RELEASE-VERIFY LIVE = serving revision contains the merge and `/healthz` answers 200; "a deployment-liveness check, not a check that the objective's outcome happened" | REPORTED same file lines 19-23 |
| referee blocks unverified release | hand-merged campaigns read LIVE without a verdict; COMPLETE set without referee; late REJECTED not re-read at merge | FACT commit message `af95a56a1` (2026-12-03) |
| referee governs published plans | "the referee owes verdicts on two published plans (PUBLISHED_UNREFEREED) and rejected a third" | REPORTED `coordinator/WORK-RECORD.md` §9 |
| Factory semantic judgment is independent | "a Factory campaign's semantic judgment is its independent review … the review is a reviewer's PASS and not a separate auditor" | REPORTED `instruction-fidelity/WORK-RECORD.md:318-320` |
| independent audits converge to acceptance | instruction fidelity release 02: three consecutive DIVERGES (`instruction-fidelity/WORK-RECORD.md:262-320`); execution reliability: eight evaluations, the first "REJECT for DONE", the sixth "REJECT", the seventh "rejected on one remaining point", the eighth "rejected, rightly" (`execution-reliability/WORK-RECORD.md` §6, §8, §10, §16, and lines 333, 372) | REPORTED |

## 4. What worked (contradicting evidence)

- REPORTED: the independent subagent audits found real defects every time (BEFORE_WORK reachable only in tests;
  `OPTIMIZES_MILESTONE` unreachable; a finding never RESUMED on production though the record said so; a 15/15
  re-arm ceiling stranding bins). The audits were effective as defect detectors.
- REPORTED: Brain's measurement detected regressions and opened 5 revert campaigns (#609, #1119, #1176, #1310, #1380,
  with z-scores) (`factory-delegation-audit…:90-95`). Detection worked; actuation did not (1 of 5 merged).
- REPORTED: the release gate caught real breakage on 11 open Factory PRs (same file, item 4).

## 5. Analysis

- INFERENCE (from §3): the judging layer is strong at *finding* divergence and weak at *binding* it. A verdict that
  is not read by the transition it should govern (NOT_MET not read by release; REJECTED not re-read by merge;
  PUBLISHED without verdict) is advisory, whatever its label.
- INFERENCE: judges and implementers are drawn from the same pool (Claude sessions and subagents writing both
  acceptance and fix; hidden cases authored by the evaluating session). Independence is procedural (who read what
  file first), not structural.
- INFERENCE: each independent-evaluation round re-opens the program, so "independent review" became a source of
  unbounded iteration (eight rounds on execution reliability within ~30 h) with no stated acceptance threshold for
  stopping.

## 6. Verdict

**Changed manifestation.** Judging mechanisms are numerous and do detect real defects; the recurring failure is that
their verdicts do not gate the transitions they are named after, and that "verified" means four different things
(Factory LIVE/healthz, finish-check DONE, failure-memory VERIFIED, improvement-loop KEPT). The same category —
completion claimed without the outcome — recurred after each judging layer was added.
