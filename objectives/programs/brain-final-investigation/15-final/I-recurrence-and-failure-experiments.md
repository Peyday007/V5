# Section I: Recurrence and failure experiments (§79-I, §65)

**No failure was injected on production.** The reasons:
- The packet forbids overloading production.
- The shared database was already SHEDDING during the window (failure memory: "database SHEDDING since 10:54Z").
- Injecting faults there would have stopped other productive work.

Instead, four representative failures **occurred naturally during the operation**. Each was observed end to end and is recorded here as the packet asks. They are observations, not controlled experiments. One deliberate reproduction was run locally (I-1).

## I-1. Release gate failure on a timing-sensitive test (MG-09). Reproduced locally.

| | |
|---|---|
| Failure | The Postgres suite for `6c673655a` failed: `tests/airynDurability.test.ts` "seven days of ordinary use" took 36 s against a 30 s timeout, on shard 1/8 (run 47066267059, 08:50Z). |
| Expected | A gate failure means a defect in the released change. |
| Actual | No defect. Reproduced on a local throwaway Postgres: 20.5 s at `6c673655a`, 18.8 s at `82ec9a164` (before the fix merge). Both pass. |
| Detection | The Deploy gate job, correctly ("The Postgres suite passed on this commit" → failure). |
| Containment | Correct: nothing broken was released. Production stayed on `53e70aa`. |
| Recovery | **Not automatic.** Nothing re-ran the shard. This session did, at 10:4xZ, about 2 h after the failure, and then re-ran the Deploy's gate job. Live at about 11:09Z. |
| Work lost or duplicated | 2 h 51 min from merge to live for six fixes. One 25-minute shard re-run. |
| Owner intervention | None. |
| Result | **Correct containment. Recovery depends on a session noticing.** The test's timeout is unchanged: no test was skipped or relaxed to get green. |

## I-2. Session worker restart (MG-19, M8)

| | |
|---|---|
| Failure | This session's worker process restarted at about 08:22Z. Background watchers died with it. |
| Expected | The scheduled 1h observation (08:40:56Z) wakes the session, and work continues. |
| Actual | The trigger fired on time and was queued. The restarted session answered "no response requested" and stayed idle until the 3h trigger at 10:40Z delivered both notifications together. |
| Detection | None automatic. Found by reading the queued notifications. |
| Containment | Work state survived in git and in rows. Nothing was corrupted. |
| Recovery | Manual: the session re-read the state and re-armed its watchers. |
| Work lost | About 2 h 20 min of an 8 h window. |
| Owner intervention | None. |
| Result | **Reproduces the historical session-continuation failure on the investigation itself.** Durable schedules fired. The executor did not act on them. |

## I-3. Deploy kills an in-flight evaluation (M8 / M4 interaction)

| | |
|---|---|
| Failure | The fi1203 read (run 47089133044, started 10:45Z) runs as a detached process on the Fly machine. The 11:09Z deploy replaced the machine and killed it. |
| Expected | The read completes, or fails fast. |
| Actual | The workflow kept polling a log that no longer existed. It would have waited until its 85-minute deadline. |
| Detection | Manual (the job had been "in progress" for 29 min). |
| Recovery | Cancelled and re-dispatched (47093868452). It completed at 11:16Z. |
| Work lost | About 30 min of measurement time. |
| Result | A live-ops tool and the release path do not know about each other. Small, but the same shape as M1: a stage with no owner of its interruption. |

## I-4. Optional chain stages deferred under database pressure (M3)

| | |
|---|---|
| Failure | The $10K goal's research funnel had not run since **06:38:57Z** by 11:16Z. Goal passes "did not settle within 300 s" (`EVAL_CYCLE.last_error`). The evaluation's own queue read timed out on a statement. The owner report skipped 26 sections at 10:00Z and at 11:00Z. |
| Expected | §63: optional work is deferred under pressure and *says when it stopped*. |
| Actual | It did say so (`PRESSURE_DEFERRAL`, "SHEDDING since 10:54Z"). But the deferred work is exactly the chain's scoring and handoff stage, so the opportunity chain does not move while the free lane holds 5,631 waiting items. |
| Owner intervention | None. |
| Result | **Containment works as designed, and the design starves the glass-ball chain.** F5 removes the measured hottest read; its production effect is read in the 6h observation. |

## Not run, and why
- **A fast-check model test of the queue on both databases**, recommended in `../07-external-references/COMPARISON.md`.
  - It was deprioritized because the window was spent on the chain's first failing points, per §70.
  - The queue core was not implicated in any chain failure observed today.
- **toxiproxy / chaos injection:** rejected in `../11-solutions/README.md` §K for this window.
