# G3-03cv exact governing intent drift — independent controlled native SQLite replay

Scope isolated G3, exact remote starting head b614c432d366fcbe5d1d73cde30f9df7d9dea5d8; prior G3-03cu independent green source and current local G3 root both 82e5e2078c00091b4133edc3a1d28eef8f56d153. Supervisor [V4 #2 #8271199186](https://github.com/Peyday007/V4/issues/2#issuecomment-8271199186) PG16.16 14/24→24/24 each exact target; separate G2 receiver 21090b2d9c016f63f185a9367aa4ff3eb9982053 provided the controlled interleaving design only, not counted as G3 proof. G3 harness retained G3's actual native source extraction, G3 own author/role, domain/planReady and TARGET_MET controlled cash trace from G3-03cu. Exact supervisor source patch forward check and reverse check: 82e5e2078c00091b4133edc3a1d28eef8f56d153 → 0750e5ac1aa40e69ffa81ac161ab23f909227b52; contact22c4c68608ffe993df7bf744b6cecd4b9ba37ef1/register447a9410eacee010b442f561dcd49dcd017a86f6/domain92499a7628431631198168eb50b347d222e38131/planReady56ef35cc9b91b43b5fbde0589e639bda3c19c8c9 unchanged. No remote writes.

24 controlled native SQLite cases: conditional/qualifying × post-bind return/contact hold/spend hold × stable/equivalent/new digest/unavailable governing header. Actual native planningState, finalizePlan, register, finance/basis and negative contact/spend admission functions. Separate in-memory SQLite store records independently committed governing header rewrite during awaited requiredProbabilityFor, outside publication transaction; first readable header and new committed sequence witnessed. Equivalent version-only change has unchanged canonical digest. Unavailable read throws from controlled provider after previously valid header, not actual production status.

Red 150/162 assertions exit1 → green162/162 exit0. Six changed-digest primary decisions (two postbind/four in-flight action holds) plus four unreadable-header in-flight action hold failures and two original-history/continuation assertions (twelve failures total) corrected. Changed digest makes previous final stale, writer returns nonpublished and preserves original append, queues existing continuation again; unavailable retains publication history but clears action identity. Stable/equivalent controls retained. All cases witness one durable FINAL and one original bind, zero in-lock external effects. Fresh subsequent read catches change in red/green; this tests the in-read interval, not a separate producer. Negative-gate clearance in controls is not live permission. Controlled register/authority/qualification/referee inputs; no actual commercial approval, outcomes, external actions, native full app or fresh PG proof.

Reproduction from G3-03cu after composed source, copied to red/green; before symlink points to red for exact helpers. Apply governing-intent.patch in green via git apply --unidiff-zero. Inputs recorded with SHA1 git blob identities per receipt. Helpers:
- before/server/db/adapters/sqlite.ts 0eb2f5c8b5046ad00292f41a6aa1e60afbca559e
- before/server/db/adapters/transactions.ts 800e86a0c15b95ca844703abbaadb55ca3b9959f
- before/server/db/driver.ts 47342a8f9c7766ffd1f6a3012786ad6e9f59d867
- before/server/repos/cashLock.ts 756d0978fcc3f7a59e30ef331749f32af9b85d07

Node v24.24.0:
    ./run.sh red >red.json 2>red.err # exit1
    ./run.sh green >green.json 2>green.err # exit0

SHA256:
- 80cc0e58245927813c2eac15973ff623dc0cd78cd7e8fdbba2a1463cff00c3e4 governing-intent.patch
- 6fe728b7d2347978c31fdda4a1ac29af2d63c7d89246a48d6900ba9a87c0a98c intent-replay.cjs
- ef4cd95673097fead7fdc6acb7a9fe6f542dd7d3089be2b17e265658f67532a0 run.sh
- ec64b07d8d44b7b2acbc447ec317861e494c67467fb74ec1060d5646bfeef619 red.json
- c83675302ada8ac7d90937f37d4ba54798d08dfae471731b6f1e4bbc94f455fa green.json
