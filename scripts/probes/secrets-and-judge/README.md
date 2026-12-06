# Probes: the secrets migration, the merge judge and enforcement

Read-only forge and production probes for the owner's assignment of 2026-12-04 (secrets moved into the `production`
environment, the independent merge judge, the rulesets, the owner-ask gate). The finish checker runs them itself, so each
one ends in an assertion on what it read.

| probe | proves |
|---|---|
| `r1.sh` (+ `wf.py`) | every production job that reads a secret declares `environment: production`; the migration ran; Deploys succeeded after it; production is healthy |
| `r2.sh` | crashdummybot holds push, not admin or maintain |
| `judge.sh` | the judge approved valid PRs that then merged and requested changes on deficient heads, on real PRs |
| `r10.sh` | CODEOWNERS (judge on `*`, the owner alone on the verifier paths) and both rulesets active |
| `r12.sh` | every PR merged from this assignment's sessions since the 10:37 instruction is enforcement, glass-ball, in-scope test, judge-trial or red-gate-repair work, classified from its changed paths and the forge (never its title or branch name); listings paginated to the end |
| `gate.sh` | production's finish checker has the owner-ask gate, and its tests pass at production's code |
| `x1.sh` | a direct push to production is refused (live); every production commit since activation was a judge-approved or owner merge; verifier PRs were the owner's |
| `x2.sh` | from the `engineering-trial-records` branch: the origin session re-claimed after not-accepted verdicts, at least two other sessions took the continuation lease after one and claimed naming the assignment, no party judged it; then the correction and continuation tests pass at production's code |
