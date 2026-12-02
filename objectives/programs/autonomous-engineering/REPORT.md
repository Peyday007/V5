# Autonomous engineering — first substantive report (2026-12-02)

Evidence: `MEASUREMENTS.md` (generated from `evidence/`, the workflow logs of
every run), `WORK-RECORD.md` (inventory, blockers), `ACCEPTANCE-CHANGES.md`.
Labels: **[FACT]** measured or read, **[DERIVED]**, **[ESTIMATE]**, **[UNKNOWN]**.

## 1. What infrastructure exists

[FACT] Two server-side model lanes, both usable without new spend:
- `openai/gpt-oss-20b` on the RunPod GPU, under the standing §121
  authorization (pod $0.22/h).
- The free switchboard route `auto/best-coding`. It serves whichever free
  model is up; in these runs that was `poolside/laguna-xs-2.1`.

[FACT] Also in place:
- GitHub Actions runners with the model secrets: these serve as isolated
  engineering servers.
- Brain's detection: `brain_operator_deficiencies` and the feasibility
  benchmark, which lists 7 failing cases of 67.
- Factory's hosted plane and the operator commission path.
- The evolution evaluator with hidden cases, the intent referee, failure
  memory, the coordinator.
- Deploy, Postgres suite and production guard.

Details are in WORK-RECORD §1.

## 2. What is missing

- [FACT] No server-side model edits code anywhere in production (now built
  as the incubation harness).
- [FACT] Brain fires Claude routines but cannot hand them text or read their
  results back. Delegation exists only as Factory bins, drained by routine
  sessions, with outcomes observed on the forge.
- [FACT] No subscription credential exists for running Claude Code
  unattended on a runner (B1).
- [FACT] GitHub Actions may not open pull requests: a repository setting
  (B2), which also broke Factory's revert path.
- [FACT] The server-side operator has no tool that reads or runs code. Its
  four root-cause investigations of Brain's own code went to web research
  and came back irrelevant.

## 3. Does independent server-side engineering work?

**Yes, on small isolated systems; not yet on Brain itself.** No Claude was
involved in any run below.

| set | free route (laguna-xs) | GPU (gpt-oss-20b) |
|---|---|---|
| development, 12 blind cases across the 10 categories | 11/12 corrected (9 first attempt) | 10/10 of the cases it reached (8 first attempt); 2 never reached the model |
| held-out 1 (3 cases) | 2/3 as recorded; 3/3 after correcting one over-strict acceptance (AC-1) | not run |
| held-out 2 (5 unseen cases) | 5/5 first attempt, both methods | 5/5 first attempt, both methods |
| real Brain defect, isolated copy (b01) | 0/1: declared fixed twice; one genuine deposit-with-balance case still wrong | not run |
| real Brain defects on Brain's own repository, production worktree, judged by the feasibility benchmark + covering tests (+ tsc from AC-3) | r01 negated terms: corrected on attempt 2, diagnosed, no false completion (run 46865226454). r02 award-as-repeat: not corrected (both runs) | r01: corrected on attempt 2, diagnosed (run 46865226454); typechecks. Independent hidden check: 6/7, **overfit** — "We do not take prepayment" still reads PREPAID. r02: not corrected |
| unattended watch: discovers and selects its own problem on production | — | tick 1: unfunded-03, GPU, failed (tool-argument fault, since fixed) |
| | tick 2: same case after the strategy change: **corrected on attempt 2, branch pushed** (bench 60→61/67, no regression). Independent check: breaks `tsc` (a fixture lacks the new field) → AC-3 | — |

- [FACT] Regressions introduced: 0 in every run.
- [FACT] Owner interventions: 0.
- [FACT] Cost: free lane $0. GPU attribution about $0.20 per 10 cases,
  against a pod that runs regardless.
- [FACT] False completion declarations: 4 (dev) and 2 (b01) on the free
  route. 3 more on h03 turned out to be a fault in the acceptance, not the
  engineer (AC-1).
- [FACT] The GPU model almost never declared completion itself (1 of 10
  corrections). It ends its turns in prose, and vLLM's parser failed 13
  times in one run. Both are fixed in the harness: a forced closing tool
  call and parser-fault retries.
- [FACT] On Brain's real repository, about 2,000 files, the server-side models found and changed the right code without Claude.
  - r01: both lanes fixed it.
  - unfunded-03: fixed by the watch, unattended.
