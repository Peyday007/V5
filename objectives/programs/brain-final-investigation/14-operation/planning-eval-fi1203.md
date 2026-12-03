# Held-out end-to-end evaluation `fi1203` (planning + opportunity chains)

The five objectives are listed in `heldout-planning-set.json`. Its hash was fixed in `CLOCK.md` before dispatch.

- **Path:** Brain's own production path, `planning-eval.yml` → `scripts/planningEval.ts create`.
- **Run:** 47060460763, 07:44–07:45 UTC.
- **Raw output:** `fi1203-create-output.txt`.

## Stage 1: objective interpretation (FACT, from the output)

The first stage of the planning chain is the governing objective being read correctly. The deterministic reader is `createGoal`.

| case | owner's words (key terms) | Brain's reading | verdict |
|---|---|---|---|
| pottery | 6 → 25 paying members within 60 days, ≤ $4,000 acquisition spend | OTHER; by 2027-02-01; capital ≤ 4000 | Deadline and cap correct. The member target is kept only as words, not as a term. |
| saascost | bill $9,000 → under $5,000/month within 45 days; uptime ≥ 99.9 % | OTHER; by 2027-01-17; **"$9,000" and "$5,000" unread** | The deadline is read. The target and the constraint are not. |
| ptde | $2,500 net profit within 21 days; ≤ $1,500 capital | CASH 2500 USD by 2026-12-24; capital ≤ 1500 | Correct. Whether "net profit" is distinguished from revenue is UNKNOWN. |
| ontbooks | compliant process before the next quarterly installment; < $50/month | OTHER; **no deadline; "$50" unread** | The relative deadline and the cost cap are lost. |
| waternews | **$1,000 monthly recurring revenue** within 90 days; ≤ 5 h/week | CASH 1000 USD by 2027-03-03; hours ≤ 5 | **Corrected 08:2x.** The goal *does* hold `recurring: MONTHLY` (`intent.ts:831`). The evaluation printout omitted it (`planningEval.ts:111`). The real misread is **hours: 5 h/week read as 5 h in total** (`intent.ts:670`), fixed in `65e97eef3`. |

- **Production identity:** the run printed `SERVING_REVISION b2cec43df7c3…`. This **resolves** the initialization UNKNOWN: production served the canonical tip at 07:45.

**INFERENCE.** Three of the five objectives had (corrected 12:3xZ; was "Two") a quantitative term misread or dropped (saascost targets; ontbooks deadline and cap; waternews hours limit) by deterministic code before any model reasoned about them. This is a stage-1 instruction-fidelity failure, category A/F, not a reasoning failure.
- The reader appears to understand cash targets only, which matches its design comment: "A cash objective gets its due date and its target on the project's ledger; any other objective becomes a goal with its words as the intent".
- Whether non-cash goals receive any research sprint or plan is read at the 3 h and 6 h points below.

## Readings
(appended at each read)

### Reading 1: 11:16Z, 3 h 31 min after creation (planning-eval run 47093868452; raw output `fi1203-read-1116Z.txt`)

**Production identity:** `SERVING_REVISION 6c673655ab22…`. This includes the operation's fixes F1–F6.
- Note: the earlier read dispatch (47089133044, 10:44Z) was killed by the 11:09Z deploy. The eval runs as a detached process on the Fly machine, and replacing the machine killed it. The workflow would have polled a missing log for 85 min. It was cancelled and re-dispatched, so the deploy cost about 30 minutes of measurement.

| case | kind (reader) | activity in 3.5 h | plan | technical vs reasoning |
|---|---|---|---|---|
| pottery | OTHER | **none.** Events: `GOAL_TERMS_SET` and `WORKSTREAM_OPENED` only. 0 ideas, 0 research, 0 openings. | **none** | **Technical/architectural (M5).** A non-cash goal is never routed to research or planning. No model was asked. |
| saascost | OTHER | **none** (same two events) | **none** | Same, M5. |
| ontbooks | OTHER | **none** (same two events) | **none** | Same, M5. |
| ptde | CASH | Events in order: discovery pass 07:57 (24 branches, 121 buyer populations, **0 sourced candidates**); research sprint 08:05; routes 08:07 (0 named, 5 rejected by the critique); plan read 08:27 (12 constructed estimates, best reaches the target in 46.1 % of worlds); decision 08:35 NEEDS_EVIDENCE; routes 09:05 (1 named, 4 rejected); funnel 09:09 (1 advanced, 0 to planning). Now: 1 opening (eBay cork stoppers, DISCOVERED, price null), 5 in research, 15 ideas. | **none.** NEEDS_EVIDENCE: "No live opportunity is far enough along to model". The only step is "Establish an offer and a price". | Chain running, slowly. The binding stage is research → qualified opening. Reasoning quality is visible in one place: routes were rejected by the critique (9 of 10, summed over two route passes (5 of 5, then 4 of 5)). The single opening is plausible but thin, and every fact on it is a model RECOMMENDATION. |
| waternews | CASH | Routes 08:07 (5 named); plan read 08:33 (no opening far enough along); decision 08:35; funnel 09:10 (5 advanced, 5 questions raised, 0 to planning). Now: 5 openings, all DISCOVERED with price null, research 0. | **none**, NEEDS_EVIDENCE | Chain running. Its 5 raised questions have no research started in 2 h (`research: []`). This is the queue/DB stage (M3): `EVAL_CYCLE.last_error` = "passes: goals: did not settle within 300 s". Also, `EVAL_QUEUE` timed out on a statement. |

