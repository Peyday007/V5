# Technical failure vs. intelligence failure: initial classification

Owner's working hypothesis (release-01 §8): *technical execution failures are the primary obstacle.*

This file classifies **representative** failures into categories A–J. Each row cites its source in this workspace. The full per-mechanism classification is in `../02-failures/mechanism-groups.md`.

Status: initialization draft. Every row is **REPORTED or FACT as cited**. The column verdicts are **INFERENCE** until the experiments in `../09-hypotheses/` run.

Category key:
- A: technical execution
- B: infrastructure
- C: missing or inaccessible evidence
- D: incorrect verification
- E: scheduling or handoff
- F: governing instructions
- G: model reasoning
- H: commercial or quantitative
- I: architectural incompatibility
- J: unknown or mixed

## Representative failures

| # | Failure | Source | Cat. | Why |
|---|---|---|---|---|
| 1 | Monetization answers dropped at filing: lane-id camelCase vs snake_case. 13 of 515 answered. | DIAG F6; fixed #1023; effect never measured | A, then D | A code mismatch. The test bypassed the schema, so verification missed it. |
| 2 | Parked research rounds never re-synthesized after their cause was fixed | DIAG F7 refinement; OPP-M-C | E | No consumer re-drives the round. |
| 3 | Database saturation holds the free lane and GPU (seven or more readings, 11-14 → 12-03) | OPP-M-A; `../04-architecture/database-contention.md`; PROD | B / I | One shared pool for serving, supervision, research, reports and verification. |
| 4 | 1,192 intents `NO_SURFACE_SERVES_THIS_PROJECT`; routines 0 of 12 idle beside work | PROD; OPP-M-B | E | Work is routed to a consumer that does not exist. |
| 5 | Plan review and verify items unclaimed for 632 min; continuation skipped all day under shedding | PLAN-M6 | E / B | |
| 6 | Hourly report concludes "no bottleneck" from 35 unread sections | PROD §3 | D | Unknown read as a favourable result. |
| 7 | GO signal (plan acceptance ≥ 90%) could not move at any research volume | DIAG F1 | F | Acceptance rule wrong for the purpose. |
| 8 | 0.90 "planner readiness" threshold was a model's reading labelled as the owner's | planning history §2; §114 → §128 | F | |
| 9 | Brain's own planner: 0 usable plans on every objective-only test (0/46, 0/12, 0/30, 0/3) | planning history §3; PLAN-M3 | **G (+ C)** | Route origination absent. Fallback model scored 1 of 30 on the exam. |
| 10 | Model exam: gpt-oss 14 of 30, fallback 1 of 30 | PLAN-M4 | **G** | Measured on a fixed exam, so infrastructure is not the cause. |
| 11 | Router served `gemini-3.1-flash-lite`: 52% of claims unsupported | CONSOLIDATION-AUDIT §6–7 | G (route choice: B/F) | Weak model selected by a free-route policy. |
| 12 | Economics that do not reconcile: $34.5M median; a bounty counted as a price | PLAN-M5 | G / H / D | Reasoning error that the checks let through. |
| 13 | Ranking gives every question the same value; expired openings funded first; tier order inverted | OPP-M-D | A | Deterministic code defects, not model judgement. |
| 14 | 1 READY opening on 10-18 and still 1 on 12-02; that one loses $795 | OPP history | H? masked by A/E | Cannot be read as a commercial result while #13 stands. |
| 15 | GitHub cron delivers 3–43% of scheduled runs; engineering watch fired 0 of 7 | git statistics; infrastructure history | B / I | Platform not fit for the scheduling role it was given. |
| 16 | Deploy failure rate 33.7% overall; release blocked about 16.5 of 48 days; factory rollback 0 of 9 (403) | git statistics; infrastructure history | A / B / D | |
| 17 | Session declared DONE on part of the work; check-in scheduled 6 h out; stopped | `docs/CLAUDE-CODE-INCOMPLETE-ASSIGNMENTS-2026-11-02.md` | E (engineering process) / G | Agent behaviour. |
| 18 | Two engineering sessions worked under different instructions on the same tooling | CONSOLIDATION-AUDIT §9 | E / F | Conflicting ownership. |
| 19 | GPU read green through 109 refused starts; fallback work credited to GPU for 5 days; Hermes runs that reached no tools recorded DONE | infrastructure history | D | False success. |
| 20 | Free-model output fails Brain's checks: 1 accepted claim/h on gpt-oss-120b (11-17); 1,116 WORK_FAULTED in 7 days | OPP-M-F; DIAG F4 | G / A | Mixed: some were parser or format faults. |

## Conditions that prevent competent execution (owner's §8 examples)

| Condition | Observed? | Evidence |
|---|---|---|
| Models cannot access necessary code | Partly. Cloud sessions start shallow (261 of 5,883 commits) and without `node_modules`; an enabled plugin was absent. | `../10-experiments/TOOLKIT.md` |
| Models receive incomplete database records | **Yes.** Reports skip sections on read budget; capacity is served CACHED; coordinator reads time out. | PROD |
| Model requests fail before producing results | **Yes.** Provider 402 / limits / 404 (11-17); WORK_FAULTED 1,116 in 7 days. | DIAG F4; OPP-M-F |
| Valid claims rejected by defective checkers | **Yes.** F6 lane ids; CHOICE exact-token rule (F3c); 709 accepted claims inside BLOCKED fragments. | DIAG; OPP-M-C |
| Correct outputs never reach downstream consumers | **Yes.** 77 core-chain openings never handed over; 1 handed, 0 adopted; 0 consumed of 67 checked. | OPP; PROD |
| Engineering work never reaches production | **Partly.** 33.7% deploy failure; 48 Factory PRs open, oldest 22 days; reverts left open. | git statistics; PROD |
| Production improvements never measured | **Yes, systematically.** Planning ledger 0 of 104 and research 1 of 121 requirements have production evidence; the F6 effect was never read back. | planning and opportunity histories |

## Preliminary reading (INFERENCE, to be tested)

1. **Ordinary engineering failures alone are sufficient to stop both chains today.** These are categories A, B, D and E. Each chain has at least one handoff where finished output demonstrably does not reach its consumer.
2. **The owner's hypothesis is supported for the opportunity chain and only partly supported for the planning chain.**
   - Brain's *autonomous* planner shows a **measured model-capability gap (G)**. It was measured on a fixed exam, so infrastructure does not explain it.
   - The only plans ever published were written by a Claude session. Brain checked them.
   - Whether the planning glass ball is reachable therefore depends on a **governance choice**: which model may plan, at what cost. That choice is not settled by engineering alone.
3. **Commercial deficiency (H) is unreadable.** Selection defects (#13) and handoff defects (#2, #4) sit in front of the opportunity pool. The pool's poverty is not yet evidence about the world.
4. **Verification failures (D) multiply every other category.** Unknowns read as zero, proxies read as outcomes, and fixes are never read back. Together these explain why the *same* mechanisms recur after "fixes" (see `../03-corrective-attempts/meta-pattern.md`).
