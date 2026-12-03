# Verification experiments

Status 2026-12-03: **none run yet.**

The master packet authorizes the experiments. The candidate experiments are listed per hypothesis in `../09-hypotheses/README.md`, in the column "smallest distinguishing experiment".

Each experiment, once run, gets its own file: `EXP-NN-<name>.md`. It records:
- the hypothesis or hypotheses it distinguishes;
- the prediction recorded **before** running;
- the method (exact commands, SHA, environment);
- the production load it adds, or none;
- the raw result, preserved or referenced;
- the verdict against the prediction.

`scripts/` holds reproducible scripts. These are read-only analyses with no dependency beyond node and gh.
