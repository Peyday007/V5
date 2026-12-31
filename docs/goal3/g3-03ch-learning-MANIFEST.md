# G3-03ch — competing immutable outcome receipts retained through native read
Observed 2026-12-31 17:15:30 UTC. Owned parent exact V5 adaptation dbdbdbfb2b237acc47c2fb6ec8413d8d1cf5e955, checkpoint b87f57c41280850e6fb018a582cceeda864f1a63; root owns all remote writes. Latest G2 #8260342433; this touches quant forecast/ledger and their native outcome test only, not G2 projections or protected release.

**Direct failure:** prior 03cd controlled ledger already expressly held competing corrections, but that negative passed raw arrays directly into admissibleCashLedger. Native ledgerFromRows collapsed every identical outcome key (prediction version + measured receipt) first-wins, removing the contrary immutable payload before admission could hold it. With the retained 03ae sealed controlled terminal 100→80→50 history, persisted competing #corrected payloads cause result order to determine whether one statistical observation is admitted. Competing amount, boolean, observed-cause and clock variants exposed the same cause. Direct generic buildLedger also double-counted equal duplicate observations and counted conflicting generic payloads; raw generic native read suppressed the contrary witness and then retained the first observation.

**Repair:** keep distinct outcome payloads on the raw ledger, only collapse retries of the same immutable outcome and actual clock instant, without altering historic events. Move the existing receipt key function to pure forecast.ts, re-export it unchanged from ledger.ts (existing callers still work); use one shared immutable outcome comparator and unambiguous projection on the generic native consumption boundary / direct join. Existing cash source reconciliation may still recognize the true original against its independently retained terminal evidence; a competing correction is no longer silently hidden by the raw projection, and no second correction is written. Compare equivalent actual observation instants, not string spelling, for the cash source read. Original independent source-confirmed, other-receipt, duplicate, historical correction and prior 111 controls remain. This does not guarantee actual concurrent PG serialization or certify market observations. No new source producer, queue, storage, release or remote mutation here.

**Replay:** 118/133 red (exit 1) → 133/133 green (exit 0), 22 additional controlled cases, 15 failures corrected. Includes persisted correction competition in both event orders and with third duplicate, conflicting amount/cause/clock/boolean, no second write, exact valid ordinary source supersedes contested correction, equivalent offset clock retained, generic direct/persisted competition and valid unrelated receipt. The existing native Vitest test that explicitly affirmed lossy first-wins has been corrected to preserve both witnesses and require the source-based decision; a focused additional complete persisted-raw→admission regression is included. Native Vitest/PG was not executed; syntax only. Exact native source function extraction with controlled repo I/O, reusing pre-existing controlled receipt rather than an actual new market outcome. All three patches forward/reverse apply and reproduce exact bytes; node strip TypeScript and --check pass.

Reproduce from workspace:
```sh
node g3-03ch-learning-owned/replay.cjs g3-03ch-learning-owned/learning.ts g3-03ch-learning-owned/ledger.before.ts g3br-calibration-readonly/receipt.json g3-03ch-learning-owned/forecast.before.ts
node g3-03ch-learning-owned/replay.cjs g3-03ch-learning-owned/learning.ts g3-03ch-learning-owned/ledger.after.ts g3br-calibration-readonly/receipt.json g3-03ch-learning-owned/forecast.after.ts
```
Retained source receipt SHA256 0572df95333b63ad63a3a65dae377960f126946163627f43230084fc3d11f537. Actual market adaption and independent acceptance remain NOT_PROVEN. Next genuinely authenticated scoped outcomes, native semantic/PG serialization proof through sole release owner; no paid/live effects.

Exact local + remote preimage Git blobs and local postimages:
- server/services/quant/ledger.ts 50c745c9a7d76f156388e84d62d592d70ef26b3c → 0246782496c80af7b33d0d0ce9a8a2ab121226fe
- server/services/quant/forecast.ts 466efbb487f5cb270c3087fb7d42a05344be7596 → bef10192ea5de5afbe4204f3eeb1bf25dfbce2d4
- tests/program-ea512f54-model-learning-d0-p1-outcomes.test.ts e858503499427ac8d52a5e2cf0d8ba1a4a536e84 → c8d409c72a96f2541dba37b5b5c582922758eda8
- learning.ts unchanged a12245b5d2d862ec397a810d2d85bac4af6436e3
- replay.cjs / ee4cdc6d71cae897c6834d7c7ed8bbd1ceaf07d3 / 5afe33490bdb254afc2c2853b754a3ef27f922ea60844ed0f3467140eca17837
- red.json / dacd85f6e90456a767cdf248685482ce849a95db / 1f3cd410f4d4f2fb7f8031363647a5ba89dc555a8580ab607422c2c0e3aeca7c
- green.json / 4b7aefe2ac9b59b9c714adba2377e0aa51b8f354 / 931248a7e4812f47660b148b3e0357204d79b1cf15ea9217d0b540e52a9ac0f8
- ledger.patch / 272359836ad984919c082dd658de73a3ef4d8fcd / d7c55117db536753226e343995b2851f892de4e017cbacb7e28dc97206e3a7ec
- forecast.patch / f8c7825cceaa08d4e00ae932ae89ebc908fb72d7 / 25a440d73f7e23b93dd67357d5e65c332072bebf28f9c27ae64b661b274fa547
- native-test.patch / 85b9c406a89795e79b362477f92620feee4f13ba / 270ad4439a95668c4e3e3ffd9fff5007c09d8499691463cfadae31de4d2df377
