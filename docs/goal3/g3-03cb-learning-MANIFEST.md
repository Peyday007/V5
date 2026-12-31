# G3 03cb native learning: conflicting immutable exposure evidence

Read-only worker workspace. Exact sole owned G3 start b78524fe8dd1f55c9c8e5f8a8b8e36d3df7ecae1, checkpoint 1f28dc0ddb18651ff42e0f7adc9a3f0f3a765b81. Verified exact remote source blobs match local preimages: server/services/quant/ledger.ts 7b565121608a045c7b3e7ca0bfa6601b49046d70; server/services/quant/forecast.ts b4e4e2a1c46e54fc2b43026c076c89608e3f18c9; server/services/cash/journey/learning.ts a12245b5d2d862ec397a810d2d85bac4af6436e3; tests/program-ea512f54-model-learning-d0-p1-outcomes.test.ts 5e8ae0e8ae5b0025388d52a616ea9f31b8d2aa2a. Prior joint G2-141 handoff #8257484937 remains distinct.

**Concrete defect:** an immutable prediction version's exposure rows can carry different exposure instants or at-risk amounts (recordExposure writes append-only evidence; no uniqueness fence on these measured rows). The raw ledger projection silently selected the first row, while the direct shared terminal drawing path selected the last. The same contradictory evidence could yield false new draws, false historical calibration admissions and false corrective writes irrespective of chronology and the earlier 03ca check. Use one shared unique-exposure selector in the raw projector and terminal draw path. Hold any conflicting or unreadable same-version exposure rather than picking one or falling back; preserve exact duplicate and equal actual offset-time/amount evidence; do not let a third repeated witness re-establish certainty after conflict. Unrelated versions unaffected. Raw append-only events and historical corrections untouched; no new producer. This is a read-side consistency proof on supplied receipts, not proof of prevention of concurrent database writes.

**Controlled replay:** same retained 03ae controlled terminal economic history 100→80→50 and previous 03bt/03bw/03ca timing and scope fixtures, not new actual commercial outcomes. Twelve added controls with only exposure evidence varied: 83/91 before (exit 1), 91/91 after (exit 0). Eight previous bad decisions now held (forward/reverse conflicting times, historical admission, at-risk contradiction, third duplicate, invalid clock correction, direct/preloaded writer and reader bypass); four eligible controls retain the correct draw. All 79 prior controls retained. Native regression added; syntax and patch forward/reverse exact byte comparisons only, not native Vitest/PG run. No claim of real market adaptation, live latency/error rate or independently authenticated acceptance.

Artifacts (git blobs):
- ledger.before.ts 7b565121608a045c7b3e7ca0bfa6601b49046d70 → ledger.after.ts a2b8b5dd4f040dacda8f809c9b7a0443d50bfef1
- exposure-conflict.patch 44362ea55490eebb169214d034830ce924cd850a SHA256 ece6658e3808f1cc451a334dc7b75d44deb081ebd66ede2cb105ca3203718677
- native-test.before.ts 5e8ae0e8ae5b0025388d52a616ea9f31b8d2aa2a → native-test.after.ts 7bf2a6ab4e0a0eec44a33ac31b79176db844915b
- native-test.patch 655ad15286989291a0f835796d2f362b68a620c8 SHA256 8448dcf7b5b8b30b3a7027ee7fc651e5cb8b64a48d80ee34273e47d6094d0dc3
- replay.cjs a866611c9b411daab839307933ae36b6bade8b2e
- red.json 236cdc53032198d9a6e519f42733ff86fb6f7722
- green.json 708febd6b3775bce9e7f069ff59cb9cb09118657
- retained 03ae controlled input g3br-calibration-readonly/receipt.json.

Reproduce from inherited workspace:

    node g3cb-learning-owned/replay.cjs g3cb-learning-owned/learning.ts g3cb-learning-owned/ledger.before.ts g3br-calibration-readonly/receipt.json g3cb-learning-owned/forecast.ts
    node g3cb-learning-owned/replay.cjs g3cb-learning-owned/learning.ts g3cb-learning-owned/ledger.after.ts g3br-calibration-readonly/receipt.json g3cb-learning-owned/forecast.ts

Next remaining consistency boundary, if not already separately claimed: same prediction ID/version competing claim payloads in raw append-only ledger (first row silently selected if versions race), requiring scoped hold without fallback to stale earlier version and without deleting raw evidence; do not assert its frequency or PG concurrency until demonstrated. No private records, real effects, spend, approval, release or other branch writes. Existing top-level market evidence and independent review gates remain open.
