# Section N: Evidence index (§79-N)

| Kind | Reference |
|---|---|
| Owner's words | `../release-01.md` (initialization), `../release-02.md` (master packet, received 2026-12-03T07:39:38.435Z) |
| Clock, schedules, suspension enforcement | `../14-operation/CLOCK.md` (trigger ids; engineering workflows disabled) |
| Decision standard (fixed before results) | `../13-acceptance/DECISION-STANDARD.md`, commit `d125ac58b` |
| Historical dossier | `../02-failures/chronology.md`, `../02-failures/mechanism-groups.md`, `../03-corrective-attempts/` |
| Common-cause map, solutions, adversarial review, what not to build | `../11-solutions/README.md` (sections B, D, E, K) |
| External comparison | `../07-external-references/COMPARISON.md` (section C), plus one file per reference |
| Corrective implementation | `../12-implementation/README.md` (section F) |
| Investigations behind each fix | `../14-operation/routing-idle-routines.md`, `verification-defects.md`, `db-and-release.md`, `opportunity-chain-defects.md`, `objective-reader-and-noncash.md` |
| Pull request | #1569 (merge `dacae7bf29f880f35f44fb16ae3a0d8342a4b5ef`, 08:18:48Z). Live through `6c673655a` (#1553 merged on top) about 11:09Z. |
| Fix commits | Routing `binPurpose.ts`; report unknowns `7322bd5a8`, `92a8e6db5`; reader `65e97eef3`; verifier read cache (from `190a4dcac`); test selection (from `4c66d3172`); opportunity chain (`researchFunnel.ts`, `researchOperation.ts`). Full list: `git log dacae7bf2^2 --not dacae7bf2^1`. |
| Tests | Typecheck clean; `test:impacted` 38 files / 738 passed; PR Postgres (impacted) green; Postgres suite run 47066267059 (shard 1 failed on timeout, green on re-run); Deploy 47065441831 (green after gate re-run) |
| Local reproduction | `tests/airynDurability.test.ts` on a throwaway Postgres: 20.5 s at `6c673655a`, 18.8 s at `82ec9a164` (section I, I-1) |
| Production observations | `../06-production-state/reading-2026-12-03T0712Z.md` (before); `../12-implementation/README.md` § Read-backs (after); `../14-operation/OBSERVATIONS.md` (1 h, 3 h, 6 h) |
| Task-chain outputs | `../14-operation/fi1203-create-output.txt` (run 47060460763); `fi1203-read-1116Z.txt` (run 47093868452); `fi1203-questions-ptde.txt` (run 47095335171); F4 verification create (run 47094912190) and retire (run 47095086572); 6 h read (see `planning-eval-fi1203.md`) |
| Experiments | `I-recurrence-and-failure-experiments.md` |
| External source code | Pinned SHAs and paths in `../07-external-references/*.md`; re-clone commands in `ACCESS.md` |
