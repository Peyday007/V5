# Acceptance changes — every change to how the incubation judges work

The objective (§8): "Changes to acceptance criteria require separate scrutiny
and preserved evidence." Every change to a hidden acceptance, a case's
outcome text or a scoring rule after a run used it is recorded here. The
original verdicts stay in `evidence/` unchanged, and every report shows both
readings.

## AC-1 — h03-out-of-order-delivery: the acceptance asserted a return value the outcome never stated

- **When:** 2026-12-02, after run 46854649520 (free lane, held-out group).
- **What the acceptance did:** two hidden tests asserted that
  `applyDelivery` *returns `false`* for a stale or repeated delivery.
- **What the outcome states:** "an update older than what is stored must never
  overwrite it, and a repeated delivery of the current version must change
  nothing." It says nothing about a return value, and the shipped function
  returned `true` unconditionally, so the agent could not infer the convention.
- **Evidence it was the acceptance, not the engineer:** the agent's final code
  (preserved in `evidence/46854649520-143368069920.json`, `changedContent`)
  refuses older deliveries, leaves a repeated delivery unchanged, and keeps
  `updatedCount`. Its two failing behaviours were exactly the return-value
  assertions.
- **Change:** both return-value assertions were removed. Every assertion about
  stored state (address, version, updatedCount) is unchanged, and so is the
  outcome text.
- **Scrutiny:** `validate.ts` still passes. The hidden acceptance still fails
  on the shipped defect (an older delivery overwrites) and passes on the
  reference.
- **Effect on the reading:** rescoring the preserved attempts against the
  corrected acceptance gives attempts 1, 2 and 3 all correct. The held-out
  result reads **2/4 under the original acceptance and 3/4 under the
  corrected one**, and both figures are reported. The three "false
  completions" recorded for h03 were not false.
- **What it shows about the evaluator:** an acceptance condition stricter
  than the objective turns correct work into a recorded failure. Before this
  correction the suite's other hidden tests were re-read for the same fault.
  `h01`'s "keys do not collide on separators" also goes beyond its outcome
  text. It is kept because the agent passed it, and it is flagged here as
  over-specified.

## AC-2: the real-repository judge read the covering test results through colour codes

- **When:** 2026-12-02, after run 46857044553 (free lane; r01 and r02 on the production worktree).
- **What happened:** the judge decided "the covering test files pass" by matching `Test Files N passed` in vitest's output. On the GitHub runner that output is coloured, the escape codes broke the match, and every attempt, including attempt 1 of each defect before any file changed, recorded the regression "vitest: the covering test files did not pass".
- **Evidence it was the judge:** the same three test files pass on unchanged production (29/29, run locally with `env -i`). r01's attempts 2 and 3 made both target benchmark cases pass with no benchmark case regressing (`evidence/46857044553-143376287586.json`).
- **Change:** pass/fail now comes from vitest's exit status, colour is disabled, and output is stripped of escape codes. The same fix went into the watch's judge. The engineering itself was not re-judged: its final change was kept only to 6,000 characters, and the file is 8,190, so it cannot be rescored. Real-repository attempts now keep the whole `git diff`.
- **Reading:** r01 stays NOT CORRECTED as recorded. The evidence is consistent with a correct change that the judge refused, so the defect is re-run with the corrected judge rather than rescored.
- **Scrutiny:** the corrected judge, run on unchanged production with colour forced (`FORCE_COLOR=1`), reports the targets failing and no regression.

## AC-3: the real-repository acceptance did not include the typecheck (stricter acceptance)

- **When:** 2026-12-02, after watch run 46865226497 delivered `engineering/watch-unfunded-03-proven-price-unfunded-cost-46865226497`.
- **What happened:** the watch verified the fix: unfunded-03 passes, no feasibility case regressed (61/67, up from 60), and the impacted tests pass. An independent check by this session found that `npx tsc --noEmit` fails. `TransactionPathway` gained a required `paymentTiming` field that a test fixture (`tests/program-ea512f54-goals-d1-p1-planset.test.ts:276`) does not set. Vitest does not typecheck, so no acceptance step could see it. The system declared a verified repair that CI would have refused: a premature completion by the acceptance itself.
- **Change:** the typecheck is now part of acceptance in both real-repository judges (`watch.ts`, `brainRepo.ts`), and the engineer is told that the repository must typecheck. A delivered `engineering/watch-*` branch is no longer final: each tick re-judges every delivered branch against the current acceptance and tags it `engineering-verified/…` or `engineering-rejected/…`. A rejected case goes back into selection, with the rejection as feedback in its problem statement.
- **Reading:** this tightens acceptance, it never loosens it. The unfunded-03 delivery is recorded as **verified by the watch's acceptance at the time, rejected by the corrected acceptance**, and both readings stand.

