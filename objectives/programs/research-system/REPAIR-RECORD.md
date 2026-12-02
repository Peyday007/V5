# Repair record: the research glass ball's audit findings (release 04)

One record for all fifteen findings of `AUDIT-2026-12-01.md` and the missing operating links (owner, release 04 §9:
"No finding disappears because another was fixed"). Each finding keeps a disposition until it is verified on
production. Updated 2026-12-02 (UTC). Synthetic test evidence and production observations are kept apart.

**Governing research objective:** `INT-RESEARCH-SYSTEM` v1, digest `1e5ad32df3f0…` — research-system release-01 §1,
verbatim ("Make Brain exceptionally efficient at discovering, investigating, verifying, quantifying and combining
commercially valuable opportunities throughout the global economy. Maximize actionable economic value discovered
relative to research time, compute, capital and required owner involvement. …"). Individual commercial goals keep
their own terms (the $10,000 goal `wst_5e3a85b8ae854e2a9cc4`: $10,000 collected in 30 days, $2,000 total, $300
before proof, no owner physical work; nothing of it is imported elsewhere).

## Dispositions

States: **ON PRODUCTION** (deployed and observed), **DEPLOYED, NOT YET OBSERVED** (deployed; the production probe has not yet run), **REPAIRED, NOT YET RELEASED** (merged on the repair branch,
tested, awaiting release and production verification), **PARTLY REPAIRED**, **NOT REPAIRED** (with owner), **WITHDRAWN**.

| finding | disposition | what changed (repair branch unless noted) | test evidence (synthetic) | production evidence / still needed |
|---|---|---|---|---|
| F-01 objective unregistered | ON PRODUCTION | `INT-RESEARCH-SYSTEM` in `objectives/intents/registry.json`, seeded by the shared gate (#1477) | `researchInstructionIntegration` | Observed 2026-12-02 01:46 UTC: Admin `research enforce` runs 46789805004 (the $10,000 goal) and 46789552856 (the starter goal) printed `governing INT-RESEARCH-SYSTEM v1 1e5ad32df3f0…` and 15 PROBE PASS lines each (unfaithful work held, refusal binds downstream, missing/stale objective holds, failure memory routes), `ADMIN: OK` |
| F-02 gate fail-open | ON PRODUCTION | `transition()` in the shared gate; funnel dispatch, fragment dispatch, handoff, acceptance, packet completion and report claims hold on REFUSE/unreadable (#1477) | `researchInstructionIntegration` (12) | as F-01 |
| F-03 goal-blind selection | REPAIRED, NOT YET RELEASED | `goalSelectionTerms`/`goalFitOf`/`boundByTarget`; decisions read per goal; an unreadable terms reader holds that goal's pass (`GOAL_TERMS_UNREADABLE`) | `researchFunnelRepairs`, `researchEvaluatorRepairs` | Known gap (second evaluator): goal *resources* are not read into the selection terms, only words, exclusions and constraints. After release: two goals in one project with different constraints produce different decisions |
| F-04 universal 0.9 floor | PARTLY REPAIRED | acceptance uses only a probability the goal's own words or contract words state (`requiredProbabilityFor`, `contractRequirement`); `DEFAULT_REQUIRED_CONFIDENCE` removed. Residue: `searchAim` still uses 0.9 to size search effort (not acceptance) | `researchRelease04Probability` (7) | after release: the $10,000 goal's check shows no imported requirement. Residue owner: planning (`goals/plan.ts` searchAim) |
| F-05 readiness on estimates | REPAIRED, NOT YET RELEASED | one definition (`domain/openingReadiness.ts`): SUPPORTED only when payer, offer and price, fulfilment and payment are established; otherwise EXPLORATORY with estimates/unknowns listed; research handoff, `markReady` and planning read the same function; an EXECUTABLE revision cannot rest on an EXPLORATORY opening's estimates | `researchRelease04Planning`, `researchEvaluatorRepairs` | after release: handoff stages on production |
| F-06 exhausted work keeps priority | REPAIRED, NOT YET RELEASED | planning's EXHAUSTED actions defer the opening in the funnel ("exhausted on unchanged evidence"), need kept; a substantive change lifts it | `researchFunnelRepairs` | after release |
| F-07 change reopen never fires | REPAIRED, NOT YET RELEASED | `openingChangesSince` reads real change records (new EVIDENCE facts, changed verdicts/evidence, invalidated claims, non-funnel reconsiderations, new-approach attempts), bounded to 30 days and the pass's openings | `researchFunnelRepairs`, `researchEvaluatorRepairs` (incl. no reopen loop) | after release |
| F-08 forecast formula | REPAIRED, NOT YET RELEASED | stage-specific rates with sample sizes; queue processing, decision-ready rate and system readiness reported separately; the forecast is UNKNOWN until MODELED entries are recorded (named missing measurement) | `researchToolkitReport` | after release: the report shows UNKNOWN with its reason instead of 3,542 days |
| F-09 starvation | NOT REPAIRED | diagnosis only | — | owner: research allocation (`goals/researchAllocation.ts`) with the scheduling/execution session; next: measure eligible work, priorities and stage throughput with `routines trace` and the backlog |
| F-10 idle Routines | NOT REPAIRED (diagnosis tool released) | read-only Admin `routines trace` (#1482) | — | First production run (46789925789) read `executable 29  eligible surfaces 9  active 8  target 12`, then its bin trace failed: `column reference "state" is ambiguous` (dispatcher predicate beside bin_dispatch). Fixed in this release (`tests/routinesTrace.test.ts` reproduces it). Owner of the dispatch cause: scheduling/execution session; next: re-run the trace after this release |
| F-11 "useful" = document | REPAIRED, NOT YET RELEASED | usefulness by recorded decision impact (resolved question, card evidence, decision citing the mission's claim, rejection citing it, unchanged decision citing it); unmeasured links labelled UNMEASURED | `researchBacklogUsefulness` | after release |
| F-12 accepted-unconsumed only on planning path | REPAIRED, NOT YET RELEASED | `consumedOnResearchPath` on `applyResearchAnswers`; DETECTED for an owed field not taken without reason; RETAINED for evidence owed to no field. Known gap: RETAINED is computed but not persisted, so only DETECTED reaches failure memory | `researchAcceptedConsumed` | after release: failure memory shows research-path checks |
| F-13 stagnation by wording | REPAIRED, NOT YET RELEASED | repeats keyed by opening + link + evidence digest (`attemptHistory`/`nextApproach`), on path research and the funnel; each attempt records its method and why it could succeed; exhausted methods are not re-dispatched; `attemptHistory` is read for at most 25 openings per pass | `pathResearchRepeats`, `researchEvaluatorRepairs` | after release |
| F-14 "too busy to derive" | NOT REPAIRED | no measurement taken yet | — | owner: scheduling/execution session (#1481 "recovery survives pressure"); next: measure contention by caller before any capacity change |
| F-15 channel variants as alternatives | PARTLY REPAIRED | continuation queues one COMPARE_ARRANGEMENT when every alternative is the same offer through another channel; satisfied by weighing a different arrangement or a recorded reason; no count imposed. Weakness: channel-variant detection reads wording overlap | `researchRelease04Planning` | after release |

**Missing operating links** (audit §2): ADVANCE → work (`connectAdvanced` links or raises one need per opening, no
duplicates) — REPAIRED, NOT YET RELEASED; accepted findings applied or explained (F-12) — same; changed sources reach
opportunities (reopen with change ref) — REPAIRED for opportunities, planning re-derives on its next revision (not
immediate); qualified handoffs reach planning and planning records ADOPTED / REJECTED / DEFERRED /
UNCHANGED_JUSTIFIED per opening (`recordHandoffDecisions`, with the readiness stage) — REPAIRED, NOT YET RELEASED.

**Release housekeeping:** an extra branch `claude/brain-research-system-t3o6dd-r82` was pushed by mistake (its PR #1484 is closed); deleting it was refused by the git proxy, so it remains, unmerged and harmless.

**Also found and fixed while releasing:** `historicalMemoryRequirements` R82 was a date time bomb (fixed date
2027-01-01 fell inside a 30-day cooldown from 2026-12-02) that failed every Deploy; the Admin probe needed a two-word
name (`research enforce`).

**Withdrawn:** the audit's T+6.7 / T+13.4 / T+20.1 h completion interpretation (release 04 §7), marked in the audit.

**Hypotheses H-1…H-3:** not investigated; none changes the next repair decision.

## Timeline (Detroit time; measured inputs only)

Measured: four implementation rounds today took 50, 72, 107 and 22 min (agent runs, n=4); two independent evaluations
each returned DIVERGES with consequential findings (n=2); a successful Deploy takes median 35 min, p90 45 min (n=49
since 2026-11-29) and 27 % of Deploys failed (20 of 73); on 2026-12-01/02 releases were blocked ≈3 h by other
sessions' failures. Not measured: how long a repaired mechanism takes to show its effect on production (no sample);
the F-09/F-10/F-14 repair durations (not started).

- **Release 04 repairs reach production:** the first estimate (expected 2026-12-02 00:00 EST) was **missed**: a second
  evaluator round returned consequential defects (fixed in 5f4eaa5) and two other sessions' date-bomb failures blocked
  every Deploy. Re-estimate from the same measurements: earliest = now + one release-wait + one Deploy (≈ 35 min),
  expected ≈ now + 1 h 15 min (one failed or superseded Deploy), conservative ≈ now + 3 h (another session's blocking
  failure, as measured on 2026-12-01/02). Dependencies: the impacted run on the merged branch; the release lane.
- **"Operates reliably under its objective":** not forecastable. Missing measurements: the effect of each repair on
  production (a funnel pass under the repaired code per goal, and planning recording handoff decisions), and the
  F-09/F-10/F-14 repairs. Smallest calibration: after release, two passes on three unlike goals (the $10,000 goal, the
  starter goal, one persona goal) and one planning continuation each, read through Admin `research report` and
  `research enforce`.
- **Next checkpoint:** the first production funnel pass after the release-04 Deploy.
