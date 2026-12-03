# Sections B, D, E, K: common causes, competing solutions, adversarial review, what not to build

Labels follow `../CONVENTIONS.md`. Sources:
- `../14-operation/*.md`: the operation's own investigations, 2026-12-03.
- `../02-failures/`, `../03-corrective-attempts/`, `../09-hypotheses/`: the initialization dossier.

## B. Common-cause map

Each underlying mechanism → the failures it produces. Today's concrete instances are in brackets.

| Mechanism | Status | Failures it explains | Does not explain |
|---|---|---|---|
| **M1. Produced work has no guaranteed consumer.** A stage records success without the next stage being able or obliged to take it. | **ESTABLISHED.** Code evidence today: `researchFunnel.ts:273-279` deferred evidence-complete openings with "no open question can move it"; the handoff refused a payer held as a card fact (`researchOperation.ts:976`); routine intents went to a lane whose workers were not project members (`router.ts:699,866`); non-cash goals are excluded by the research sprint, discovery, the main planner and plan-ready review (`goalSprint.ts:66`, `discovery.ts:119`, `plan.ts:2555`, `planReady.ts:180`). | Opportunities never reaching planning (67/68 → 0 adopted). Idle routines beside 1,192 blocked intents (MG-06, ~20 recurrences). Parked research rounds never re-driven. Consumption measured 0 of 67. Packet hypotheses B and C. | DB saturation. Release delay. |
| **M2. Verification establishes proxies, and unknowns become favourable conclusions.** | **ESTABLISHED.** `operationsReport.ts:200,348` concluded from 35 unread sections. Factory "verified" means deployed and serving `/healthz` (101/130 merges carried NOT_MET). The survey checker excluded source and objective files (`survey.ts:529`); the survey model could not open files (`:268-277`). | Fixes declared done and not read back. The owner discovering deficiencies. The 66 % survey "refusal" misread as a false-claim rate. The engineering watch recertifying a reverted fix. Packet hypotheses E, I, M. | Why the first failure happened. |
| **M3. One shared, small database pool carries serving, supervision, reports, research and verification; read volume scales with *backlog*, not useful work.** | **ESTABLISHED in code**, size **REPORTED**. Pool: 10 (8 work), pooler limit 15 last measured 09-20. Free-lane claim loops re-scan the whole claimable queue per slot every 20 s, and re-ask up to 50×. `verifierAdmission` ran 132 of 162 statements per idle take (`auditAdmission.ts:211`). | "Database saturated" readings (23 incidents). The GPU held below target. Reports that run out of read budget, which then feeds M2. Coordinator timeouts. Packet hypothesis D. | Handoff losses (they happen without contention). |
| **M4. The release path is slow and noisy.** | **ESTABLISHED.** 100 Deploy runs: 34 red (19 in timing-sensitive tests). 27 green-but-superseded runs released nothing. Median merge→live 99 min. Test selection misses non-import file reads (`test-impacted.mjs:155`, the #1562→#1564 gap). | Corrections waiting to deploy. Fixes not measured within a session. "72 % of critical path in release queue". Packet hypothesis L. | — |
| **M5. The implemented planning chain does not match the governing objective.** The glass ball says "unfamiliar objectives". The main planner, research sprint, discovery and review serve **cash goals only**. Non-cash objectives reach a thinner model-only planner that does not see unread terms. | **ESTABLISHED.** Gates listed under M1. fi1203: 2 of 5 held-out objectives had quantitative terms dropped or misread by deterministic code before any model reasoned. | 0/46, 0/12, 0/30 objective-only results. Evaluation through one commercial goal. The 0.90 threshold confusion. Packet §9, §11. | Model capability. |
| **M6. Correction by addition, by many parallel owners, faster than the release cycle.** | **ESTABLISHED (counts) / INFERENCE (effect).** 43 orchestration mechanisms. Owner releases every ~3.4 h against a 7.3 h median cycle. Two engineering sessions with different instructions. Fixes for NO_SURFACE treated its effects: backoff, watchdog exclusions, "operator write" (`14-operation/routing-idle-routines.md`). | Recurrence after "fixes" (123 of 217 incidents). Correction-induced failures (~16). The suspended program still running (watch active until 07:5x today). Packet hypotheses G, H, N, F. | — |
| **M7. Model capability on the autonomous planner.** | **REPORTED, measured on a fixed exam:** gpt-oss 14/30, fallback 1/30. **Not re-measured here under fair conditions.** | Part of the planning gap *after* M1/M5 are removed. | Most operational failures (only F-178 shows model reasoning failing on Brain's own work). Packet hypotheses J, K. |
| **M8. Session-dependent continuation.** | **ESTABLISHED.** Durable work items exist for research. Engineering and planning *sessions* are not durable; cron delivers 3–43 %. | Interrupted surge investigations. Lost releases (exit 137). Packet hypothesis A. | Research-chain losses (those are M1/M3). |

**Rejected or weakened.**
- **"The queue's ownership core is unsound": weakened.** The claim is a single-statement CAS with a lease generation. The defects found are around it: three statements without a transaction, and a late result refused even when nobody else took the item (`../07-external-references/COMPARISON.md`). They are not in the ownership core itself.
- **"Models are the primary obstacle": not supported for operations.** The failures traced today were all deterministic code or verification.

**The owner's central question: why does individual competence not compose?**
- M1 and M5 mean the *connections* between competent parts are wrong or missing.
- M2 means nobody can see that.
- M4 and M6 mean that when someone does see it, the correction arrives late, is not read back, and is applied by a different session with different instructions.

## D. Competing solutions (packet §53)

| | Approach | Addresses | Leaves | Cost / time | New dependencies | Owner involvement | Risk |
|---|---|---|---|---|---|---|---|
| A | Keep the architecture; fix the demonstrated first-failure points, then read each back on production | M1 instances, M2 report, M3 hottest read, M5 reader | M5 structurally (non-cash planner), M4, M6, M7 | Hours per fix. **Done in this operation** (PR #1569) | none | none per fix | Low. Each fix is small and tested. It does not change the rate at which new handoff defects appear. |
| B | Replace the queue/scheduler with a library (pg-boss, graphile-worker, DBOS, Temporal) | M8, part of M3 | M1, M2, M5 (not queue problems) | Days to weeks plus migration | Yes. A second scheduler on the saturated DB, or a separate service | Medium | High. The comparison shows each either adds DB load or lacks heartbeats. §129 rejected DBOS/Temporal for the same reasons. |
| C | Simplify: remove redundant clocks and supervisors; move cron into the in-process clock (graphile-worker's design) | M6, M8, part of M3 | M1, M2, M5 | Days | none | low | Medium. Removal can drop a responsibility nobody listed. Needs a responsibility inventory first. |
| D | Narrow alternative for one failing responsibility: make each stage's handoff an explicit, checked contract (consumer must exist and acknowledge) | M1 generally | M3, M4, M7 | Days | none | low | Medium. It is another mechanism unless it *replaces* the ad-hoc gates. |
| E | Minimal direct chain per glass ball through existing working parts. Planning: a session-written plan checked by Brain's deterministic gates; that already works. Opportunity: funnel → handoff with today's fixes | Demonstrates the outcome now | Autonomy (needs a session) | Already exists for planning | none | Low, but a session is needed | Low. Honest only if described as session-supervised. |
| F | Conclude the architecture is unjustified; replace or discontinue | All, by removal | — | — | — | — | Discards working parts: the queue core, the deterministic plan checks, the evidence store. |

## E. Adversarial review of the leading approach (A + E, with C later)

- **"A is the same pattern that failed before: fix symptoms, declare done."**
  - Difference that must hold: every fix in #1569 targets a *cause* with code evidence (why the bins were in the routine queue, not the refusal), and each names a production read-back.
  - If the read-back is not done, this objection wins. The verdict records each read-back result or its absence.
- **"Fixing first failure points just exposes the next one."** Likely true. The opportunity agent says openings with open questions still need research, and planning has adopted 0. A does not establish the chains; it lets them be measured.
- **"M5 cannot be fixed by small changes."** True for non-cash objectives. The smallest change is to route a non-cash goal through `objectivePlan.ts` with the unread terms passed in. That is a new capability, not a fix, and is out of scope in 8 hours.
- **"The DB fix is from the suspended surge."** It is a 30-line read cache with a monotonic invariant: a refusal never becomes an admission. It is taken because it removes the measured hottest read on the path that limits research. The surge itself is not resumed.
- **"Release latency will hide the result."** Measured median merge→live is 99 min. The window allows about one read-back cycle. Recorded as a limit, not hidden.

## K. What should not be built

- Another supervisory, coordinator, watchdog or reporting layer. 43 exist. M2 and M6 show adding them made the system harder to read.
- A second queue or workflow engine (DBOS, Temporal, pg-boss, BullMQ) on the saturated database. Redis for BullMQ. Kubernetes for Chaos Mesh.
- A broad mutation-testing or chaos campaign. At most one fast-check model test of the queue on both databases.
- Restarting the autonomous engineering incubation, the engineering watch, or the surge.
- More instruction-enforcement text. The defects found were in code paths, not in the instructions.
- A "non-cash planner" written in this window without an owner decision on scope (M5).
