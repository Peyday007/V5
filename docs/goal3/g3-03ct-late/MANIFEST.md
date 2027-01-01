# G3-03ct independent receiving replay — native late planning state

Observed 2027-01-01 01:13:45 UTC, independent local read-only test of the parent owner's exact received supervisor correction, V4 #2 comment 8269113931. No remote writes. Source baseline G3 branch 83e1fabed42996b59a2929a7e0c9cded14f291d0 session 094cc4d90aa59fefd551f49fe06553043884a897; exact patched session 081aa69171b7d288e50d9ea54e750bb8420ec17a; contact 22c4c68608ffe993df7bf744b6cecd4b9ba37ef1, native register 447a9410eacee010b442f561dcd49dcd017a86f6 unchanged. The supervisor patch SHA256 c8961e8d32e690f0a26d7a0dc47bb1f9340e315feee1cde42dc40942b3f0bf5c applied cleanly from verified preimage in isolated after tree. Only session changes between red and green. Actual source slices, native SQLite adapter/driver/transaction helpers, actual source register append and event readback, native qualification and negative gates. Controlled owner/referee/financial evidence/queue/role inputs; no genuine reviewer or commercial qualification. No external actions, no actual production outcome/protected deployment. Not a new native PG proof; independently authenticated supervisor PG receipts remain separately retained.

## Actual test result

60 controlled cases, 168 assertions each run. Red exit 1, 147/168; green exit 0, 168/168. During awaited requiredProbabilityFor after earlier reads, append and read back scoped rows via actual native register, verifying committed witness IDs outside writer lock. Inspect the immediate post-bind finalizePlan result or actual buyer contact/discretionary commitment negative hold **before** any subsequent planningState reread. Verify one durable FINAL and one binding per case, no in-lock effect. All 21 formerly stale immediate boundaries corrected:
- Conditional withdrawal/dissent at post-bind, contact, spend; byte-identical replacement CHECK at contact and spend.
- Qualifying withdrawal at post-bind, contact, spend.
- Conditional late REVISE followed by invalid PASS (wrong actor, unbound, refused, wrong check, wrong author role) at contact and spend.

Stable, unrelated revision/foreign goal withdrawal and same-principal valid PASS controls preserve prior result/availability. Conditional identical replacement retains nonqualifying history, exposing new check on subsequent state; current effect holds. Qualifying withdrawal/dissent/recheck return historical publication, not qualifying current plan. Recorded continuation calls are 2 on green stale post-bind versus 1 on three formerly missed cases; continuation is controlled and does not prove actual queue implementation in this fixture. All green holds preserve one prior FINAL and binding; no permissions derived from a negative gate clearing.

## Reproduce using exact source projection

Prior G3-03cs parent native app source projection was copied to before and after; the partial local projection's transaction helper was replaced with the prior compatible actual fixture transaction-helper blob (native adapter imports its export), identical across red and green. Native db adapter blob 0eb2f5c8b5046ad00292f41a6aa1e60afbca559e, transaction helper 800e86a0c15b95ca844703abbaadb55ca3b9959f, driver 47342a8f9c7766ffd1f6a3012786ad6e9f59d867 and cashLock 756d0978fcc3f7a59e30ef331749f32af9b85d07. See red and green JSON for all 13 source hashes and committed witness details. Node 24.24.0 local.

    cd g3-03ct-late-readonly
    ./run.sh before > red.json 2>red.err   # exit 1
    ./run.sh after > green.json 2>green.err # exit 0

## SHA256

    4e44aa145440c45bf00c264088e5d1df325465c4efd1233ced0ccc7e8882dfc0  late-replay.cjs
    a9075da6200a937fd0eab2121da60cbed643509af8c311a87e6dd92d343802c1  run.sh
    e4a25c6bbceb536932fdc4eff849d384170056c8c0b108f3b6ebda9b036315ad  red.json
    4f1b4681ee1258ce4761d7ca75759f8da18261a5c88e792b5c9a84c952c0d984  green.json
    c8961e8d32e690f0a26d7a0dc47bb1f9340e315feee1cde42dc40942b3f0bf5c  late.patch
