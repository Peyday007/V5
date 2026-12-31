# G3 03by candidate: exposure clock ordering in terminal learning

Read-only owned workspace; no remote writes. Exact G3 start 0f4a1d5868cdbb193e602140296591b181d1244f. Source blobs read from current remote path and local copies matched: quant/ledger.ts 573a63ad41b27e159f285eda4d0cbc6e5d9ce7bc, quant/forecast.ts b4e4e2a1c46e54fc2b43026c076c89608e3f18c9, cash/journey/learning.ts a12245b5d2d862ec397a810d2d85bac4af6436e3. Preserve G3 03bt/03bw sealed first terminal and forecast cutoff, G2-140 joint prior safeguards; no sibling source touched.

**Causal defect:** shared cashDraws validates prediction.madeAt <= sealed read cutoff and exposedAt <= cutoff separately, but does not require prediction.madeAt <= exposedAt. An exposure before the claim existed can make an unprovable draw enter writer AND learning reader/calibration. An identified (wrong) historical tag could be corrected using the impossible exposure too. Correct only the exact shared reader/writer interval: finite made <= exposed <= cutoff using actual instant clocks, including equal instants. If impossible or unavailable, no eligible draw, no raw history deletion, no fallback to stale version, no new producer or query. Valid offset and later-before-cutoff controls retained.

**Controlled replay:** extend exact 03bw replay (70 controls) with nine cases on retained controlled 03ae native SQLite first economics 100→80→50 and 03bt retained append gap (not new actual outcome). Only exposure clocks and associated historical projected rows vary. Before 74/79, after 79/79: five previously erroneous writes/admissions/calibration/correction decisions held; four eligible or already held new controls preserved; all 70 original retained. Raw history survives; ordinary eligible draw with genuine ordered exposure readmits once. No actual market error rate/qualification conclusion. No provider, external action, lease, spend, independent reviewer, production adoption or native PostgreSQL integration.

## Artifacts
- ledger.before.ts 573a63ad41b27e159f285eda4d0cbc6e5d9ce7bc -> ledger.after.ts 7b565121608a045c7b3e7ca0bfa6601b49046d70
- exposure-clock.patch c75985ad46029f96e73f3263ac9fe701288cb56c, SHA256 e7a08ec00c941d26178cd9293f20c93d7454eda6334b9abb5b53b809060a38d9
- native-test.before.ts 22ef7e047a6ce2604c231b05774de0121e12b6f0 -> native-test.after.ts 5e8ae0e8ae5b0025388d52a616ea9f31b8d2aa2a
- native-test.patch a35853074011c7181dfbd27295daa897a95e1a82 (typescript transformed and syntax checked; not native Vitest or PG executed)
- replay.cjs a95258fc3d9d7c76fa907ff67641bbc04e804ead
- red.json 30c406d5d0b28b2ff25738ce2437065d0bd12d51 (exit 1); green.json a7151bb25d5685d52ee5923e87c42cac3b59a5f8 (exit 0)
- exact previous historical controlled input g3br-calibration-readonly/receipt.json (same 03ae input as 03bt/03bw, independently reused); forecast.ts and learning.ts unchanged.

Patch exact forward/reverse apply verified and both changed source/test postimages byte-compared. Node native TS transform + syntax check passes.

Run from inherited workspace:
```
node g3by-calibration-owned/replay.cjs g3by-calibration-owned/learning.ts g3by-calibration-owned/ledger.before.ts g3br-calibration-readonly/receipt.json g3by-calibration-owned/forecast.ts
node g3by-calibration-owned/replay.cjs g3by-calibration-owned/learning.ts g3by-calibration-owned/ledger.after.ts g3br-calibration-readonly/receipt.json g3by-calibration-owned/forecast.ts
```
No paid work or private records. Residual real actual market receipts, protected reviewer, whole application semantic/PG, and live adoption remain unproven.
