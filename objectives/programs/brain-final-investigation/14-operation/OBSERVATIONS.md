# Observation points (master packet §71)

The 1h, 3h and 6h observation points come from one-shot scheduled tasks (`CLOCK.md`).
- Each entry gives the time it was written and the time it was due.
- An entry written late says so. It is not back-dated.

## 1h point: due 08:40Z, written 10:4xZ (late)

**Why it is late (FACT).**
- This session's worker process restarted at about 08:22Z.
- The 1h notification was queued at 08:40:56Z, but this session only read it at 10:41Z, together with the 3h one.
- The session then had no running turn: the background Deploy watcher died with the worker, and nothing woke the session for about 2 h 20 min.
- This is itself an instance of **M8, session-dependent continuation**, observed today on the investigation itself.
  - The one-shot schedule fired on time.
  - The wake was not acted on until the next notification arrived, because the restarted worker idled after "no response requested".

The state as it stood at 08:40, reconstructed from rows and logs (FACT unless labelled):

| Area | State at the 1h point |
|---|---|
| **Current blockers** | 1. The fixes (#1569, `dacae7bf2`) are merged but **not live**. Merge `6c673655a` (#1553, another session's Factory release, 08:19:03Z) superseded their Deploy. 2. The Postgres suite for `6c673655a` (run 47066267059) was failing: `tests/airynDurability.test.ts` timed out at 30 s on shard 1 (36 s). 3. Production served `53e70aa` (the last successful Deploy, 07:37Z). |
| **Strongest supported hypotheses** | M1 (no guaranteed consumer) and M2 (proxies and unknowns read as favourable), ESTABLISHED with code evidence. M5 (planning chain serves cash goals only), ESTABLISHED. M4 (slow, noisy release path) is now being observed directly on this operation's own fixes. See `../11-solutions/README.md` §B. |
| **Corrective work in flight** | F1–F6 (`../12-implementation/README.md`) are merged and waiting for a Deploy. F7 (suspended workflows disabled) is done. |
| **External mechanisms under consideration** | graphile-worker's in-process cron design (approach C, deferred). One fast-check model test of the queue (deferred). Everything else rejected (`../07-external-references/COMPARISON.md`). |
| **Feasibility limits** | Merge→live median 99 min, p90 226 min. With one flaky gate failure the window allows about one read-back cycle. |

## 3h point: due 10:40Z, written 10:5xZ

### Supported causes
Unchanged from §B. The newest observation strengthens M4.
- The operation's own corrective merge has been blocked for 2 h 30 min by a timing test that **passes locally on Postgres in 20.5 s**, both at production head and before the merge (18.8 s at `82ec9a164`). FACT, run 10:4xZ.
- The Deploy of `82ec9a164` (a docs-only merge) had also failed, on a different nondeterministic test: `tests/cashPostSale.test.ts`, "openings read in batches", an array-order assertion.
- So 2 of the last 3 release attempts were stopped by test noise unrelated to the change being released.

### Rejected explanations
- **"The operation's routing fix broke the Routines durability test": REJECTED.**
  - The test passes on local Postgres both with and without `dacae7bf2`.
  - The failure is `Test timed out in 30000ms` under 8-shard CI load, not an assertion.
- "Models are the primary operational obstacle": still not supported (§B).

### Corrections implemented
F1–F7, listed in `../12-implementation/README.md`.

### Corrections independently verified
- **On production: only F7** (workflow state read back as `disabled_manually`).
- F1–F6 are verified by tests that fail without them. **Not yet on production**, so not yet demonstrated.

### Do representative chains progress further than before?
**Not yet measurable on production.** The fixes are not serving.
- The fi1203 read at 10:44Z (planning-eval run 47089133044) records the chains *without* the fixes. It is the "before" side of the comparison.

### Does the remaining work look feasible?
- **Within the window:** a single read-back cycle is feasible only if the re-run passes.
  - The failed shard was re-run at 10:4xZ.
  - The Deploy will be re-run when the shard passes.
- **Structurally (INFERENCE):** release noise is now the binding constraint on *demonstrating* any correction. That supports approach C/M4 work (de-flaking the timing-sensitive tests) being on the critical path before further chain fixes, not after.

### Action taken (FACT)
At 10:4xZ:
- re-ran the failed Postgres shard of run 47066267059 (`rerun-failed-jobs`);
- armed a watcher that re-runs the failed gate job of Deploy 47065441831 once the shard passes.

No test was skipped, and no timeout was changed to get green.
