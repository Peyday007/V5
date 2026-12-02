# Capability matrix and responsibility map — first reading, 2026-12-02

Status words follow the assignment: DEMONSTRATED, PROMISING BUT UNPROVEN, BLOCKED BUT FIXABLE,
NOT CURRENTLY VIABLE, UNKNOWN. No confidence percentages. Each count names its source.
Server-side (no Claude) and Claude-delegated evidence are kept apart.

Sources:
- **S-bench**: blind-defect suite runs by session_01QF5Tk97o3auVvvbRBtTrky
  (`bench/engineering/`, workflow `Engineering incubation`): run 46852838521 (dev, free lane
  `auto/best-coding`), 46853922425 (dev, GPU `gpt-oss-20b`), 46854649520 (held-out, free lane).
- **F-audit**: `evidence/factory-delegation-audit-2026-12-02.md` — every `factory/*` PR (#31–#1504).
- **Prod**: `brain_operator_engineering`, `brain_operator_capacity` reads, 2026-12-02.

## A. Independent server-side engineering (no Claude)

| Capability | Tested scope | Attempts | Verified successes | Failures | Owner interventions | Limitations | Status |
|---|---|---|---|---|---|---|---|
| Diagnose a blind defect from the outcome alone | 12 small systems, 12 categories (S-bench dev) | 12 free / 10 GPU | 12 diagnosed (free) | 0 incorrect diagnoses | 0 | small systems only | DEMONSTRATED on small systems |
| Correct it (hidden acceptance) | same | 12 free / 10 GPU | 11/12 free (9 first attempt), 10/10 GPU (8 first attempt) | 1 incomplete (MISLEADING_SUCCESS) | 0 | — | DEMONSTRATED on small systems |
| Generalize to unfamiliar systems | held-out set (S-bench 46854649520) | 4 free | 2 | 2 incomplete | 0 | eventual rate drops 92% → 50% | PROMISING BUT UNPROVEN |
| Know when it is not done | dev + held-out | 16 free | — | **9 false completion declarations**, 2 tests weakened | 0 | the free lane claims success it did not reach; the GPU run had 0 | NOT CURRENTLY VIABLE without an external judge |
| Real Brain defects | peer's production-worktree run (feasibility benchmark defects) | in progress | — | — | — | — | UNKNOWN |
| Open a PR / reach release | — | 0 | — | — | — | harness opens a draft PR; the model holds no credential | BLOCKED BUT FIXABLE |
| Cost | GPU dev run | 10 | 10 | — | — | $0.197 attributed, 54 min wall | measured |

## B. Brain directing Claude (Factory: operator → director → improvement loop → Routine → review → release)

| Capability | Tested scope | Attempts | Verified successes | Failures | Owner interventions | Limitations | Status |
|---|---|---|---|---|---|---|---|
| Identify a problem itself | operator deficiencies, capability gaps, measured weaknesses (F-audit) | 227 campaigns | 227 objectives written by Brain | — | 0 prompts written by the owner | detection quality not separately measured | DEMONSTRATED |
| Decide delegation is the right intervention | director rules | 4 cause-less code questions | 0 | 4 routed to web research and REJECTED | 0 | fixed by PR #1515 (investigation-first) | BLOCKED BUT FIXABLE → re-test after deploy |
| Construct the assignment and dispatch Claude | Routines fire API | 227 | 227 PRs opened | — | 0 | Routines capacity 0/12 active today; surfaces need reconnecting | DEMONSTRATED |
| Get the result and inspect it | review session + integrate + gate | 227 | 130 merged | 8 failed the gate, 3 unmergeable | — | review accepts NOT_MET conditions (101/130 merges) | PROMISING BUT UNPROVEN |
| Recognize incomplete work and send a follow-up | attempts 2–3 | 38 follow-ups | 18 verified (47%) | 2 of the 18 later measured as regressions | — | — | DEMONSTRATED (partial) |
| Verify the final observable outcome | release verify | 130 merged | 52 "verified" | 76 unverified | — | "verified" = merged revision serves `/healthz`; outcome not checked | NOT CURRENTLY VIABLE (as built) |
| Undo a bad change | rollback | 9 | 0 | 9 × 403 | — | 4 measured regressions live | BLOCKED BUT FIXABLE (`ENG-ROLLBACK-2`) |
| Run without the owner | merges | 130 | 62 bot merges | — | 68 merges from the owner's account (shared with sessions) | release grant missing for 18 open PRs | PROMISING BUT UNPROVEN |

## C. Responsibility map (assignment §7, §11)

| Responsibility | Direct evidence | Related evidence | Missing experiment | Status |
|---|---|---|---|---|
| Small implementation defects | S-bench dev 11/12, 10/10 | Factory 130 merges | — | DEMONSTRATED (isolated) |
| Complex cross-system failures | none | Factory program repairs: 1 of 17 verified (OPP-04, RES-15-5 recur) | a multi-system planted defect | NOT CURRENTLY VIABLE on present evidence |
| Incorrect system design | none | — | design-level case | UNKNOWN |
| Missing capabilities | Factory capability-gap campaigns | merged, mostly unverified | outcome-level verification | PROMISING BUT UNPROVEN |
| Broken integrations | S-bench BROKEN_INTEGRATION 1/1 | rollback path broken for weeks, undetected | detector for a mechanism failing every time | PROMISING BUT UNPROVEN |
| Semantic instruction violations | S-bench SEMANTIC_OBJECTIVE_DRIFT 1/1; referee rejected #1494, #1498 | director's own drift (code question → literature) | — | PROMISING BUT UNPROVEN |
| Incorrect verification | S-bench INCORRECT_ACCEPTANCE 1/1 | release verification is liveness-only, unnoticed by Brain | `ENG-NOTMET-MERGE` repair | BLOCKED BUT FIXABLE |
| Poor research / planning intelligence | none | evolution suites exist (feasibility accuracy 0.882 < 0.95, unrepaired) | investigation-first on that gap after #1515 | UNKNOWN |
| Scheduling / resource allocation | S-bench SCHEDULING_FAILURE 1/1 | ROUTINES 0/12 idle beside work; open campaign "Add dispatch routine…" BLOCKED on a person | — | PROMISING BUT UNPROVEN |
| Its own unsuccessful strategies | follow-ups 18/38 | 4 rejected research questions repeated the same route | — | PROMISING BUT UNPROVEN |
| Failures in the systems that detect failures | this audit found rollback and verification broken; Brain's own loop had not | — | the server finding such a defect unaided | NOT CURRENTLY VIABLE |

## D. Authorization level today

**Level 0 (feasibility): met for both paths.** Level 1 (controlled engineering): met for the
server-side engineer on small isolated systems. Level 2: not met (held-out 2/4, false completions).
Level 3 (real Brain defects): Factory has been doing this for weeks, but its completion and
verification are not trustworthy (§B), so it does not earn Level 3 on outcomes. No level is granted by
this document; it records what the evidence supports.
