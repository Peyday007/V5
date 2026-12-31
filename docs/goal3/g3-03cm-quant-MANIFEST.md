# G3-03cm — exact authorized forecast/terminal chronology and correction attribution

Observed 2026-12-31 19:12:32 UTC (first recorded clock after red diagnostic) and 19:15:45 UTC (verified result and manifest) in this local worker; parent records exact overall invocation and sole isolated-branch writer. Starting V5 G3 `254c9cc2da2654549b02af13843bedd1f6a16775`; all 4 source blob identities below independently fetched on that immutable head and local preimages matched. No protected or other branch write, paid work, live external effect, provider, secret/private record, prospect or campaign access.

## Earliest demonstrated defect and controlled input
The 03cl correction partition used JS `Date.parse`, which collapses every fractional timestamp within one millisecond, accepts normalized invalid dates, and interprets timezone-naive values using host timezone. A prior forecast at 10:00:01.0000001Z with a delayed outcome after correction at 10:00:01.0000002Z falsely yielded `20,20,IMPROVED` instead of `20,0,NO_NEW_OBSERVATIONS`. A genuine before-cohort observation in the same millisecond vanished; a later impossible exposure could count; distinct claimed issue/outcome timestamps deduplicated incorrectly. The 20th sample and subsequent correction round selection also used the collapsed clock.
The same concrete cause occurs one stage upstream on the retained **03ae controlled sealed first terminal receipt** (known-through 10:00:00Z, append 10:00:02Z), not a market case: an issue or exposure 1 microsecond after cutoff was allowed, an exposure 1 microsecond before forecast issue was allowed, competing exposure instants were collapsed, an incorrect append witness matched, and a later cause could contaminate the original outcome. A timezone-naive sealed cutoff was accepted in TZ=UTC. The receipt source digest is unchanged; controlled negative cases vary only relevant clocks/provenance.

## Repair
Use a pure `forecastInstant` within the existing forecast module with the fixed whole-second / full-fraction comparable key convention already established by authority clock handling. Strictly validate explicit zoned instants (no invalid normalized calendar date/24-hour rollover or timezone guessing); preserve legacy ISO calendar date at UTC midnight and equivalent offset/fraction spellings. All fractional digits are retained for ordering/equality. No DB/effect dependency is added to the pure forecast module. Witness dedup, version selection at cutoff, correction partition and eligible issue/exposure/observation order, sample threshold clock, revision anchors, terminal cutoff/append direction, exposure ambiguity and exact source/causal admission use this same key. Only whole-day duration arithmetic retains prior JS millisecond resolution; no claim of sub-millisecond duration derivation or full global timestamp audit. Delayed old receipts stay on their original calibration history but are not evidence the new correction improved. Exact controlled native runner extracts existing source bodies and stubs ledger I/O; native Vitest/PG not executed here.

## Reproduction and receipts
Workspace from repository scratch root (prior exact unchanged native learning source and 03ae receipt remain):
```sh
TZ=UTC node g3-03cm-quant-owned/compare.test.cjs before
TZ=UTC node g3-03cm-quant-owned/compare.test.cjs after
TZ=America/New_York node g3-03cm-quant-owned/compare.test.cjs after
TZ=UTC node g3-03cm-quant-owned/replay.cjs g3-03cl-learning-owned/learning.ts g3-03cm-quant-owned/ledger.before.ts g3br-calibration-readonly/receipt.json g3-03cm-quant-owned/forecast.before.ts
TZ=UTC node g3-03cm-quant-owned/replay.cjs g3-03cl-learning-owned/learning.ts g3-03cm-quant-owned/ledger.after.ts g3br-calibration-readonly/receipt.json g3-03cm-quant-owned/forecast.after.ts
TZ=America/New_York node g3-03cm-quant-owned/replay.cjs g3-03cl-learning-owned/learning.ts g3-03cm-quant-owned/ledger.after.ts g3br-calibration-readonly/receipt.json g3-03cm-quant-owned/forecast.after.ts
```
- Correction cohort/identity exact source controlled: 15/33 red UTC → 33/33 green UTC; 16/33 red local TZ → 33/33 green. 18 UTC defects, including 1 clear host dependence. Hash-identical green across UTC/New York.
- Retained 03ae source-bound controlled replay: 133/140 red → 140/140 green. All 7 new direct failure controls fixed; previous 133 retained. Hash-identical green across TZ. Exact ordinary valid receipt, offset equivalent retry, prior outcome correction idempotency and invalid scope guards remain.
- Added existing native test on retained 03ae and controlled cohorts; all four TypeScript source files strip/check syntax and round-trip forward/reverse patch with byte equality. Vitest integration is unexecuted, not passed.
- Retained 03ae controlled receipt SHA256 `0572df95333b63ad63a3a65dae377960f126946163627f43230084fc3d11f537`.

| Repo path | Before Git blob | After Git blob |
|---|---|---|
| server/services/quant/forecast.ts | 638d76b62542828d46b7529c7ea1a9f8e5374231 | ce737679b094ea9ca77a6ef13b0fcda3a5a74f72 |
| server/services/quant/knowledge.ts | 26d675665b7ee06f94fdfc098dd11800cf7d3441 | d17b8f6e535619c4b4f2aa5241a99e2f8c723812 |
| server/services/quant/ledger.ts | 0246782496c80af7b33d0d0ce9a8a2ab121226fe | 501d1d1d1f899485e0022ec11e6a67a3b8985d8b |
| tests/program-ea512f54-model-learning-d0-p1-outcomes.test.ts | d4ab0cd066dcf08b2c8f328446b036a83ee61128 | c2359d00bd9076d9315f69c8b3534043a2a4a875 |

Receipt/harness SHA256:
- `compare.test.cjs` c3f8e87bae47feb19151a7490c90e6ce4b9a6633969e7d314925e6790112f9cc
- `replay.cjs` 86d2da2be9f162bd96391faac5974d2aa72f0d12c87a26926f8ff4bda135c697
- `red-utc.json` 84b48b9d05a044357a2ea350eecc47b3d8d10ff22233ded045839f34e4367002
- `green-utc.json`, `offset-green.json` 61bdcbba2cfac8ce86ceb6d3c9d8f451328d5c0c273f4931aef7f40a965b6eaf
- `source-red.json` 87c8ebe0362117ec1769a9c06bd804313538cf87d0b98fe2152000e67eeb5ace
- `source-green.json`, `source-offset-green.json` a6a4a659c3ebf6a14f77f7eec212f6b03c74fda2432b91345a53d104eb2b06f1
- `forecast.patch` b49b6271899a926d24b3d29d6e768931112f3acca7ae488e5f211c9cbe764558
- `knowledge.patch` 7b54830335f8fb3ab4510d2988a17e951f1ebdfa6059e30c1f1c0ce199488da4
- `ledger.patch` c97036fb7801d32e4c54efbccb13bf5391fb3a91ca2089c9790579f34ed653fd
- `native-test.patch` 0b1f8565e15cc188ae5f79f649453e5e250eff7b175c2048c30864adb3f1ccf5

## Decision and residual
Goal 3 NOT_PROVEN. This change prevents false correction success and incorrect source-linked clock attribution in the reproduced paths; it demonstrates no real improvement, independent market challenge or live adoption. No fresh market receipt established in this worker. Parent owns changed-state read, verified current protected outcome use, checkpoint and handoff; next uses qualifying actual authorized scoped outcome/revision if one arrives, independent native PG concurrency/Vitest, and exact G2/G3 composed integration. Do not repeat unchanged diagnostic or imply source slices were full end-to-end market proof.
