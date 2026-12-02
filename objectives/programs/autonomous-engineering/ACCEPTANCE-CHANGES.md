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
