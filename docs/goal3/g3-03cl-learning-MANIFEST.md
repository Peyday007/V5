# G3-03cl — delayed prior-forecast outcomes cannot establish correction success

Observed 2026-12-31 18:29:34–18:34:16 UTC (actual invocation, not a claim of between-session idle or blocked duration). G3 initial exact V5 adaptation feae65adab1a09f5cee9630bb74fdf30e84f478b, checkpoint e831bb1adc00617253be47f58fbad61321dd5956; parent owns remote writes, early head 91d9faa7a8fe5b838969000b5a3c664b2fd552ec unrelated to these files. Source blob hashes fetched by exact initial head and local preimage matched.

**Causal failure:** `compareAfterCorrection` partitioned only by the timestamp a result was observed, not when its source forecast was issued. The established cash terminal reader can correctly bind a delayed source to the PREVIOUS forecast (known-through 10:00:00, revised forecast issued 10:00:01, terminal receipt appended 10:00:02). Twenty late previous-version receipts yielded 20 reported new observations and IMPROVED despite zero new observations under the corrected forecast. They can also dilute evidence of a genuinely failed correction. `judgeableAt` also allowed a stale delayed cohort to establish the next correction round; an ambiguous raw revision could serve as a correction anchor. Ordinary calibration retains these legitimate delayed outcomes for their own original version.

**Minimal repair:** classify correction-cohort observations by actual clock instants and causally ordered forecast issue / known exposure / observation. Before = outcome available before the correction; after = observation of forecast issued at/after correction. Old delayed results cannot prove either correction-side sample; invalid chronology or cutoff cannot establish comparison. The existing initial calibration sample is distinct; absent exposure for generic forecasts remains allowed (cash projection already requires valid exposure). The same helper governs the downstream round judgeability. Use unambiguous immutable prediction witnesses for correction anchors and actual clock order for round selection; no new ledger, queue, producer or external effect. This preserves evidence and does not claim causation or market improvement from controlled outcomes.

**Verification:** exact native source executable controlled harness 1/11 red (exit 1) -> 11/11 green (exit 0), ten direct failures fixed; prior 133/133 controlled retained regression passes unchanged upon the source change. Sample is explicitly diagnostic (synthetic distinct observations, not real markets). Direct red result [20,20,IMPROVED] -> green [20,0,NO_NEW_OBSERVATIONS], positive and negative genuinely-new cohorts preserved, offset representation and invalid chronology checked, ambiguous anchor held. Added native Vitest test reusing retained 03ae sealed controlled cash receipt at delayed terminal boundary then challenge actual comparison; native Vitest/PG not available/executed here, strip syntax and patch readback pass. No live action, spend, private records, provider, or protected release mutation.

Reproduce in workspace:
```sh
node g3-03cl-learning-owned/compare.test.cjs before
node g3-03cl-learning-owned/compare.test.cjs after
node g3-03ch-learning-owned/replay.cjs g3-03cl-learning-owned/learning.ts g3-03cl-learning-owned/ledger.ts g3br-calibration-readonly/receipt.json g3-03cl-learning-owned/forecast.after.ts
```
Retained controlled receipt SHA256 0572df95333b63ad63a3a65dae377960f126946163627f43230084fc3d11f537.
- server/services/quant/forecast.ts bef10192ea5de5afbe4204f3eeb1bf25dfbce2d4 -> 638d76b62542828d46b7529c7ea1a9f8e5374231
- server/services/quant/knowledge.ts 2dd729ea1b0ab20e0945c551e87361a641e40282 -> 26d675665b7ee06f94fdfc098dd11800cf7d3441
- tests/program-ea512f54-model-learning-d0-p1-outcomes.test.ts c8d409c72a96f2541dba37b5b5c582922758eda8 -> d4ab0cd066dcf08b2c8f328446b036a83ee61128
- red.json SHA256 f5a4b43ccbcd838692ee11c7ed54f48954695005f2f0ee95f893ee148ddfc06d
- green.json SHA256 ef2e9d9cd9454ff97509f9fc0873c439f20bec0e864a4e04432dd69ca1f395da
- prior-controls.green.json SHA256 931248a7e4812f47660b148b3e0357204d79b1cf15ea9217d0b540e52a9ac0f8
- compare.test.cjs SHA256 763cbb9676b2c46f5239fd24e4dadcf7a2d9e2321f7d868297b65c55b9a96fc3

**Actual outcome gate unchanged:** fresh exact protected V5 workflow listing at 63515aad14ac5a2fa40a9b55f3544b6167cf998d had no newer matching result; latest 52993114039 partial/no evidence artifact remains, previous genuine protected 52653920548/18200217166 retained 1, admitted 0. No new authorized scoped original plan→market divergence→revised measured plan/action/lesson case; no claim of actual correction improvement nor independently completed G3. Next: genuine source-bound outcomes with original and corrected forecast provenance; native semantic/PG effect proof and sole protected release-owner integration. No repeat probes of unchanged receipts.