**Count against the decision standard (§75, A):** **0 of 5** objectives have a plan to grade at 3.5 h.
- No independent grading is possible. There is nothing to grade.
- 3 of 5 cannot produce one by construction (M5), so A's "≥ 3/5 sound plans" bar is unreachable in this window. That was fixed before this result, under the rule.

**Opportunity chain on held-out goals:**
- Discovery produced openings for both cash goals: 1 and 5.
- **None is qualified.** Every opening has a null price, and its facts are model recommendations, not sourced claims.
- **None reached planning.** Funnel passes report "0 handed to planning".

**F4 (weekly hours):** `waternews` still holds `hoursCeiling: 5` as a total. The goal was created at 07:45 by the old reader, and the fix changes new readings only. A fresh reading is in `## F4 read-back` below.

## F4 read-back (production, 11:20Z)

I created one throwaway goal, `fi1203v/hours` (planning-eval run 47094912190), from the identical waternews sentence and **retired it right away** (run 47095086572: "1 goal(s) cancelled").

Production `6c673655a` now reads that sentence as:

```
read CASH 1000 USD by 2027-03-03 hours<=64 (5/week) recurring=MONTHLY metric=SETTLED_CASH
```

At 07:45, before the fix, the same sentence read as `hours ≤ 5` in total.

**F4 is demonstrated on production.**
- 5 h/week over the 90-day window gives a 64-hour total. The weekly figure is kept.
- MRR is read as recurring monthly settled cash.

### Reading 2: 12:26Z, 4 h 41 min after creation (planning-eval run 47105345000 at script `07e821645`; raw `fi1203-read-1226Z.txt`)

**New in this reading.** `read` now also prints `objectivePlan`, the objective planner's latest `goal_objective_readings` row (#1573).
- Before #1573 the evaluation could not see a non-cash plan.
- So reading 1's "no plan" for pottery, saascost and ontbooks was **unverified, not established**. Corrected here.

| case | since reading 1 | objectivePlan | cash plan | state |
|---|---|---|---|---|
| pottery | 11:44 `PLANNING_CONTINUATION`: "1 session action(s), 0 question(s) sent to research"; "a planning session is constructing the first one". 11:47 `PLANNING_FORECAST`: "planner STRUCTURAL_DEFECTS_REMAIN; plan NOT_READY". | **null** | null | No plan |
| saascost | same pattern, 11:47 and 11:49 | **null** | null | No plan |
| ontbooks | same pattern, 11:49 and 11:52 | **null** | null | No plan |
| ptde | 11:56 `GOAL_CAPACITY_ALLOCATED` (1 bin to priority 8). Research 6 RESEARCHING (was 5). No funnel pass since 09:09. | n/a | NEEDS_EVIDENCE | No plan |
| waternews | **nothing since 09:10** | n/a | NEEDS_EVIDENCE | No plan |

**Why the objective planner wrote nothing (FACT, code).**
- `russell/loop.ts:4174`: `if (options.maxReads === undefined) await advanceObjectivePlans()`.
- The objective pass runs only when the tick is not read-limited, and the tick is read-limited under database pressure.
- `EVAL_CYCLE.last_error` again reports goal passes not settling, and `EVAL_QUEUE` timed out on a statement.
- So the planner meant for non-cash objectives **did not run in 4 h 41 min**.
- Whether a lane model is configured for it is UNKNOWN, because it never got as far as asking.

**Revision of the classification (12:3xZ).** The non-cash failure is not "no planner exists". It is two things:
1. The main chain is target-gated, and the reader sets a target only for money (architecture, M5).
2. The thin planner meant for these goals is optional work, shed under database pressure (M3).

Even when it runs, it gets no research: its questions are not dispatched (`../14-operation/objective-reader-and-noncash.md`). The corrective path recorded there is three small extensions of `objectivePlan.ts`, not a new planner.

**Count:** still **0 of 5** plans at 4 h 41 min.
