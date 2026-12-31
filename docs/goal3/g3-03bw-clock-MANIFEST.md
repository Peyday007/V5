# G3-03bv controlled terminal forecast version-clock replay

No branch writes from this worker; owned G3 work only. Current G3 V5 comparison c49c3989808463b54ff6144bcb6d47cf488e3785. Exact remote source forecast.ts 8efb26552ce8a929f6a942584a567a2ae3492fd2 and previous ledger.ts 573a63ad41b27e159f285eda4d0cbc6e5d9ce7bc verified against owned branch path. Prior 03bt cutoff/ledger preserved. The G2 revisionForecast, cash/operate and cash/effects are untouched.

**Concrete defect / source replay.** cashDraws already evaluates the exact first sealed knowledge cutoff and parses exposure/time. Its native versionAt dependency still compares timestamp strings. The same valid instant expressed as an offset or a different decimal precision is not ordered like its UTC canonical equivalent. Retained exact 03ae controlled first snapshot 100 cents (later revisions 80/50 stay historical), with 03bt two-second append delay, reproduced omission of genuine prior evidence, incorrect historical older version admission when a newer version was actually known, and suppression of the genuine prior version when a later offset version sorts before it. A malformed clock on this same claim leaves identity unresolved rather than establishing that an older version was current. Invalid or foreign claim clock must not confer qualification. These are controlled representation, not a newly observed business outcome or a claim of a persisted real error.

**Correction:** versionAt parses finite actual instants, includes an exactly equal instant, and conservatively holds the claim when its relevant version clock is unknown. Unrelated claims do not veto it. No writer or ledger/economic values changed; original raw history retained and one admissible known-claim correction uses the existing path. No additional query, retry or provider call. Existing G3 03bt calibration and all prior 59 controls retained.

**Controlled native source extraction:** prior 59 + eleven offset/precision/invalid-clock controls, 61/70 before → 70/70 after. Nine false decisions reversed, two existing/replay controls retained. Exact source versionAt/recordCashOutcomes/admissibleCashLedger and previous 03bt runner; controlled fixture adapter for old empty-forecast-only tests remains explicit. Actual SHA256 digest from Node, no real I/O. Confirmed one raw correction, replay adds zero, no future version gains. Native test file adds equivalent focused regression; parsed/transformed and ESM syntax verified, not executed in Vitest/PG. Patch applies exactly and reverse check succeeds.

| Artifact / source | git blob |
|---|---|
| server/services/quant/forecast.ts before | 8efb26552ce8a929f6a942584a567a2ae3492fd2 |
| forecast.ts after | b4e4e2a1c46e54fc2b43026c076c89608e3f18c9 |
| version-clock.patch | 4bacd88b9d12cd3bef2d59ab324c4cc02bae99cc |
| tests/program-ea512f54-model-learning-d0-p1-outcomes.test.ts before | 58fdee6dd3e2f958562a798ae5dd0c7d288a95d4 |
| native test after | 22ef7e047a6ce2604c231b05774de0121e12b6f0 |
| native-test.patch | 138e690ee864feaa7ec07c67b459dc7edf9d5a22 |
| learning.ts (unchanged) | a12245b5d2d862ec397a810d2d85bac4af6436e3 |
| ledger.ts (unchanged) | 573a63ad41b27e159f285eda4d0cbc6e5d9ce7bc |
| archived 03ae controlled receipt | c9e04a08ab32171380b14d5a229a8a792ad5fa34 |
| replay.cjs | 087f877e0210ef38aff3b8cb67ca7128c72f49a9 |
| red.json | 29cd23277223a1fb93eb4db359c36285ae20c7dc |
| green.json | 88e8df75ca67e9a8cf3e0fe30e1a2e0cfb324f19 |

Run from inherited workspace without new dependencies:
```
node g3bv-consumer-owned/replay.cjs g3bq-reader-owned/composed/server/services/cash/journey/learning.ts g3br-calibration-readonly/ledger.after.ts g3br-calibration-readonly/receipt.json g3bv-consumer-owned/forecast.before.ts
node g3bv-consumer-owned/replay.cjs g3bq-reader-owned/composed/server/services/cash/journey/learning.ts g3br-calibration-readonly/ledger.after.ts g3br-calibration-readonly/receipt.json g3bv-consumer-owned/forecast.after.ts
```
First expected exit 1, second exit 0. Source application verified against exact bytes. No new production results, whole native app/semantic/PG, independent reviewer, or protected adoption. Goal3 NOT_PROVEN; next actual evidence and already named joint G2/G3 release-owner integration.
