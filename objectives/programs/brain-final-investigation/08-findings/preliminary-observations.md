# Preliminary observations (initialization, 2026-12-03)

**Most important first.** Each observation is labelled and points to the file holding its evidence. These are **not conclusions** about viability: the owner forbids concluding that before the master packet.

1. **Neither glass ball has completed its task chain on production.** FACT/REPORTED.
   - **Planning.**
     - Brain's own autonomous planner has produced **0 usable plans** on every objective-only test on record: 0/46, 0/12, 0/30 and 0/3.
     - Every published plan was written by a Claude session and then checked by Brain.
     - The planning-system ledger has **0 of 104** requirements backed by a production run.
     - Source: `01-history/planning-glass-ball.md`.
   - **Opportunity.**
     - Activity grew roughly tenfold: openings went from 255 to 2,611 and accepted claims from about 8/h to about 35/h.
     - Qualified output did not grow. There was **1 READY opening on 10-18 and 1 on 12-02**, and that one loses $795 on its own figures.
     - Of 78 evidence-backed openings, **0 were handed to planning and 0 adopted**.
     - **No two opportunities have ever been combined.**
     - Source: `01-history/opportunity-glass-ball.md`.

2. **The dominant recurring mechanisms are handoff, routing and verification failures, not the queue itself.** INFERENCE from the chain maps, the substrate review and the mechanism groups.
   - The claim and lease core is a sound single-statement compare-and-swap (`04-architecture/execution-substrate.md` §3).
   - Work is lost *between* stages:
     - finished output with no consumer;
     - work routed to a consumer that does not exist (1,192 intents blocked `NO_SURFACE_SERVES_THIS_PROJECT`; routines 0 of 12 idle beside waiting work);
     - parked work never retried after its cause was fixed.

3. **One shared Postgres is the most recurrent technical limit.** FACT/REPORTED: 23 recorded contention incidents from 08-29 to 12-03, still binding at 07:06 UTC today (`04-architecture/database-contention.md`).
   - Serving, 43 orchestration mechanisms, reports and research all share **8 workload connections** under a reported pooler limit of 15.
   - The production pool size, tier and limit are **UNKNOWN**: they were not re-measured after the 10-16 resize.

4. **The system's own measurement and reporting turn unknowns into conclusions.** FACT (`06-production-state/…` §3).
   - Today's hourly report could not read 35 of its sections.
   - It still stated "no bottleneck", "stronger model: NO" and "more research capacity: NO".
   - Monitoring has also reported success during outages: GPU "green" through 109 refused starts, and Hermes runs that reached no tools recorded DONE (`01-history/infrastructure-history.md`).
   - **Fixes are rarely read back on production.** Example: the 11-17 F6 fix landed, and its effect on the 13-of-515 answer rate was never measured.

5. **The engineering process does not deliver reliably to production.** FACT (`02-failures/git-and-deploy-statistics.md`).
   - Deploy failure rate is **33.7%** over 1,574 runs.
   - Releases were blocked about 16.5 of 48 days.
   - GitHub cron delivers **3–43%** of scheduled runs, yet it was made the clock for several watchers.
   - The modules built to let Brain repair itself are the most-repaired: `improvement/` 38% fix commits, `factory/repair.ts` 53%.
   - 48 Factory PRs are open, including 4–5 unclosed revert PRs.
   - Factory automatic rollback: 0 of 9, all 403.

6. **Corrective mechanisms accumulate rather than replace.** FACT for the counts, INFERENCE for the effect (`04-architecture/execution-substrate.md` §8; `03-corrective-attempts/meta-pattern.md`).
   - The system has 43 custom orchestration mechanisms.
   - Several functions have three clocks.
   - There are 49 workflows, 40 of which SSH into the production machine.
   - The server grew 13.8× in 3½ months, to 561k lines.
   - The duplicated clocks are a direct trace of fixes that added a layer instead of removing a cause.
   - **No measurement** yet shows that a smaller substrate would fail less. That is hypothesis H6.

