# First report — delegation half (session_01QF5Tk4jsothf6yMyf3C2JE), 2026-12-02

Companion to `INFRASTRUCTURE.md`, `CAPABILITY-MATRIX.md` and
`evidence/factory-delegation-audit-2026-12-02.md`. The server-side-engineering half (bench runs,
headless `claude -p` delegation harness) is reported by session_01QF5Tk97o3auVvvbRBtTrky.

## The 13 questions

1. **Infrastructure that exists.** RunPod GPU (gpt-oss-20b, standing $0.50/h authorization), free
   OmniRoute switchboard, Actions runners holding the model secrets, Claude Routines via the fire API,
   Factory (plan/implement/review/repair/integrate) and Factory release (gate/merge/deploy/verify),
   operator Hermes + engineering director, evolution evaluator with hidden cases, intent referee,
   failure memory, coordinator, engineering-cycle measurement, AgentRx. (`INFRASTRUCTURE.md` §1)
2. **Missing.** Working rollback (9/9 failed); outcome-level release verification; an acceptance gate
   that reads current acceptance state; code investigation for undiagnosed defects (fixed, #1515);
   healthy Claude capacity (0/12 routines active, 5 surfaces failing); a PR path for the server-side
   engineer. (`INFRASTRUCTURE.md` §3)
3. **Independent server-side engineering.** Works on small blind systems (free lane 11/12, GPU 10/10;
   $0.20 per 10 GPU corrections), drops on held-out systems (2/4) and the free lane declares success
   falsely (9 times in 16). Not yet shown on real Brain defects. (S-bench runs, peer session)
4. **Autonomous Claude delegation.** Exists and has run for weeks without owner prompts: 227
   campaigns, 130 merged, 52 verified live, 38 automatic follow-ups (18 verified). Its judgment is the
   weak part: 101/130 merges carried NOT_MET conditions, verification is liveness only, rollback never
   worked, and undiagnosed code questions went to web research. (audit)
5. **Defects attempted this session.**
   - Director routes undiagnosed code defects to web research — fixed, PR #1515 (merged 3f34b30).
   - Inventory owner cannot be cleared, hiding findings from the director — fixed, PR #1516.
   - Rollback 403 and NOT_MET merges — filed as `ENG-ROLLBACK-2`, `ENG-NOTMET-MERGE` for the
     server's own pipeline to take as blind investigations (outcome pending, see §Live experiment).
6. **Recognized and corrected unsuccessful attempts?** Factory: 38 follow-ups, 47% then verified;
   but 4 measured regressions stayed live because the undo path is broken.
7. **Can it continue engineering on its own?** Yes in the sense of unprompted activity (227
   campaigns); not yet in the sense of progress that is verified on outcomes.
8. **Strongest demonstrated capabilities.** Blind diagnosis on small systems; Brain originating
   and dispatching engineering objectives to Claude with no prompt transfer; automatic follow-up.
9. **Most consequential limitations.** No trustworthy completion signal (acceptance not gated,
   verification liveness-only, free-lane false completions); no working undo; idle Claude capacity.
10. **Recommended architecture (evidence so far): C, hybrid, with an external judge.** Server-side
    models diagnose and fix small, test-covered defects cheaply; Claude (via Factory) takes larger
    changes; neither declares its own completion — hidden acceptance / referee / outcome verification
    does. A alone is ruled out by the false-completion rate; B alone already exists and its failure is
    judgment and verification, not implementation.
11. **Credible long-term potential?** Promising but unproven. Implementation capacity is not the
    bottleneck; verification and undo are. Both are ordinary, fixable code defects in owners that exist.
12. **Fastest path to expanded responsibility.** (a) #1515 deployed → watch the director send the two
    filed defects to Factory as investigations; (b) repair the release gate's acceptance check and the
    rollback; (c) re-measure Factory on outcomes; (d) give the server-side engineer a PR path into the
    same release gate; (e) then Level 3 on one subsystem (Factory release itself is the candidate).
13. **Estimates (from observed durations, not cadence).** Factory median open→merge 0.9 h (bot)
    in the audit; Deploy gate ~30 min; a blind bench run 18–54 min.
    - First server-directed blind delegation on a real defect reaching a PR: hours after #1515 is live,
      bounded by Factory capacity (1 slot) and routine surface health — unknown until observed.
    - Release gate + rollback repaired and verified: 1–2 days if Factory takes them; less if a session does.
    - Limited responsibility for one subsystem (Factory release): after both repairs are verified on
      production and a planted regression is undone automatically — no earlier.
    - Broader accountability: not estimable until the held-out and real-defect numbers exist.
    No purchase or paid API is needed for any of this.

## Observed while releasing (2026-12-02, verified from Actions runs)

PR #1515 merged at 10:31 UTC and first ran in production at ~14:10 UTC on 218d473 (Deploy 46891683620).
Of those ~3 h 40 min, almost none was this change's own gate. The canonical release lane was blocked by:

| Cause | Evidence | Owner |
|---|---|---|
| This session merged #1516 while a Deploy of #1515 was in its gate (a `release-wait` that timed out was followed by an unconditional merge), so Fly was skipped | Deploy 46859054523 "Deploy to Fly: skipped" | this session — corrected: later merges waited with `&&` |
| `tests/dispatchTickStuck.test.ts` flaked on Postgres ("expected 2 to be 1") | suite 46860804113 shard 5/8 | scheduling program (told) |
| PR #1518 made `tests/coordinator.test.ts` fail deterministically (bisected: 9cf1860 passes, d7d8f57 fails) | suite 46866825183 shard 3/8 | planning + coordinator sessions (told; fixed by 2fb53e7) |
| 30 s test/hook timeouts in research tests on one shard | suite 46873219077 shard 8/8 | infra flake |
| PR #1526 read a credential the integration registry did not declare | suite 46886375499, `integrationRegistry.test.ts` | parallel incubation session (fixed by #1529) |

This is direct evidence for responsibility "Failures in the systems responsible for detecting failures" and for
§9 (continuous engineering): with five or more sessions merging into one canonical branch, a red full suite
blocks every release, and nothing in Brain detected or routed the breakage — sessions found it by hand. An
autonomous engineering system needs a release-lane owner that bisects a red canonical suite and routes the
breaking merge to its author automatically; today that is done by whichever session happens to be waiting.

## Live delegation experiment status

`ENG-ROLLBACK-2` and `ENG-NOTMET-MERGE` (filed 10:08–10:10 UTC, no cause, code named in evidence) are
unclaimed in the inventory. With #1515 live they now read as ENGINEERING (regression test:
`tests/surgeBHermesDirection.test.ts`, "an undiagnosed finding that names its code…"). Whether the
operator's next hourly pass commissions them, and what Factory and the Claude routine then deliver, is the
outcome still being watched.
