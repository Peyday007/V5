# G3-03br — sealed first-read cutoff vs forecast append clock

Owned comparison G3 V5 head 04abfd31ef35b8ff4f6ecdd385964d7707233df6. No native external or private record read, no other branch, no effects. Exact controlled prior receipt (03ae) retained, not a genuine new market result. Goal 3 remains NOT_PROVEN.

**Concrete downstream defect:** native quant/ledger.ts (e52b997534039910a5d5c3f32cb42da59417d1f7) used terminal REALIZED_CONTRIBUTION append clock to pick a forecast and its exposure, attach causes, and measure horizon even though the existing sealed terminal position uses an earlier admission cutoff. Two seconds' controlled append delay on the exact saved 100→80→50 receipt means a v2 forecast made/exposed in that gap gets credited with the already measured first result (100). A forecast exposure or recorded failure after the read also incorrectly influences the historical draw. This is a controlled source replay, not proof that a bad real persisted draw existed.

**Correction:** preserve immutable append clock as observedAt for existing valid history and old evidence keys. Internal terminalKnowledgeCutoff derives the sealed first terminal asOf (or legacy append clock), rejects backwards first root clock; choose version and exposure by that earlier cutoff and restrict cause/horizon to evidence known no later than it. The sealed first result stays source-bound; conflicting legacy in read/append gap holds; equivalent legacy in gap does not displace it. Earlier genuine legacy remains. Existing correction/hold logic admits at most one same-claim v1 correction from bad persisted v2 while preserving raw row; prior valid v1 retained. No new external producer, query, store, release, or effect. No exported RealizedDeal interface shape change; connector default code searches RealizedDeal/realizedDealsFrom/dealSignals yielded zero (not evidence of absence); native exact old test and available local source callers use existing structure. Native dependency syntax and forward/reverse integrity checked, full semantic app/PG/Vitest unavailable here.

**Receipt hashes (git object):**
- learning.ts exact composed input a12245b5d2d862ec397a810d2d85bac4af6436e3 (unchanged)
- ledger before e52b997534039910a5d5c3f32cb42da59417d1f7 → final 573a63ad41b27e159f285eda4d0cbc6e5d9ce7bc
- forecast.ts 8efb26552ce8a929f6a942584a567a2ae3492fd2 (unchanged)
- archived 03ae controlled receipt c9e04a08ab32171380b14d5a229a8a792ad5fa34
- native test 9733b4b14c05f030c86a0255cb64f316291def8c → 58fdee6dd3e2f958562a798ae5dd0c7d288a95d4 (syntax passed; native execution not claimed)
- native.patch 616ee9010d589cd612dabed42a012ff06ee26a0f
- replay.cjs 060d0426f6c97b99f925a43ca2a3f14967c46baa; 03at prior runner 4b56ebac8c6054897944ee7396c8a88d308cc4fb
- before.json 6ddd73db78af185ccb725c1090ec9d377e78cfec; after.json 1777ade3d32e3c4979684daa07ff3392665d1fd7

**Reproduction:** from this directory:
```
node replay.cjs ../g3bq-reader-owned/composed/server/services/cash/journey/learning.ts ledger.before.ts receipt.json forecast.ts > before.json
node replay.cjs ../g3bq-reader-owned/composed/server/services/cash/journey/learning.ts ledger.after.ts receipt.json forecast.ts > after.json
```
Before 48/59, exit 1; after 59/59, exit 0. Original 45 prior controls retained. New focus 14 controls, 11 previously false, including prior valid v1 preserving append timestamp, persisted v2 excluded and one correction, replay zero, future cause and exposure excluded, backwards clock held, earlier legacy retained. The inherited 03at runner explicitly stubs ledger I/O, has a producer-only adapter for empty forecast lists and closed reason lookup; new cases use nonempty actual forecasts, exact versionAt, actual recordCashOutcomes/admissibleCashLedger/recordOutcome and observedCauses path. Actual SHA256 checked by Node. No production bad receipt claimed, no full native DB or CI/independent review. Real multi-scope reversals and protected adaptation adoption still unproved.
