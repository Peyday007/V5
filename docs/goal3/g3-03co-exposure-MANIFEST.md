# G3-03co generic exposure-witness admission correction

## Actual boundary and decision

The exact current G3 ledger reader discarded all witnesses of a conflicting exposure as if the prediction had never had exposure evidence. The generic learning path preserves legacy exposure-less observations; therefore parsing erased a contradiction and let impossible/disputed outcomes enter calibration and correction attribution. Direct preloaded input bypassed even that protection because `buildLedger` selected the last exposure row. The attached controlled replay uses the actual forecast module and exact native ledger parser source; 20 disputed generic observations produced a false MISCALIBRATED bucket, and 20 newer observations with a conflicting risk witness falsely established IMPROVED. Malformed and pre-/post-causal exposure clocks or pre-issue observed results also entered calibration. This is a controlled software defect, not an actual commercial result.

The minimal change shares exact-instant/risk witness equality, retains distinct raw exposure witnesses (rather than deleting dispute), rejects a known disputed/malformed witness when building learning entries, and admits results only if forecast issue <= exposure <= result. Legitimate legacy absent exposure remains supported with the version issue as lower observation clock. Exact-retry/offset-equivalent witnesses deduplicate, a third duplicate cannot revive disputed evidence, unrelated scopes remain eligible, and an invalid receipt does not suppress other valid observations of the same version. At-risk unknown/omitted remains unknown, not zero; invalid non-integer/negative risk is unusable. Existing cash source-linked admission continues through `uniqueExposures`, now with shared equality. Persisted evidence is not overwritten.

## Verification

- Controlled native forecast + extracted native ledger parser, 34 cases: **11/34 red -> 34/34 green**, conflict cohort suppressed, disputed correction NO_NEW_OBSERVATIONS, positive/legacy/offset/unrelated scope controls unchanged. UTC and New York green outputs byte-identical.
- Original retained 03ae source-bound cash replay: **140/140 green**, output hash identical to prior receipt. Only the test extractor changed (native TS strip of ledger reader/buildLedger + provision shared sameExposure), no case/expected result changed.
- Forecast module, existing repository's strict narrowed TS5.9.3 configuration, exit 0 / no diagnostics. This does not represent a full application build; exact source three files strip/check syntax 3/3. Native Vitest suite not executed. Forward/reverse patch and byte-exact comparison 3/3.
- Regressions added to the existing native outcomes test, including retained raw witnesses and direct/raw generic forecast cases. Previous assertion raw.exposures=[] is updated to two distinct witnesses plus held learning, raw outcomes preserved; cash admissions continue unchanged.

| Repo file | Exact starting blob | Final local blob |
|---|---|---|
| server/services/quant/forecast.ts | ce737679b094ea9ca77a6ef13b0fcda3a5a74f72 | d52af443dd3af600322353aa79d24d363c663677 |
| server/services/quant/ledger.ts | 501d1d1d1f899485e0022ec11e6a67a3b8985d8b | e92a825c1d77b1d52d980d00002a82fb83dda5b3 |
| tests/program-ea512f54-model-learning-d0-p1-outcomes.test.ts | c2359d00bd9076d9315f69c8b3534043a2a4a875 | 483f1e92d4f91bbf509ac08c27f7e7894b27118c |

## Replay (workspace root, existing exact retained files)

```sh
TZ=UTC node --experimental-strip-types g3-03co-exposure-owned/exposure.test.cjs before
TZ=UTC node --experimental-strip-types g3-03co-exposure-owned/exposure.test.cjs after
TZ=America/New_York node --experimental-strip-types g3-03co-exposure-owned/exposure.test.cjs after
TZ=UTC node --experimental-strip-types g3-03co-exposure-owned/cash-replay.cjs g3-03cl-learning-owned/learning.ts g3-03co-exposure-owned/after/server/services/quant/ledger.ts g3br-calibration-readonly/receipt.json g3-03co-exposure-owned/after/server/services/quant/forecast.ts
(cd g3-03co-exposure-owned/after && node_modules/.bin/tsc --project tsconfig.json)
(cd g3-03co-exposure-owned && sha256sum -c receipts.sha256)
```

The new exact-source repair is an isolated adaptation prerequisite. Goal 3 NOT_PROVEN; no real candidate/outcome receipt, operation, market correction, independent acceptance, native PG concurrency, full application integration or protected adoption proved by this slice. Parent owns current head claim, CAS, checkpoint/handoff and G2 interface reconciliation; no remote writes performed here.
