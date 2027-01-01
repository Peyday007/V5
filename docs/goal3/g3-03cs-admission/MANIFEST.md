# G3-03cs exact review receipt and negative contact/spend admission
Observed 2027-01-01 00:17 UTC. G3 exact bdc296ed start contact a800769b, session 22c47eae, domain d4c18fe8, MCP cf06f816 (remote hashes verified). G2 #8268550108 exact consumer patch applied unmodified, but G3 legacy writer lacked checkId, actor-checked reader, and MCP reviewed check input. Both conditional and qualifying historical FINAL borrowed the new same-payload check; newer review without republication still cleared both gates. 
Three ordered deltas: exact-review-receipt.patch (MCP explicit reviewed check ID, PlanReview optional legacy field, exact current/authenticated review/writer/read/qualification and existing lock; all-active refused PASS rule retained), exact-contact-check.patch (exact G2 a800769b→b9fe1ccb), contact-active-dissent.patch (checked independent fold on new action holds so unbound/refused PASS cannot erase REVISE). Conditional history is retained, never authority. Valid same-check exact PASS resolution retained. Final G3-only session 7db34a270fa2e1f8551254ce25542f9c685480ff; with supervisor fold 094cc4d90aa59fefd551f49fe06553043884a897. Both composition orders identical; reversing all restored original four blobs. Contact 22c4c68608ffe993df7bf744b6cecd4b9ba37ef1, domain 56ef35cc9b91b43b5fbde0589e639bda3c19c8c9, MCP c67780dd3259008c5c2463767c7272c2f049293e. Register unchanged.
Native actual register/SQLite, planningState/finalizePlan, contact/spend gates and native recordReview in producer fixture. Controlled role, economic inputs, gates and continuation; no actual market outcome, independent reviewer attestation, live effect or native PG. Replays before→exact final composed joint: g3-admission-replay.cjs 18/22→22/22 (recheck/re-review/republication); g3-native-review-replay.cjs 0/9→9/9 (actual write, malformed wrong actor/missing/wrong check import, stale supplied check); g3-dissent-replay.cjs 2/6→6/6 (later unbound/refused PASS and genuine exact dated resolution controls). Run ./run.sh before|composed [script]. Preserve independent post-FINAL binding replay, exact PG and real market proof still outstanding. No release or external action.
8131e7a82b3ec0bd9275575fdaa3ae999d03dd8b66594880575a1d3728ad99f3  exact-review-receipt.patch
daf7292e6cb2734983e13855ef104d16191f21621409fc3dfb2e98c6bc029482  exact-contact-check.patch
16246d403b2cf4293a28d1c28a885db6dcf912cfd16a77d4ee75ddc7c4d35312  contact-active-dissent.patch
b183642776802546547492bce3843638eaaa1efd674e8640b1541be2571861fd  run.sh
8aba127d97a0ce44e83817503b76865514793a2e7284129a8c7a8aea078bf745  g3-admission-replay.cjs
fb4a5eb5088b26c7dbacefc1f87542d730f3b26feade51161f71303839145f2e  g3-native-review-replay.cjs
2573109eccc926ce138d0d76dfc59484e40d1d363b8a90a5dfe2523ea6cee5fc  g3-dissent-replay.cjs
2ecd70b28c8b4e2d151222623aea3c069bd2fe59e7e727a4a080a1f8d0f2462c  red.json
51220c9680fc428463f1c147a29a70629a143a609fce7368eb427be7c6843409  joint-green.json
5f88081e3867732b79d96f43c96a25e0af736178a738ea7e1f723b0595f0f75b  review-red.json
af0bc42847b56a1cea4f1918b0d054aa207cf59d85192322d1cf0001e283ae0d  joint-review-green.json
94200878025cf19b13fb26f1cadc8c8304501b0fb369af0058b7ea5f5f03622f  dissent-red.json
3bc8d0230087a2ba64f843e95804175f159a413a0fb15a28bc56ca7707408f3b  joint-dissent-green.json
