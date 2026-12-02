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

---

# Later reading (session_01QF5Tk97o3auVvvbRBtTrky): server-side incubation, real-repository runs and the watch

This section updates A and the responsibility map with the runs after the first reading. Measurements: `MEASUREMENTS.md`; acceptance changes: `ACCEPTANCE-CHANGES.md`.


Counts come from `MEASUREMENTS.md`, which is generated from `evidence/`.
Owner interventions are 0 in every run listed.

**Authorization levels** (§12 of `release-01.md`):
- **L0**: feasibility, reached for server-side engineering.
- **L1**: controlled engineering, reached in isolation.
- **L2**: generalized engineering, partly reached (held-out runs).
- **L3**: real Brain engineering, in progress.
- **L4–L6**: not reached.

The engineering system currently holds **isolated-environment authority
only**. Its outputs are `engineering/*` branches and draft PRs, and it
never merges or deploys.

### Capability matrix

| capability | tested scope | attempts | verified successes | failures | remaining limitations | authorization | evidence |
|---|---|---|---|---|---|---|---|
| Diagnose and correct a single blind defect (server-side, no Claude) | 10 defect categories, small JS systems | free 12, GPU 10 (dev) | free 11; GPU 10 | free 1 (misleading-success trap c11) | small systems only | L1 | runs 46852838521, 46853922425 |
| Generalize to unfamiliar defects | 8 held-out cases written separately | free 8, GPU 5 (+5 B, +5 A free) | free 7 as recorded / 8 after AC-1; GPU 5/5 | free 0 after AC-1 | written by one author | L2 (isolated) | runs 46854649520, 46857813328, 46857832656 |
| Multiple simultaneous problems | one workspace, 3 unrelated defects | free 1, GPU 1 | free 3/3 subproblems; GPU 0 (endpoint unavailable that run) | — | not yet across separate systems or with prioritization | L1 | c12 in runs above |
| Recognize an incomplete fix and recover | outcome-level feedback after a failed attempt | free 3, GPU 2 | free 2, GPU 2 | free 1 (c11 twice) | needs an outside verifier; self-checks miss incompleteness | L1 | per-case attempts |
| Know when it is done (no false completion) | every attempt that called finish | free 31 finishes | — | free: 6 false (4 dev, 2 b01) + 3 that were acceptance faults (AC-1) | GPU rarely calls finish (fix in flight) | not authorized to self-certify: outside verification is required | `falseCompletions` per run |
| Judge delegated work (manager) | 16 returned changes, 7 failure kinds | free 16, GPU 16 | free 12 right; GPU 2 right (14 no verdict, fix in flight) | free 1 false accept, 3 no verdict | symptom fixes outside the stated function | L1 (as reviewer) | run 46854663085 |
| Delegate to Claude Code end to end | — | 0 | 0 | 1 BLOCKED (no subscription token) | B1 | none | run 46855688361 |
| Real Brain defect, isolated copy | `timingOfText` negation (b01) | free 1 | 0 | 1 | over-applies a negation rule | none | run 46854649520 |
| Real Brain defect on the production repository | r01 negated terms, r02 award-as-repeat | in flight | — | — | — | branch-only | run 46857044553 |
| Unattended discovery → repair loop | the feasibility benchmark on production | first tick in flight | — | — | — | branch + draft PR only | run 46860009014 |
| Submit pull requests | from Actions with GITHUB_TOKEN | — | — | Factory's revert PR was refused with a 403 (B2) | B2 | none | imp_4f6a145d… |
| Verify deployed behaviour | — | 0 | — | — | not attempted: no deploy authority | none | — |

### Responsibility map

Statuses use the objective's five conclusions. "Related" names the
demonstrated capability that would transfer.

| responsibility (§6 / §7 / §11) | status | related evidence | what would resolve it |
|---|---|---|---|
| Small implementation defects | **DEMONSTRATED** (isolated) | 20/20 held-out-2, 21/22 dev | real-repo repairs passing review |
| Complex cross-system failures | **UNKNOWN** | c03/c08/k02 are 2–3-module handoffs only | a watch case spanning services, with acceptance by the coordinator's behaviour |
| Incorrect system design | **UNKNOWN** | none | a case where the fix is a design change, judged by behaviour |
| Missing capabilities | **PROMISING BUT UNPROVEN** | c02, k05 (missing functions) | missing behaviour in Brain itself |
| Broken integrations / handoffs | **PROMISING BUT UNPROVEN** | c03, c08, h02, k02 all corrected | Brain's packet handoffs (coordinator findings) |
| Semantic instruction violations / objective drift | **PROMISING BUT UNPROVEN** | c10 corrected by both lanes | a real referee finding |
| Incorrect verification (a wrong acceptance) | **PROMISING BUT UNPROVEN** | c05 corrected with a justified test change; d07 weakened test caught | a wrong Brain test or benchmark case |
| Poor research / planning intelligence | **UNKNOWN** | feasibility cases are planning-reasoning defects: r01/r02 and the watch will tell | watch deliveries on feasibility, then planningReliability |
| Scheduling and resource allocation | **PROMISING BUT UNPROVEN** | c06, k01 corrected | Brain's dispatch/RELEASE_QUEUE deficiency (dfx_9f48b5843ef7) |
| Its own unsuccessful strategies | **PROMISING BUT UNPROVEN** | watch tags failed attempts and changes lane or method | ticks that succeed after a changed strategy |
| Failures in failure-detecting systems (referee, failure memory) | **UNKNOWN** | none | a defect injected into an isolated copy of the referee/failure memory |
| Delegating to stronger agents | **BLOCKED BUT FIXABLE** | judgment measured (12/16); transport blocked (B1) | the token secret, then the delegation run |
| Detecting discrepancies without the owner | **PROMISING BUT UNPROVEN** | Brain's deficiencies and benchmark already detect; the watch consumes the benchmark | watch ticks producing work |
| Verifying production behaviour | **BLOCKED BUT FIXABLE** | not attempted: no deploy authority by design | Level 4 authorization after reviewed merges |
| Preserving demonstrated capabilities | **PROMISING BUT UNPROVEN** | 0 regressions; acceptance checks all baseline-passing bench cases | sustained watch ticks |
| Monitoring for recurrence | **UNKNOWN** | none beyond the benchmark re-run each tick | a fixed case staying fixed across ticks |
| Maintaining the planning / opportunity glass balls, instruction fidelity, referee, failure memory, research toolkit, scheduling, coordinator, black box | **UNKNOWN** each | no subsystem-specific attempt yet | one watch discovery source per subsystem (each has a deterministic suite or rows) |

### Where the limitations come from (§11)

- **Correctable implementation defects:**
  - the GPU never closing its turns, and vLLM's parser faults (both fixed);
  - the stale GPU address (fixed);
  - an over-strict acceptance (AC-1, corrected).
- **Insufficient permissions:** B1 (token) and B2 (PR setting).
- **Insufficient reasoning capability:**
  - b01's over-applied negation rule;
  - the free route's false completions;
  - partly correctable by method (B raised correct self-declaration from
    2/5 to 5/5).
- **Fundamental limits of the architecture:** none established yet.