7. **There is a measured model-capability gap on the autonomous path, separate from infrastructure.** REPORTED (`08-findings/technical-vs-intelligence.md`).
   - On a fixed exam, gpt-oss scored 14/30 and the fallback 1/30.
   - The router served a model with 52% unsupported claims.
   - The stronger model route is off, because it would need a paid key the owner has forbidden.
   - **Planning-glass-ball feasibility therefore partly depends on a governance choice** (which model may plan), not only on engineering.

8. **The opportunity pool's weakness cannot yet be read as a fact about the world.** INFERENCE.
   - Deterministic selection defects sit in front of it:
     - every question gets the same value score;
     - expired openings are funded first;
     - the tier order is inverted;
     - there is no country field.
   - Source: `05-task-chains/opportunity-chain.md`.

9. **Governing-instruction errors have mis-steered whole programs.** REPORTED.
   - A model-written 0.90 "planner readiness" threshold, labelled as the owner's, governed acceptance runs 6–16 until 12-01.
   - The GO signal on 11-17 could not move at any research volume.
   - Parallel sessions worked under different instructions on the same code.
   - The surge session was still pushing after the suspension (`06-production-state/…` §4).

10. **The toolkit that sessions assume is often absent.** FACT (`10-experiments/TOOLKIT.md`).
    - Cloud checkouts start with about 4% of the history.
    - They have no `node_modules`.
    - The enabled Superpowers plugin was not installed.
    - The engineering-guard hook blocks harmless commands.

11. **The failure history is dominated by recurrence and fix-induced failure, not by new problems.** REPORTED/INFERENCE (`02-failures/chronology.md`, `mechanism-groups.md`).
    - 217 incidents from 08-24 to 12-03. The rate rose from about 1.2/day in September to about 2.8/day in November.
    - **123 of the 217 are recurrences, or later recurred.**
    - About 16 links run from a correction to a new failure, touching 32 rows.
    - 4 rows were wrongly declared resolved.
    - The largest mechanism group is **the verification layer itself** (MG-10, 22 rows). The next largest are ready work beside idle capacity (MG-06, 20 rows, 11 of them recurrences), the release pipeline (MG-09, 18) and producer→consumer breaks (MG-05, 17).
    - The underlying cause is **still unknown** for:
      - database saturation;
      - research outcome stalls;
      - research lost to lease expiry.

12. **"Verified" has at least 12 different meanings across the corrective programs, and most check paperwork rather than outcomes.** REPORTED (`03-corrective-attempts/meta-pattern.md`).
    - Factory "verified" means the merge is serving and `/healthz` answers. 101 of 130 Factory merges carried NOT_MET acceptance conditions in their own PR body.
    - 13 documented claims were later refuted.
    - Two programs reversed each other's definition of "verified" in the same module within about 12 hours.
    - Owner instructions arrived about every 3.4 h (20 release files in 67 h), against a median engineering cycle of 7.3 h.
    - **The attempts that worked were small, were measured against production, and were released by a single session.**

13. **The suspension of autonomous engineering is not enforced in code.** REPORTED (`03-corrective-attempts/surge-consolidation-suspension.md`).
    - At `b2cec43`, `engineering-watch.yml` still has its cron, its trigger on the Postgres suite, and a self-dispatch.
    - Each tick can commission Factory work.
    - Whether the workflow is disabled in GitHub is UNKNOWN.
    - Disabling it is a production change, so it is left to the master packet (owner §12).

14. **Only one recorded incident (F-178) directly shows the model reasoning badly on Brain's own work.** REPORTED (chronology).
    - Most failures attributed to "the model" were infrastructure or verification.
    - This must be read beside observation 7. The *benchmark* gap on the autonomous planner is real. The *operational* failures, however, are overwhelmingly non-model.

## What this does *not* yet establish
- Whether the failures share **one** removable cause or are many independent defects. Hypotheses H1–H15 compete (`09-hypotheses/README.md`).
- Whether established mechanisms would resolve them. §129 already rejected Temporal and DBOS on 12-01, and any proposal must answer the reasons recorded there.
- Whether complete task chains can be demonstrated within a bounded effort. Nothing here supports either a yes or a no yet.
