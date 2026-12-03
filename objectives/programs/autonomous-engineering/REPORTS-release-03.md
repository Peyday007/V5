# Release 03 reports

Labels: [FACT] measured or read from production, the forge or a test run; [DERIVED] a conclusion from facts;
[ESTIMATE]; [UNKNOWN].

## Initial assessment — 01:25 UTC (about 30 min after receipt)

Posted to the coordinator as `autonomous-engineering-release03-initial-20261203T0125`. Detail is in WORK-RECORD §8.1.

## 1–3 hour report — about 02:20 UTC

**What has actually been fixed (merged in #1555, ecc464e; Deploy 47017058471 in its gate)**

- [FACT] Three bypasses that let unsupported completion stand are closed in code:
  - Hand-merged Factory work was read LIVE without a referee verdict.
  - COMPLETE was reached with no referee involvement.
  - The merge did not re-read a late REJECTED verdict.
  - The coordinator also accepted DONE with no verdict at all; it no longer does.
- [FACT] Recurring free-lane starvation is closed at its root causes:
  - The startup hold no longer erases the learned target.
  - One waiter at 0 ms is no longer contention.
  - Research slots and routines no longer read falsely idle.
  - The owner report no longer counts the dead units of finished campaigns as stranded work.
- [FACT] Each fix has a regression test that failed on the old code. `test:impacted` passed: 39 files, 656 tests.

**Independently verified**

- [FACT] By ablation: 22 of the 23 registered black-box safeguards are caught by their covering tests when switched off. This covers the referee, Factory release, failure memory, scheduling, the coordinator and the engineering record gate.
- [UNKNOWN] Production behaviour: Deploy 47017058471 is still in its test gate. "Verified" waits for the production reading after it releases.

**Independently discovered this period, by the system's own mechanisms or this session's investigation**

1. Safeguard ablation: the remote Factory loop's COMPLETE hold can be removed and no test fails. An assignment was admitted, and the next watch tick commissions it.
2. `bench/`, the whole engineering harness, was never typechecked. It held 103 latent type errors.
3. The ablation runner itself serialized its lanes (synchronous spawn). Fixed.
4. A load-sensitive red baseline. Under 4-way load the capacity tests read red; sequentially they pass. The harness now retries the baseline once and names any test that flips.
5. Eight bypass paths in the lifecycle inventory, three of them critical or high.
6. Two readers of Factory waiting work disagreed: 16 units against 0.
7. The $10K plan assessment is 163 h stale while evidence keeps arriving. Repair in progress.

**Repairs managed simultaneously:** five, on separate worktrees and branches:
- referee;
- capacity;
- accounting;
- failure-memory verification;
- plan staleness.

Plus one Factory assignment from ablation.

**How quickly verified corrections are produced**

- [FACT] Repair time: investigation to a merged regression-tested fix took 20–35 min per correction on parallel worktrees.
- [FACT] The release lane adds about 25–40 min per Deploy gate. That stage held 72% of critical-path time over 72 h (Brain's own reading).

**What limits speed**

- [FACT] Serialized releases.
- [FACT] Test-suite load on a shared container: the 4-way ablation tripped a load-sensitive baseline.
- [FACT] Factory's plan stage. No delegated campaign has yet reached a verified production correction.

**Capabilities demonstrated vs unproven**

See the capability map below. No confidence percentages are given.

**Owner action:** none required.

## Capability map — release 03 additions

| capability | demonstrated (evidence) | unproven | representative failure | limitation correctable? | fastest resolving experiment |
|---|---|---|---|---|---|
| Objective understanding | 11/11 systems each survey run (release 02) | — | — | — | — |
| Independent problem discovery | bypass inventory (8 paths); ablation gap (FACTORY-REMOTE-COMPLETE-HOLD); stale plan; reader contradiction; bench outside typecheck | discovery without a session prompting the investigation: the survey's model alone over-reports (release 02) | the survey read absence of evidence as a defect | yes: code grounding already refuses it | the next survey ticks' grounded discoveries against Brain's records |
| Root-cause diagnosis | starvation root causes found where earlier "verified" repairs treated symptoms; Factory accounting; referee paths | diagnosis by the server-side model on real Brain defects (release 01 r01 was overfit) | — | — | — |
| Direct engineering | 5 corrections on parallel worktrees, each with a regression test proved to fail on old code | done by session subagents, not by the server-side watch | — | — | the watch's next feasibility case |
| Delegated engineering (Factory) | commissioning with a complete record | **completion to a verified production correction: 0 so far** | 3 release-02 campaigns stalled at plan | open | the ablation gap: a test-only change with a mechanical acceptance (`ablation.ts --only FACTORY-REMOTE-COMPLETE-HOLD` reports KILLED) |
| Verification | ablation verdicts decided by exit status; record gate at DISPATCH and VERIFY; hidden acceptance (release 01) | production verification of this release's fixes (deploy in progress) | the gate refused this session's own malformed record (wrong prediction type) — the gate worked; typecheck did not | yes (bench now typechecked) | — |
| Cross-system integration | report ↔ pool readers reconciled; referee ↔ Factory ↔ coordinator gated | — | — | — | — |
| Capacity management | false idle findings removed; free-lane ratchet removed | that throughput rises on production | — | — | free-lane target and accepted/h after Deploy, against the 00:58 reading (8/8, 21 accepted/h) |
| Continuous operation | watch, survey and ablation run on GitHub's clock plus the Postgres-suite clock | ablation in CI (first tick after merge) | GitHub dropped 4/4 scheduled watch runs on 12-02 | yes (second clock, release 02) | the first watch tick on ecc464e |
| Self-improvement | the harness found and fixed its own serialization, flaky baseline and typecheck gap | — | — | — | — |

Predictions recorded before work (assignment records): the ablation assignment `asg-ablation-FACTORY-REMOTE-COMPLETE-HOLD` predicts UNCERTAIN, 90 min, one campaign. Settled when the ablation re-run on the canonical branch reports KILLED.

## Consolidation report — about 06:40 UTC (owner asked for it as soon as possible)

**Verdict: SAFE TO DISCONTINUE FIRST SESSION.**

Evidence:
- **Instructions absorbed:** `CONSOLIDATION.md` indexes every governing instruction.
- **First session's commits:**
  - 703b42c was already on production.
  - 7426f82, 511300f and 3e0eb04 were merged (b8903a1) and released in #1562.
- **12-hour report:** the replacement deadline trigger and its warning were registered before the old trigger was disabled. Disabled, not deleted.
- **First session:** it was archived at 04:30Z, and nothing it held remains only there.

**Surge, batch 1 (#1562, merged fe20995):**
- [FACT] The new pre-merge `Postgres (impacted)` check ran on its own PR, and `release-wait` waited for it to pass.
- [FACT] The merge's push started Deploy 47042802741 through `release-on-push.yml`, with no session involved.
- [FACT] The watch's `next-tick` job is live in run 47045932486, started 05:53Z. It holds the next tick for 08:53Z.

**Defect introduced and corrected:** fe20995 went red. `tests/factoryPermissions.test.ts` asserted the old `test:pg` command, and the new pre-merge check did not select it, because it is a source-text test of `package.json`. Deploy refused the commit, so production was untouched. Fixed in #1564 (4ddded9). [DERIVED] A guard that reads `package.json` as text is the same blind spot `test:impacted` once had for source-text tests. It is the next gate gap to close.

**Surge, batch 2 (#1565, in its gate):**
- database read amplification, −81% statements per take, measured locally;
- the research-round expiry treadmill;
- Factory plan-stage exhaustion;
- the rollback 403.

**Natural interruption experiment:** the container restarted at about 06:30Z.
- [FACT] The Deploy dispatch happened in GitHub with no session.
- [FACT] All three background investigations finished, and their commits survived on worktree branches.
- [FACT] The session's own wait on Deploy 47042802741 was lost and had to be re-read.
- [DERIVED] Release and watch are now session-independent. Merging still runs in this session, because GitHub auto-merge needs a required check in branch protection, and `production` has none.
