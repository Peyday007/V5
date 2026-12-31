# G3-03cg — new revision/check/review/contract/invalidations withdraw provisional spend admission

Observation 2026-12-31 17:14 UTC. Exact G3 starting branch dbdbdbfb2b237acc47c2fb6ec8413d8d1cf5e955, CP b87f57c41280850e6fb018a582cceeda864f1a63, G2 0af4634068721e741d6f9502fd772df9b761e328 (joint handoff V4 #2 #8260342433; current G2-142 spending identity unchanged). Only local disjoint source edits; parent owns remote CAS. No real commitments, external effects, private records, approvals, paid work, new producer or other branch writes.

## Defect and exact correction

Prior native 03cf fenced publication event IDs, goal identity, historical membership and live goal status across provisional new cash reservation, but a newer PLANNING_REVISION, PLANNING_CONTRACT, PLANNING_CHECK, PLANNING_REVIEW or PLANNING_INVALIDATED did not alter publication IDs or goal attributes. The exact current sessionPlanning.ts (remote/local blob 308754f19b28a63316d1ecbf06473c49d565e8f8), planningState (lines 2118 onward) selects current revision/contract/check, resolves independent dissent and stale evidence. These late events can therefore change the previously checked plan without changing the native fence. The current production outcome source does not prove this occurred in an actual commercial action.

Extend existing spend-only identity helper, not full planningState (own provisional hold would alter its financial basis), with one scoped SELECT of immutable transition IDs ordered by ID (not payload or new store), including full history without a display limit. Mismatch or unreadable query uses existing before/final gate/rollback and prior authority stop logic. No new producer, effect, permission, retry or approval. Unrelated planning transitions in other goals and same-goal continuation status do not block. A harmless same-goal event of one of these five kinds may conservatively cause a retry; stable prior checks and equivalent-key replay retain evidence. No claim of actual serialization across final read and commit, basis-only drift with no event, or new publication/read mutation after final read.

Native preimages (fresh remote exact match) → postimages:
- server/repos/register.ts 99630fdbf78ee60836538be46e8ccf9bf659fcd5 → 613fac1cc57a99ef7e84ef467ad0a1d0e8003c4a
- server/services/planning/contactAdmission.ts f9eeb8f01f0521fd54b8faa1bef8a23d96b35347 → 51c71a674e9bc03e84dd65f13df17e7024ce25ea

Unchanged inputs: opportunities.ts 86942c461bbfe75bd65b09c6b7df8bf8606759b7; cashAuthority.ts 3dfc0bc521b907f337fd8d50de6777adc0ff20c1; authority.ts b82ead6a7fd10e8f0c8007ac8b252e78a5fd588e; cashMode.ts 86679bb81a8c8dbc3c17a8117956ed37a1270e3d. Root separately owns liveAuthority edits; none made here.

## Replay receipts

Existing exact native commitSpend and cashAuthority.commit slice (controlled SQLite transaction + audit insert; independent native stop ledger and publication native SQL with mock goal/preflight/account judgment) extended with controlled late transition insertions after initial 03cf fence and while cash/audit/preflight awaited. **37/43 → 43/43**, six previously admitted unsafe provisional rows held and their cash/audit rolled back: pending revision, new dissent, new contract, pending forecast check, explicit invalidation, unavailable transition read. Prior 34 controls preserved, plus unrelated other-goal revision, same-goal continuation and same-key replay after dissent. No real market record fabricated, not full planningState/Vitest/PG or concurrency proof. G2-142 current projection exact opportunities f57996d660a35388937fbc4d1757bc894abc9bd2 (matches current G2 handoff identities manifest 9cb64bd50f455585388415b0d55171cc9f377e38); same shared register/contactAdmission preimages and new helpers, **43/43** joint. Retain G2 native projection patches unchanged; do not stack duplicate corrections. G2 writer owns its branch.

Node v24.24.0 source strip transform and module syntax passed both source files; patch applies once to exact native preimages and reverses byte-exact. Patch Git blob 9777eee9f1c8734934c73d3b2a1339967c169f6c, SHA256 05b9b4b305a1405536ce2833a619e12e2d0ebcef322f65186bfd04f62420c07f.

Reproduce from this directory:
- red: node --disable-warning=ExperimentalWarning replay.cjs opportunities.ts cashAuthority.ts authority.ts cashMode.ts contactAdmission.before.ts register.before.ts
- green: node --disable-warning=ExperimentalWarning replay.cjs opportunities.ts cashAuthority.ts authority.ts cashMode.ts contactAdmission.ts register.ts
- joint: node --disable-warning=ExperimentalWarning replay.cjs ../g3cd-publication-owned/g2verify/server/services/cash/opportunities.ts cashAuthority.ts authority.ts cashMode.ts contactAdmission.ts register.ts

Remaining: real PG isolation/concurrency, basis changes without planning event (own provisional hold complicates cash basis; read-only evidence identity subset could be addressed separately), independence and real actual multi-case adaptation evidence. No claim G3 acceptance.