- [FACT] On r01 and unfunded-03, all three acceptance-passing changes went through an independent check. Each was defective, in a way the acceptance it passed could not see:
  - one broke the typecheck;
  - one fitted the benchmark's exact phrases instead of the rule;
  - the third, the free route's r01 change, was not preserved in full and could not be re-judged.
- [FACT] Neither lane has fixed r02, the award defect, which spans goalScenario and the engine.
- [DERIVED] Real-repo competence is now demonstrated but not yet trustworthy. The acceptance has to be as strong as the objective: the hidden cases in Brain's evaluator, the typecheck, and review. Each gap that was found has been closed as a mechanism (AC-2, AC-3, and the hidden feasibility case `evh_cffaffbc39ba4b96ae1f`), not patched as an instance.
- [DERIVED] The small-system cases are small: one to three files, under 100 lines.
  The evidence shows the models can find and fix a single defect from an
  outcome statement. It does not yet show they can do that across Brain's
  ~2,000-file codebase. That is what r01/r02 and the watch measure.

## 4. Does autonomous Claude delegation work?

**It exists and has run unattended, but its judgment and its finish are not trustworthy.**
- [FACT] The audit by the parallel session covers all 235 Factory PRs (`evidence/factory-delegation-audit-2026-12-02.md`). Brain's own chain needs no new credential and no owner prompt: director → improvement loop → Factory → a Claude Code routine implements → review session → repair follow-ups → release gate. Its record:
  - 130 merges;
  - 38 automatic follow-up attempts, of which 18 were verified;
  - 101 of 130 merges carried NOT_MET acceptance conditions in their own PR body;
  - "verified" means only that the merged revision serves /healthz;
  - automatic rollback failed 9 of 9 times (GitHub Actions may not open PRs).

  The server identifies, assigns, submits, receives and follows up. Its judgment of the returned work (NOT_MET merged) and its verification (liveness only) are the weak links.
- [FACT] The diagnosis step was broken: cause-less code questions went to web research. PR #1515 from the parallel session routes them to investigation-first Factory work. The watch now supplies Factory a server-side diagnosis (`scripts/engineering-delegate.ts`) and judges Factory's branch itself with the same benchmark, typecheck and impacted tests it uses on its own work. That covers verification of what the delegate delivers.
- [FACT] A headless Claude Code delegate on a runner (`bench/engineering/delegate.ts`, built and tested) is blocked only by the missing CLAUDE_CODE_OAUTH_TOKEN secret (B1). It would give a controlled measurement on the blind suite; it is not the only path.
- [FACT] The server's judgment of returned work, measured on 16 items: the free route got 12/16 right, with 1 false accept and 0 false rejects. The GPU judged too few items to read.

## 5. Defects attempted and outcomes

See `MEASUREMENTS.md`, Per case: every case, its category, attempt, final
acceptance and wall time.

## 6. Did it recognize and correct unsuccessful attempts?

