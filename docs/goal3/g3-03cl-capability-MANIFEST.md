# G3-03cl capability drift after contact preparation
Observation 2026-12-31 18:31 UTC. Exact V5 G3 head feae65adab1a09f5cee9630bb74fdf30e84f478b, G2 V4 head 87cd5d535ce9e08e80e860634f50d8de802c1c84. Isolated local work; no provider, transaction, secret access or actual effects.

Native adapter contract (server/services/effects/adapter.ts blob 603beb9a9d36e40a75b49175917c4707b0044f2b) expressly says health re-reads current configuration; removed configuration must read unusable. sendCommercialEffect selects usableAdapter before awaiting operation reservation; currentContactHold checks card, plan, grant and stop but never checks the selected adapter's usability/registration again. Exact native usableAdapter and sendCommercialEffect/runExternalEffect on existing controlled SQLite contact preparation fixture, changed configuration/registry after reservation or after attempt SENT: current code still invokes the captured mock adapter. This is a demonstrated stale admission (not evidence a real provider sent despite revocation). Adapter registry changes are controlled probes; production capability health itself is documented dynamic. Earlier possibly-sent attempt also allowed another invocation rather than reconciling under the new capability hold.

Minimal change to effects.ts only: at the end of the existing currentContactHold (after emergencyStopOn await), re-read usableAdapter(namespace) synchronously; require same adapter object, not just existence. No new authority, provider routing decision or path; no secret-bearing health reasons retained. Existing early and final gates withhold new send; early no intent/attempt, late closes unsent attempt recoverably, prior possibly-sent evidence reconciles, confirmed replay and uncertain reconciliation remain intact when capability changes after capture. Other operations unchanged. No await added after final positive capability read and before existing engine lease check; this narrows but is not atomic across provider-side/config changes or independent native PG transaction. If no adapter was originally usable, existing original entry behavior is unchanged (including recovery at that initial boundary, not demonstrated here).

Controlled native replay 60/67 red -> 67/67 green: previous 58 checks retained, 9 added, 7 reds exactly stale early/late usable-config, registration replacement/removal, prior possible-send preservation. Confirmed/uncertain recovery during changed capability retained. Mock adapter calls counted; no actual prospect or provider. Existing G2-143 projected native retry path 21/21 unchanged. Complete effects.ts type strip and module syntax check passed; forward/reverse patch verified exact bytes.

Remote source identities fetched at exact G3 head (local git hash-object matches):
- server/services/cash/effects.ts fa76522350dc42ca4995705a8a24353e588609a5 -> 93fa1630dddfb5bfa1b1327bb9746d4e146e1080
- server/services/effects/external.ts a1bbea01f1336e0e75a19f96119793031bde27f0
- server/services/cash/authority.ts e23a6f679388f9488f13da25b472e20bf89cbf92
- server/repos/cashMode.ts 86679bb81a8c8dbc3c17a8117956ed37a1270e3d
- server/services/cash/perform.ts dfb13052655804dcccec9112ece5861bedc96dfd
- server/services/cash/outreach.ts 9baf70da6ddb31833ee8a45975aa39aa93eacdec
- server/repos/cashPortfolio.ts 519dfeec5c1da9f6778db6c9b689258dbf6b0a01
G2 existing projection source: operate 0f92d69cb16e28d45ff2144aa3f614cb504a170a and idempotency a6e9c81fd02697b90b9d37765c1770d6d6990fd4.

Exact fixture invocation: node --disable-warning=ExperimentalWarning replay.cjs effects.before.ts external.ts authority.ts cashMode.ts perform.ts outreach.ts cashPortfolio.ts (exit 1); replace effects.before.ts with effects.ts (exit 0).
Next: sole root owner compose isolated branch, preserve existing authority and G2 projection; independent reviewer/native PG proof remains absent and no actual real qualifying market receipts established. Recheck earliest newly observed outcome/receipt or proven native effect dependency failure; do not rerun unchanged slice or substitute fixture for real adaptation.
bddca070c061c0a6dc31494b85c9dbb906bc248c2e6fa40db096812f16354ff4  capability.patch
485a84a67c15b411b0439974dc43bd413384cff8ba6a27d983fdb6fcca240e1e  replay.cjs
27c14407ed3071de1ae092aaadd11c42e4a9749406ab51566fda58c24fffdfd6  red.json
940f9c907b22a919b5c420c634a13ab22ba17cf9077c6014b784f4566214323c  green.json
bcc2272969c19cad8db27c2d575ff1a580b6717c4fb596c62b488cdffa5ecd1e  g2-retry-green.json
