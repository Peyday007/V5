# G3-03cd immutable prediction claim conflicts

Read-only worker; exact V5 isolated start 7aa98dd0b733d15dcec0410d8bb2348a99d58ad4 / GOAL_3_CHECKPOINT.md 3211cf04250ae644dede4f53121e81e1f306f48e. Root has the sole owned branch CAS; joint G2 handoff V4 #2 comment 8257905097. Exact remote blobs fetched read-only matched local sources: quant/ledger.ts a2b8b5dd4f040dacda8f809c9b7a0443d50bfef1, quant/forecast.ts b4e4e2a1c46e54fc2b43026c076c89608e3f18c9, tests/program-ea512f54-model-learning-d0-p1-outcomes.test.ts 7bf2a6ab4e0a0eec44a33ac31b79176db844915b, cash/journey/learning.ts a12245b5d2d862ec397a810d2d85bac4af6436e3.

**Observed controlled defect.** Concurrent reuse of the same ID/version with differing stated outcome range, assumptions, clock, aliased ID or claim scope is not an identical prediction. Raw ledger formerly retained the first version witness only; direct version-time selector picked the first matching highest version, generic join double-counted duplicates, and recordOutcome bound to the first witness. A contested current version could incorrectly admit or correct earlier outcome evidence. Simply removing competing version from raw projection would be wrong: the temporal reader would select the older version as if no competition existed.

**Correction.** Raw ledger projection preserves distinct claim witnesses and only deduplicates equal immutable defined payload fields plus equal actual clock instant. Shared unambiguous prediction selector holds competing IDs/claim-version scope and fields. versionAt selects the latest candidate first and then checks its immutable identity against all witnesses, so a contested current version cannot fall back to an older version; unrelated claim conflicts and both-future conflicts do not suppress historical evidence, and a genuinely later valid version may supersede a conflict. Generic buildLedger counts equal duplicates once and does not join a conflicted prediction. Existing outcome writer refuses ambiguous claimant; existing corrective receipt requires unambiguous predecessor. Existing forecast refresh compares immutable prior payload before suppressing a repeat: if latest claim is contested, the genuinely recomputed estimate may append a next version via existing producer, retaining the raw maximum version rather than reusing it. No new store, queue, producer or write to prior events; no remote mutation here. Does not prove prevention of actual concurrent PG writes.

**Replay.** Reused exact retained controlled 03ae cash terminal history 100→80→50 and previously proved receipt/clock/exposure cases; no new market outcome represented. Added 20 cases: 96/111 red (exit 1), 111/111 green (exit 0); 15 failed cases now held or deduplicated, five valid controls retained plus all previous 91. Current proof includes two orders, third duplicate, altered assumptions/clock/alias/cross-claim ID, no fallback, historical and direct admission, raw retention, correction prevention, generic duplicate/conflict, equivalent offset, unrelated/future conflict, later valid version, manual outcome writer duplicate/contested. Node version v24.24.0 exact source-function extraction with fixture I/O and existing controlled SQLite receipt, not native Vitest/PG or actual commercial effects. Native regression source added, all 3 TS outputs stripped and node --check passes; all 3 patches forward/reverse applied exact byte comparisons. Native full application execution and independent real market review remain NOT_PROVEN.

Reproduce from inherited workspace:
```
node g3cd-claim-owned/replay.cjs g3cd-claim-owned/learning.ts g3cd-claim-owned/ledger.before.ts g3br-calibration-readonly/receipt.json g3cd-claim-owned/forecast.before.ts
node g3cd-claim-owned/replay.cjs g3cd-claim-owned/learning.ts g3cd-claim-owned/ledger.after.ts g3br-calibration-readonly/receipt.json g3cd-claim-owned/forecast.after.ts
```
Retained receipt SHA256 0572df95333b63ad63a3a65dae377960f126946163627f43230084fc3d11f537; it is existing G3 03ae controlled history, not a new actual outcome.

Git blobs / SHA256:
- ledger.before.ts: a2b8b5dd4f040dacda8f809c9b7a0443d50bfef1 / 229fbe612820e65c5685b834ebe8c761f1624363b1d48b31bdae0d1a570d55ad
- ledger.after.ts: 50c745c9a7d76f156388e84d62d592d70ef26b3c / 32b35c13795d283c576e9b029c246d3c35f4bfe594d5501e4dc9508c743cdf91
- forecast.before.ts: b4e4e2a1c46e54fc2b43026c076c89608e3f18c9 / c4d0f6b17a4aaf01bde1abc35b4c54c8289df04978573e6079c40d1d681a7479
- forecast.after.ts: 466efbb487f5cb270c3087fb7d42a05344be7596 / 3fe870683cd30c48f4ff6772a480cba15ed532a830e835511381851682d19c0f
- native-test.before.ts: 7bf2a6ab4e0a0eec44a33ac31b79176db844915b / fc3c3850824ea9c540519b59d68b9d012fb2a531e3146dd245a54fd835c90e39
- native-test.after.ts: e858503499427ac8d52a5e2cf0d8ba1a4a536e84 / 8e1709ff2fd35ca53b2b181751cee3be39e631bf1c69fb5aaa314442e085d0c4
- learning.ts: a12245b5d2d862ec397a810d2d85bac4af6436e3 / e1a590b73c98f3232a7fd4d6a1c85a24a95e53348bcf8c57b92766956ee1e81c
- ledger.patch: b25927022ff6eb07582274bf4f10b5d174853105 / 097a76540e0cebb705ea1ded36e8020c13c01c8f73affce1a2d2d7fec7dbcd87
- forecast.patch: c503e2316caf672ffab1bb1556f13b59642ebd99 / e91915966d042e5ea1b671b2beeaa14a3d764684b279fd4cfdb25dda0b97e63f
- native-test.patch: ffc60ba363d3870ca732a396ff237e9e47e43cf7 / f1cbf06bf4dc6a7622d0715fdfb0fd30fa7efa52fa053afd6c0eb5118195c17c
- replay.cjs: 31809c534f88a5a2b6bd4bf6b1977b766cd5d253 / 806b025cd7040df07e984ce55964c124cbc8c0c0f5856949e0b2a20889a4c650
- red.json: 8c1f03dade911e9d410c595e981af67190611094 / 336457a7c520d8b4e16dae714b0fc5a5a6688260b1b89418d321ee23858a70fe
- green.json: a1f44136933385c7dee0d185cdaf907be912536b / 0aa4b4123815f200aec4d07453471452980f5e915eadd93918a250439c2e86de