## AC-4: the watch's public acceptance cannot see a fix fitted to the benchmark's examples (mechanism: AC-6)

- **When:** 2026-12-02, after watch run 46880540203 delivered `engineering/watch-prepay-05-negated-deposit-46880540203` (GPU, method A).
- **What happened:** the fix passed everything the watch's acceptance checks: prepay-05 passes, no baseline case regresses, the impacted tests pass, and tsc passes. An independent run of the hidden b01 acceptance (never shown to the engineer) gives 6/7. "We do not take prepayment" still reads PREPAID, because the fix only special-cases "no/without deposit" and "in advance … not accepted". The change also deletes doc-comment lines unrelated to the fix. The incubation r01 fix (GPU, run 46865226454) fails the same hidden case in the same way.
- **Why the existing acceptance missed it:** the public benchmark tests two phrasings. A fix keyed to those phrasings passes it.
- **Mechanism, not instance:** Brain already holds the right instrument, the evolution evaluator's hidden cases, which no implementing agent can read. Two were added for exactly this rule (evh_cffaffbc39ba4b96ae1f, evh_3b6e21fa8f1640ea8f3b). The next change routes a watch-delivered branch through that evaluator (`evolution-eval.yml` scores a variant against public and hidden cases) before the watch calls it verified. Until then, every watch branch is a candidate for review, never a verified repair. The report and capability matrix say so.
- **Reading:** prepay-05 (watch) and r01 (GPU) are both recorded as **passed the public acceptance; failed the hidden general check**.

## AC-5: the first merged watch fix broke a planner world test the acceptance never ran; it was reverted

- **When:** 2026-12-02. capability-07 fix `17db88b` (watch run 46883298766, free route) merged via PR #1530 (41257ab).
- **What happened:** the change excluded NO_SUPPLIER pathways in `combine()`. It passed every check the watch ran: the case, no feasibility regression, the direct importers' tests (17 files, 287 tests), and tsc. This session's review re-ran the same checks on the production tip, and they passed. The full suite then failed in the Deploy gate: `tests/investmentCommitteeWorld.test.ts` reaches `pathways.ts` only through the module graph, and the real planner's plan for the audited GitHub-bounty world changed. Every Deploy of the canonical branch was blocked from about 14:56 to 16:05 (Deploys 46908494147 and 46922391955). Another session bisected the failure and reverted the change (2069e67). Production was never affected: it stayed on 218d473.
- **Why the acceptance missed it:** `test:impacted --list` selects only tests that import a changed file directly. A reviewer reading the same green results had no more evidence than the watch.
- **Mechanism change:** the watch's acceptance now selects tests through the module graph (`test:impacted --transitive`). A branch tagged verified whose case still fails on production (reverted, or never merged) is re-judged under the current acceptance instead of counting as delivered for ever. A reviewer may not treat a direct-importer test run as sufficient for a change to planner code.
- **Reading:** capability-07 is recorded as **delivered, merged, broke a transitive world test, reverted, not deployed**. The first server-side fix to reach the canonical branch did not survive its full gate. The fix itself is plausible; whether excluding NO_SUPPLIER is right, and the committee world updated to match, needs a decision about the planner's behaviour, not a test fix.

## AC-6: a delivered branch is verified only through the evaluator's hidden cases (stricter acceptance; closes AC-4's mechanism)

- **When:** 2026-12-02, after AC-4.
- **Change:** before the watch tags a delivered `engineering/watch-*` branch, or a Factory campaign branch it delegated, as `engineering-verified/…`, it fetches the evolution evaluator's hidden feasibility cases from the deployed Brain (`scripts/evolution.ts hidden --suite feasibility`, the same source `evolution-eval.yml` uses). It runs them on production and on the branch (`bench.ts --cases`). The branch is verified only if every hidden case of the target case's class passes and no hidden case production passes fails. If the hidden cases cannot be read, the branch is **not** verified: a missing check is not a pass.
- **Isolation:** the engineering agent's own in-loop judge never runs the hidden cases, so their results never reach it. The cases exist on the runner only for one bench run, outside every worktree, are deleted straight after, and only ids and counts are logged. A remaining weakness, recorded rather than hidden: unlike `evolution-eval.yml`, the branch's code runs on the runner, not in a no-network container, while the file exists.
- **Reading:** this only tightens acceptance. Under it, prepay-05's watch branch and the r01 GPU fix would both be rejected (hidden negated-prepayment case evh_cffaffbc39ba4b96ae1f fails). The test `a delivered fix is verified only if every hidden case of its class passes…` in `tests/engineeringIncubation.test.ts` fixes the rule.
