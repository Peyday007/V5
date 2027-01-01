# G3-03dd — refuse opposite-counterparty positive financing

Observed 2027-01-01 12:14:23 UTC; sole G3 owner. Exact independently reviewed scratch amendment [#8280045832](https://github.com/Peyday007/V4/issues/2#issuecomment-8280045832) received once. Prior scoped adverse rejection 03dc could still accept the same wrong-party positive figure, admitting supplier advance as customer cash and customer net days as supplier credit. Existing scope alone cannot establish financial direction. Apply conservative mixed-party refusal in existing restructureAnswerOf; do not delete or alter claim records, create a producer, infer historical grant validity or perform a real market action.

## Exact receiving order
G2 final [guard de567fd4](https://github.com/Peyday007/V4/blob/de567fd45a7983dbfff39f21d5022787cda2cd77/experiments/glass_ball/g2_153/receiving-sequence.json) d951defae9e40092c876a7cc414a3b70adaf8a3b; all 13 stages, original 03dc held deltas 14/15 unchanged. Then:
- server/services/goals/portfolioNeeds.ts 0ca29457433f4f1e613c5f5edc6dcf4f5cf8ba37 → 49bc487cbd453fc5f1585ab34a007c956d69ba99 via role.patch, SHA256 4b766844bd513cd5f5225895b6c3a7179170cdd4e701cb76f50f7af2353ab8c2. Exact supervisor candidate; forward/reverse/reapply byte pins, TS transform and Node syntax.
- tests/restructureAnswerLands.test.ts 1f2e9bbe631af86714ea4b4b7a3fe5ea236526f7 → 9223b77761a75fd1059819b54ea0b67424169049 via counterparty-regression.patch, SHA256 9fa14767866bf6031ffd8493ba067c3633589d2b1b1647e3c2ae6bd26c36694f. Two focused native DB fixture cases: wrong-side six and mixed2 alone held/no fingerprint wake, correct independent supplier/buyer financing 1700/2200 unaffected, repeated wrong claim no fingerprint movement, correct counterpart-specific claim admitted and all claim IDs retained. Exact forward/reverse/reapply and TS syntax. **Native DB/Vitest not run**.

G2 must preserve exact earlier timing94e0297b, portfolio b3c7f32d, forecast e0c951fa, reconstruction517d999c, settlement ede3dd75, composed plan ff7b2e9c. Independent G2 #8280503364 reconstructs exact plan, fingerprint/request, refresh policy and tick takeover byte-identical to original 03dc proof. Original 22/22 controlled SQLite proof retained only for original contradiction case. Full trusted native source/isolated migrated PG #8272578435 plus uncapped CHECK/REVIEW/FINAL by check ID and fresh authenticated independent review are necessary, no automatic grant reuse or release. No actual qualifying outcome.

## Controlled reproduction
Node24.24.0 exact five native producer functions/5 constants and unchanged consumer from 03dc, timing94e0297b, paymentNature b9cf9aa9. 44/58→58/58 exit0, 14 false outcomes corrected, six right-party positives and previous 38 retained; exact same inputs as supervisor. Copy exact timing and paymentNature to the paths imported by producer-before/after, then node replay.mjs. Controlled claim and opening read doubles, no full native DB or real transactions. Conservative mixed positive refused even if person might separate figures. This is not comprehensive prose interpretation.

- server/services/goals/portfolioNeeds.ts: Git blob 49bc487cbd453fc5f1585ab34a007c956d69ba99, SHA256 9d62428a74d79f6014694cb754371f6679c723e6b1832f4032706176a0336a34
- tests/restructureAnswerLands.test.ts: Git blob 9223b77761a75fd1059819b54ea0b67424169049, SHA256 7854077604f75383eca9fa983ad2ebd6e4ea14c0b00b19139b46ba0263ebb640
- docs/goal3/g3-03dd-role/role.patch: Git blob fb82a403690ddd1ec7c682fd0730d6b0dface5cc, SHA256 4b766844bd513cd5f5225895b6c3a7179170cdd4e701cb76f50f7af2353ab8c2
- docs/goal3/g3-03dd-role/producer-before.ts: Git blob ddc0913bca5a07804a200f52f53f650e53851355, SHA256 14212f021241120d95858f16aca7d5c9b4407892ed077cff5c02dd0c80473121
- docs/goal3/g3-03dd-role/producer-after.ts: Git blob 3a8f5a6190f66870291924f2757a65174458ad68, SHA256 7ecdcc90f4eaab1934b7583db67dc8c1583c1143c54f6d6f4b07c94ae26fc539
- docs/goal3/g3-03dd-role/replay.mjs: Git blob 09a766680f8de6712d9a7dcbbd916a0adfc27bf4, SHA256 4ac5cd2cb795d18fb5ec289d31b37cfbc59dd35fa654260980c0b0a4071e9118
- docs/goal3/g3-03dd-role/replay.log: Git blob 6fe2616b1cbd9616f5e2003e627293f1c2d49926, SHA256 6546b4c0f6dfc4eee08bce7ce33e7302e01d7521134d461a8df6d81fbb7556b6
- docs/goal3/g3-03dd-role/consumer.ts: Git blob ce8b155216caa9f4c9bc6ac2b93bc5c44386f8bb, SHA256 2570033ffc978ad24ffc1894748e06f9a5a1926b46acb1ff393e5a77c2833840
- docs/goal3/g3-03dd-role/counterparty-regression.patch: Git blob bbf1e358342399f3cc155843d9df564cb1b9604b, SHA256 9fa14767866bf6031ffd8493ba067c3633589d2b1b1647e3c2ae6bd26c36694f
