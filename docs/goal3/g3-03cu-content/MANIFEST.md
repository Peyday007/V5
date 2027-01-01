# G3-03cu exact current publication content/append-ID receive — controlled native SQLite
Observed 2027-01-01 02:12:17–02:12:58 UTC. Scope supervisor V4 #2 comment 8270186093; G3 local receiver only. Existing G3 341c1293f01b8ab49a9a27ab22ef21cc2f346136 → exact 82e5e2078c00091b4133edc3a1d28eef8f56d153 on supervisor patch (SHA256 below); contact 22c4c68608ffe993df7bf744b6cecd4b9ba37ef1, register 447a9410eacee010b442f561dcd49dcd017a86f6, domain 92499a7628431631198168eb50b347d222e38131 and planReady 56ef35cc9b91b43b5fbde0589e639bda3c19c8c9 unchanged. Copied G3-03ct native projection from previously verified G3 role replay, applying only exact supervisor content/append patch to after (all 13 source hashes in red/green JSON). Reused G2 content race injection and assertions with G3 native financial, review and source slicing preserved. No remote write.

Native SQLite register appends original FINAL. Controlled bindArtifact callback outside authority lock appends subsequent native imported FINAL before post-bind planningState read. Both conditional and qualifying, 18 cases: stable, identical payload distinct event ID, distinct time valid publication, extra strategy opening, extra chain opening, changed cash, dropped opening basis, canonical-equivalent reordered plan keys, foreign goal with disjoint strategy and chain IDs. Check native committed witness IDs/row counts, original writer's returned qualification/publication, one original artifact bind and no in-lock effect, current and historical state on next read, actual negative contact/spend gate on new and original opening, payload/canonical equality for identical and reordered controls.

Red 78/126 (exit1), green 126/126 (exit0); all 48 assertion failures corrected. In red, unchanged revision/digest/check/review/time did not protect against changed plan/basis: conditional and qualifying returned false-current original publication and cleared both negative holds for unchecked openings, changed economics and missing basis. Identical/reordered later FINAL with new native ID incorrectly credited original writer. Green rejects credit for every replaced append, retains exact valid newer publication on refresh; invalid strategy/chain/cash/basis copy is stale with new/old opening holds, no new permission. Stable and foreign goal remain current with no false hold; one binding, no in-lock effects. Distinct valid newer-time replacement was already held by red timestamp guard and remains held for original writer. This replay separately preserves supervisor independent PG42/80→80/80 result, not a new PG test.

Actual native source-sliced register, SQLite adapter, financial basis and negative hold code. Controlled owner/referee, financial forecast/qualification, role and bind inputs, no genuine commercial review, market observation or actual business action. Not whole-app compile, production adoption or commercial acceptance. Root G3 sole branch owner.

Reproduce from G3-03ct role replay after projection; copied to before and after, identical prior compatible transaction helper from role replay before (the partial app's helper dependency mismatch is known and disclosed), patch applied only to after. native-app symlink before. Inputs exact hashes in JSON; helper source pins:
- before/server/db/adapters/sqlite.ts 0eb2f5c8b5046ad00292f41a6aa1e60afbca559e
- before/server/db/adapters/transactions.ts 800e86a0c15b95ca844703abbaadb55ca3b9959f
- before/server/db/driver.ts 47342a8f9c7766ffd1f6a3012786ad6e9f59d867
- before/server/domain/planReady.ts 56ef35cc9b91b43b5fbde0589e639bda3c19c8c9
- before/server/repos/cashLock.ts 756d0978fcc3f7a59e30ef331749f32af9b85d07

Node v24.24.0.
    ./run.sh before > red.json 2> red.err # exit 1
    ./run.sh after > green.json 2> green.err # exit 0

SHA256:
- publication-content.patch da4790e692813c8e513e49365f2fbda336d481ea62dd833dcf0c89e44239c280
- content-replay.cjs 92cadeb4fb9d67e123cd9903e4aee57b67f347cb3f370cb89b851916dbc03614
- run.sh 130df7081a3671ae3312d080c9d020a47cb0edc502f99d0107a86013cc3faa39
- red.json d085d4b65931456f2b31aec479fe82b56e108836c8a645c733788ff48ff2085b
- green.json 521df4534c6431bcec918f583b8fddb85807fb3e531fae5c83bc9a0b9363e3d2
