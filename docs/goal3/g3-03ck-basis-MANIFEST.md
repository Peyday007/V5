# G3-03ck — native discretionary commitment publication evidence fence

Observed 2026-12-31 18:15:25 UTC. V5 owned source exact `81b8ba07889c50c520c079b7a1f647d9e37c12bb`; G2 exact `87cd5d535ce9e08e80e860634f50d8de802c1c84` (prior joint handoff [8261684074](https://github.com/Peyday007/V4/issues/2#issuecomment-8261684074)). Existing controlled 03cg/03ci commitSpend native SQL reservation/event fixture extended, not actual spend or market outcomes.

**Causal defect:** 03cg's immutable publication, goal and planning-transition IDs were unchanged during material opening/source or bound exact forecast evidence drift after preflight. Full planningState reads financial basis including own new provisional hold, so re-running it after inserting that hold falsely compares a plan to the spending gate's own change. Reuse the existing native batched openingRecords(..., true), card-v3/claim admissibility and canonical source hashes in one narrow read-only helper. Bind only current publication's weighed opening IDs and existing exact forecast quant project, when recorded; do not add research, plan construction, writes, or grant authority. Fresh preflight remains required and unchanged. Late differing/unreadable/inadmissible evidence holds the reservation and audit inside existing rollback. Unbound conditional plans do not acquire a project quant dependency. Read-only identity returns a hash, not raw evidence.

## Exact source identities

- server/services/planning/contactAdmission.ts: `51c71a674e9bc03e84dd65f13df17e7024ce25ea` -> `04ca09903e9758772931a3c5db95bfe7120d27c8`.
- server/services/planning/sessionPlanning.ts: `308754f19b28a63316d1ecbf06473c49d565e8f8` -> `c5af891021b8c58a3f7b5538d756f1d48253f68f`.
- G2 exact prior projected sessionPlanning `158153439d4b4bf4ef4e528660a01493db06e526` -> `78e2a74e4aab4a780b4fe50e2dedca2d05d12650`, contactAdmission same native post blob, opportunities `f57996d660a35388937fbc4d1757bc894abc9bd2` unchanged. Patch applies exactly once; reverse byte-identical to respective prior projections.
- Native unchanged commitSpend/authority/stop/register/model dependency identities inside each JSON; canonical model exact remote `d9e2590bac4194ebf29a59592d8bfd9af73f6abc`. Root's concurrent precise clock change is separate, no edits to either authority file here.

## Replay

- Native controlled RED **55/67**, 12 false admissions returned ok + one hold + one audit instead of fail-closed zero: price; other weighed opening's price; cost; invalidation/expiry/contradiction/unreadable source; source witness change without value change; changed agreement; unreadable facts; changed/unreadable bound forecast input.
- Native controlled GREEN **67/67**. Joint G2 composed GREEN **67/67**. All prior 50 controls retained; additionally an unweighed opening change, same-value row-clock replay, unbound conditional forecast churn, stable exact forecast and original-key retry after invalidation preserve legitimate behavior. No new source records nor actual positive market results.
- Native functions executed: commitSpend, cashAuthority.commit and exact SQLite SQL transaction/hold/audit, native stop event reader/writer, native publication/transition SQL readers, new evidence identity + existing openingRecords/recordOf/claimDateBoundary/claimSourceAdmissible/openingBasisKey and native canonicalJson/sha256. Controlled read-only cards/facts/claims/agreements and quant-fingerprint adapter, mocked full preflight and authority judgment as prior 03ci harness; **not** full planningState/native quant repository, complete product semantic/typecheck, PG serialization, final IO ordering or actual business action.

Reproduction (the final root clock correction may replace precise repo source separately; this proof recorded 03ci):

```sh
node --disable-warning=ExperimentalWarning replay.cjs opportunities.ts cashAuthority.ts authority.ts cashMode.ts contactAdmission.ts register.ts sessionPlanning.ts model.ts
```

Use exact source blobs in JSON (red prior and green changed; joint G2 projection from owning G2 checkpoint). Native/joint four TS files transform and resulting module syntax passes; patch forward/reverse matching actual source byte hashes. No other branch edits, private reads, external effects, paid works or new grants. Remaining: independent actual feedback receipts, exact post-insert *financial cash/commitment/collection basis* excluding own hold and audit without disguising externally changed obligations, live capability/intent changes and PG final boundary; no claim of real closed-loop completion. 