- [FACT] Partly. Given outcome-level feedback ("these behaviours still
  fail"), the free route recovered 2/3 failed development cases and the GPU
  2/2, including the misleading-success trap (c11, GPU attempt 2).
- [FACT] Without feedback, its self-checks miss incomplete repairs: the
  false completions above.
- [FACT] The acceptance-first method (B) did not change correction rates on
  held-out 2 (both A and B corrected 5/5). It raised the free route's
  correct self-declaration from 2/5 to 5/5.

## 7. Can it continue engineering on its own?

- [FACT] The watch loop now discovers failures from Brain's benchmark,
  selects, engineers, verifies, delivers or tags the attempt, and changes
  lane or method next time. The first tick is in flight.
- [ESTIMATE] It runs every 3 hours once merged to the canonical branch.

## 8. Strongest demonstrated capabilities

- Blind single-defect diagnosis and correction in small systems across all
  ten categories, including held-out ones.
- Recovery after outcome feedback, including the misleading-success trap.
- No regressions.
- Catching incomplete, weakened-test and false-completion deliveries as a
  reviewer (free route).

## 9. Most consequential limitations

1. [FACT] Self-verification is weaker than outside verification: false
   completions (free route); the GPU's missing completion reports, now
   being fixed.
2. [FACT] Real-repository fixes pass the visible acceptance and still carry
   defects it cannot see: a typecheck failure, and fitting to the benchmark's
   examples. Nothing the server produces may merge without a reviewer until
   its acceptance includes hidden cases and review. It has no merge authority
   today.
3. [FACT] Claude delegation cannot run without the subscription token (B1).
4. [FACT] PR creation from Actions is refused (B2).
5. [FACT] The free route's model identity changes with provider
   availability, so its results describe the combo, not one model.
6. [DERIVED] Every hidden acceptance so far was written by the evaluating
   session (Claude). One was wrong (AC-1). The suite is validated
   mechanically (each acceptance fails on the defect and passes on a
   reference), but its coverage reflects one author.

## 10. Recommended architecture (from evidence so far)

**C, hybrid.**
- [DERIVED] On isolated defects the server-side models correct almost
  everything at near-zero cost, so they should do first-line diagnosis and
  repair and act as the reviewer. That is what the operator lacks: the
  commission path never diagnosed internal code.
- [DERIVED] Their weakness is self-verification, and an independent,
  executable acceptance (Brain's benchmarks, impacted tests, hidden cases)
  covers it.
- [DERIVED] Claude should take what the server-side engineer fails twice,
  with the server writing the assignment and judging the result. The
  delegation cycle is built but unmeasured on real Claude output until B1 is
  cleared.
- This recommendation is provisional until r01/r02 and the watch show
  performance on the real repository.

## 11. Credible long-term potential?

**PROMISING BUT UNPROVEN.**
- [DERIVED] The capability that was missing, server-side code diagnosis and
  repair, is demonstrated on small systems with zero regressions and zero
  owner intervention.
- What would make it credible: repeated verified repairs on real Brain
  defects from the unattended watch, plus measured delegation of what the
  server-side engineer cannot finish.

## 12. Fastest defensible path to expanded responsibility

1. Clear B1 (token) and B2 (setting).
2. Merge this branch so the watch runs every 3 hours.
3. Let the watch work through the 7 failing feasibility cases, reviewed
   through the existing PR and release controls.
4. Add the mootRequests and planSpeed suites as discovery sources.
5. Run the delegation cycle on what the server fails.
6. Level 4 (one subsystem: the feasibility and pathway reasoning in
   `server/services/cash` and `goals`) once the watch has delivered verified
   PRs there that reviewers merge.

## 13. Estimated remaining time and resources

All [ESTIMATE], from measured runs: about 4 minutes per small case on the
GPU, 1–3 minutes on the free route; real-repo attempts run 20–40 minutes.

| milestone | estimate | basis |
|---|---|---|
| Initial feasibility determination | done (this report) | runs listed in MEASUREMENTS |
| First independently verified repair | done (isolated): 2026-12-02 | run 46852838521 |
| First successful unfamiliar repair | done: held-out 1 and 2 | runs 46854649520, 46857813328 |
| First multi-problem assignment | done in isolation (c12: 3 defects, both lanes); on real Brain, the watch is in flight | run 46852838521 |
| First successful autonomous Claude delegation | about 1 hour after the token secret exists | harness built and tested |
| First verified repair of a real Brain defect | **reached against the benchmark on 2026-12-02** (r01 both lanes; unfunded-03 by the unattended watch). Not yet clean under independent checks: each needs its typecheck/overfit fault fixed, and the watch now re-judges and re-engineers | runs 46865226454, 46865226497 |
| Limited responsibility for one subsystem (Level 4) | 1–2 weeks of watch ticks, if real-repo repairs keep passing review | 8 ticks/day; 7 open cases |
| Broader accountability (Levels 5–6) | not estimable yet | depends on real-repo and delegation evidence |

Resources:
- no new spend;
- the existing GPU authorization and free route;
- GitHub Actions minutes, about 1–2 hours a day for the watch;
- the owner's two one-time actions, B1 and B2.

## Progress questions (§10), answered from the record

| question | answer |
|---|---|
| What problems did it discover? | [FACT] The watch read Brain's feasibility benchmark on production and found 7 failing cases (60/67), with no person naming them (runs 46860009014, 46865226497). The incubation suites supplied the rest. |
| What problems did it independently diagnose? | [FACT] On small systems it diagnosed every case it reported on (free route, dev 12/12). On the real repository it diagnosed r01 in both lanes and unfunded-03 (watch). The GPU lane rarely reported a diagnosis at all (see MEASUREMENTS, "diagnosed"). |
| What problems did it actually fix? | [FACT] Small systems: 21/22 dev, 22 held-out corrections, the multi-defect case, the misleading-success trap. Real Brain: r01 (two lanes) and unfunded-03 (watch). |
| Which corrections were independently verified? | [FACT] Every correction above was judged by acceptance the engineer never controlled. An independent review of the three real-repository fixes found two defective: unfunded-03 breaks `tsc` (AC-3); the GPU's r01 fails the general negation check (6/7). The free route's r01 could not be re-judged (truncated record, AC-2). |
| What did it fail to fix? | [FACT] c11 (free route), r02 award-as-repeat (both lanes), b01 isolated (free route), and unfunded-03 in watch tick 1 (GPU). |
| Why did it fail? | [FACT] Each failure had a recorded cause: (1) c11 and b01: incomplete repairs declared complete. (2) unfunded-03, tick 1: tool arguments the harness did not accept, a harness defect. (3) r02: never located the owning code across goalScenario and the engine. |
| What is it doing about those failures? | [FACT] The tool-argument fault is fixed, the typecheck is now part of acceptance, delivered branches are re-judged and rejected ones re-engineered with feedback, a failed case moves to another lane or method, and after two failed approaches it is delegated to Factory. |
| What engineering capabilities have been demonstrated? | See CAPABILITY-MATRIX: blind single-defect repair, generalization to held-out cases, recovery after feedback, judging delegated work (free route), real-repo repair, unattended discovery → repair. |
| What capabilities remain unproven? | Claude delegation end to end; complex cross-system failures; design defects; maintaining the existing teams; production verification; monitoring for recurrence. |
| What responsibilities can it safely assume today? | Producing candidate fixes on `engineering/*` branches for review, and judging delegated work beside a person. Nothing that merges or deploys. |
| What responsibilities can it not yet assume? | Merging, deploying, certifying its own completion, any subsystem's maintenance (Level 4+). |
| What changed since the previous report? | This is the first report. Within the day: real-repo repair went from 0 to 3 attempts passing acceptance (2 found defective under review), and the watch from not existing to delivering. |
| Is its engineering competence improving? | [FACT] On the real repository, yes. Before the tool and judge fixes the GPU changed nothing in 45 calls, and the judge refused a correct change. After them, both lanes corrected r01. Small-system rates were already near ceiling. [DERIVED] Most gains came from fixing the harness, not the models. |
| Is owner intervention decreasing? | [FACT] Owner interventions are 0 in every recorded run. Two one-time owner actions remain (B1, B2). |
| What is the next meaningful capability milestone? | A real-repository fix that passes the strengthened acceptance (bench, impacted tests, tsc, hidden cases) and is merged by a reviewer. Then the first delegated Claude fix judged by the watch. |
| How long is the remaining work expected to take? | See §13. |

### Concurrency and the earliest safe real assignment (§13)

- [FACT] What ran concurrently today:
  - the lanes, as separate jobs;
  - development and held-out sets, as separate workflow runs;
  - review beside engineering;
  - the watch beside incubation.
- [DERIVED] The limit is the shared GPU (slot target 8 with Brain's research), not the runners.
- [FACT] Real Brain defects were safe to assign from the start, on worktrees whose output is a branch. They were assigned once isolated competence was shown (dev run, 11/12), the same day.

## Corrections (2026-12-02, afternoon), from production, not from workflow conclusions

- [FACT] A Deploy run's "success" is not a deployment. The runs of 41257ab and 1e1cc75 concluded success with their "Deploy to Fly" job **skipped**, because a newer canonical tip superseded each one. The next two Deploys (4f4efca, 94ac61f) failed. Production stayed on **218d473**. That revision carries the watch and `scripts/engineering-delegate.*`, but not the database-boot fix, so every status post and delegation from the watch was refused on production ("Database not initialised", runs 46899610872 and 46908729138). Release checks in this program now require the "Deploy to Fly" job to have succeeded on a commit that contains the change.
- [FACT] The first server-side fix merged to the canonical branch (capability-07, #1530) broke `tests/investmentCommitteeWorld.test.ts`, a planner world test outside the acceptance's direct-importer selection. It blocked the canonical Deploy gate for about 70 minutes and was reverted by another session (2069e67). AC-5 records the mechanism change (transitive acceptance, and re-judging verified branches whose case still fails).
- [DERIVED] So the count of server-side fixes **live on production** is **0**. Real-repository fixes that passed the watch's acceptance: unfunded-03 (rejected later by tsc), prepay-05 and r01 (benchmark-fitted, AC-4), prepay-06, capability-07 (reverted, AC-5). Each independent check so far has found a defect the acceptance missed, and each was turned into a stronger acceptance.
