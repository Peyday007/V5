# Capability matrix and responsibility map (2026-12-02)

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

## Capability matrix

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

## Responsibility map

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

## Where the limitations come from (§11)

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
