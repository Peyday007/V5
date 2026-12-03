# stryker-mutator/stryker-js

- **FACT** — https://github.com/stryker-mutator/stryker-js, `master`, HEAD `8f24ef0be3a2119fc44ac48bfce58930ab2c9032`,
  2026-10-29T01:47:45Z. License Apache-2.0. npm `@stryker-mutator/core` 10.1.1 and `@stryker-mutator/vitest-runner`
  10.1.1 (both 2026-10-23); 7,908,081 / 5,357,560 downloads last week. 3.5k stars / 323 forks (page).
  `packages/core/package.json` engines `node >=22.0.0`. Clone: `/home/user/external-refs/stryker-js`.

## What it is

FACT — Mutation testing for JS/TS: the instrumenter injects small faults (mutants) into source; the test runner reruns
tests; a mutant that no test kills is a place where tests pass regardless of behaviour.

## Mechanisms (paths in the clone)

| Mechanism | Where |
|---|---|
| Vitest runner | `packages/vitest-runner/src/vitest-test-runner.ts`; options schema `packages/vitest-runner/schema/vitest-runner-options.json` (`related` default true = vitest related mode; `pool` threads/forks/vmThreads/vmForks; `configFile`, `dir`) |
| Peer range | `packages/vitest-runner/package.json:60-63` — `vitest >=2.0.0` |
| TypeScript checker (discard mutants that do not compile) | `packages/typescript-checker/src/typescript-checker.ts`, `grouping/` |
| Core options: `mutate`, `incremental`, `concurrency`, `checkers`, `thresholds` | `packages/api/schema/stryker-core.json:253, 269, 326, 366, 461` |
| Instrumenter (mutators) | `packages/instrumenter/` |

## Comparison with Brain

- **FACT** — Brain uses vitest `^2.1.8` (`package.json:101`) with `pool: 'forks'` (`vitest.config.ts:14-15`), TS `^5.7.2`,
  Node `>=22.5.0`; within Stryker's stated peer range and engine. 1,113 files in `tests/`.
- **FACT** — Brain has no mutation testing (no `stryker` in `package.json`; grep 2026-12-03).
- INFERENCE — Brain's "verification false positives" class (a test or check that is green while the property is
  false) is exactly what surviving mutants measure. The highest-value targets are the files whose correctness is
  safety-critical and whose tests are believed strong: `server/repos/workQueue.ts` (lease CAS/fencing) and
  `server/services/effects/engine.ts` (at-most-once).
- **REPORTED** — andon ships a hand-rolled mutation check for its own evidence detector
  (`/home/user/external-refs/andon/scripts/mutation_check_tool_evidence.py`) — same idea at smaller scale.

## Licensing / security / compatibility

- Apache-2.0, dev-only. Must not be added to Brain by this investigation (task rule). If adopted later: devDependency
  only; it copies the project to a sandbox dir and runs tests many times — CPU-heavy; run outside CI's release gate.
- INFERENCE — Tests that need Postgres (`test:pg`) would need the throwaway cluster per Stryker worker; start with SQLite tests.

## Smallest experiment

In a scratch copy of Brain (not the repo), `npx -y @stryker-mutator/core@10.1.1` with
`mutate: ["server/repos/workQueue.ts"]`, `testRunner: "vitest"`, `vitest.related: true`, `concurrency: 2`, and the
SQLite tests `tests/workQueue.test.ts`, `tests/workExpiredLeaseGroup.test.ts`, `tests/queueHttp.test.ts`. Output = the
list of surviving mutants on WHERE-clause predicates (lease_generation, expiry, worker id). Each survivor is a concrete
fencing condition no test pins. Time-box: one run.
