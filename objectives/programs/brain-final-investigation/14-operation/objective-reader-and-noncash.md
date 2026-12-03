# The objective reader, the MRR reading, and whether a non-cash objective reaches the planner

Code cited at base `7d4cbdf20` unless a line says "after f1b11dcd7" (the fix in this file's branch).
Inputs: the fi1203 held-out create output, `14-operation/fi1203-create-output.txt`.

## 1. The objective reader

- FACT — the one writer of a goal from words is `createGoal`, `server/services/goals/decide.ts:93`. It calls
  `readObjective` (`server/services/industry/construction/intent.ts:1026`) at `decide.ts:113`, and asks a model for a
  second reading only where the reader left a gap (`assistReason`, `decide.ts:117`; `objectiveAssist.ts:41`).
  `kind` is `CASH` exactly when an amount token was placed (`intent.ts:917` at base, `:924` after f1b11dcd7);
  only `CASH` produces a target (`decide.ts:126`). Everything else becomes a `LONG_TERM` goal with no target
  (`decide.ts:160`).
- FACT — `russellAuthority.ts:124 createGoal` is a different function (a research grant row), not the reader.

### The MRR "misread" is not a misread of revenue

- FACT — running `readObjective` on the newsletter objective at `7d4cbdf20` returns
  `kind CASH, amount 1000, metric SETTLED_CASH, recurring MONTHLY, windowDays 90, unread []`. The recurring cadence
  is read by `intent.ts:831` ("in monthly recurring revenue"), pinned by `tests/objectiveScope.test.ts:28`.
- FACT — `createGoal` carries it: `decide.ts:177` sets `recurring`, the outcome becomes "a monthly recurring
  run-rate of at least …" (`decide.ts:72-76`), the `GOAL_TARGET_SET` event says "a month". `goalScope` re-reads it
  from the intent on every read (`target.ts:116-120`), and `readTarget` then counts only the trailing 30 days
  (`target.ts:200-201`) and labels the metric a run-rate (`target.ts:221`). The route proposer reads it
  (`routeProposal.ts:1737`). Pinned end-to-end by `tests/objectiveScope.test.ts` "a recurring goal from words".
- FACT — the evaluation's `read …` line (`scripts/planningEval.ts:111` at base) printed kind, amount, deadline,
  capital and hours only — never `recurring`, `metric` or `hoursPerWeek`. "CASH 1000 USD" in the output is that
  omission, not the reading.
- INFERENCE — the FACT stated in the assignment ("MRR level misread as one-off cash total") was drawn from the
  truncated print line. The goal model *does* support a recurring term (`recurring: 'MONTHLY'`, run-rate target),
  and the reader used it.

### The real misread in the same objective: weekly hours read as a window total

- FACT — "with at most 5 hours of owner time per week" was read `hoursCeiling 5, hoursPerWeek null`: five hours in
  total over 90 days, not five a week (≈64). Cause: the limit pattern `at most N hours` refused to fire only when at
  most ONE word sat between "of" and the period (`(?:of\s+\w+\s+)?`, `intent.ts:666-667,720` at base); "of owner
  time per week" has two, so the "at most 5 hours" pattern took it as a total, and the rate pattern never saw it.
  This tightens the owner's limit roughly 13-fold — a wrong reading (invariant 39), not an unread one.
- FACT — fix, commit `f1b11dcd7`: one shared `OF_WHOSE` fragment allowing 1-3 words (`intent.ts:670` after the fix)
  used by both limit patterns and the rate pattern. The newsletter objective now reads `hoursPerWeek 5,
  hoursCeiling 64`. Test `tests/objectiveScope.test.ts:31` fails without the fix (verified by reverting
  `intent.ts`: received `hoursCeiling 5, hoursPerWeek null`) and passes with it. `npm run typecheck` clean;
  `npm run test:impacted` 14 files, 302 tests passed.
- FACT — the same commit makes the evaluation's read line print `(N/week)`, `recurring=` and `metric=`
  (`scripts/planningEval.ts:111`), so the next run cannot mistake a run-rate for a total.

### Net profit vs revenue

- FACT — distinguished. `cashMetricOf` (`intent.ts:97-100`) returns `CONTRIBUTION` for "profit / net / netting /
  contribution" or "keep … after costs"; the Portugal→Germany objective reads `metric CONTRIBUTION`. `CONTRIBUTION`
  is payments − refunds − costs − unpaid commitments on the ledger (`target.ts` `METRIC_RULES`).

### The other held-out readings (no change made)

- FACT — cloud bill: `OTHER`, deadline 45 days, `"$9,000"` and `"$5,000"` unread with reason "a figure the reader
  could not place". Correct under invariant 39 (unread, not wrong).
- FACT — tax: `OTHER`, no deadline ("Before the next quarterly tax installment deadline" is not resolvable
  without a jurisdiction calendar), `"$50"` unread. Correct as unread.
- FACT — pottery: `OTHER`, 60 days, capital ≤ 4000. "From 6 to 25 paying monthly members" is not read at all by
  `readObjective` and is not listed in `unread` either (the reader lists money and deadline gaps, not counts).

## 2. After createGoal: CASH versus OTHER

There are two planners. FACT: `plan.ts` (`readGoalPlan`) "plans a cash target and nothing else"; a goal with no
target is planned by `goals/objectivePlan.ts` (G-1), `objectivePlan.ts:1-31`.

| Stage | CASH goal | OTHER goal | Gate (FACT) |
|---|---|---|---|
| Research sprint (Cash Mode, discovery grant, envelope) | yes, if a person set it | **no** | `russell/goalSprint.ts:66` `!goal.target → false` |
| Goal-priority research / bins / judging | yes | **no** | `goals/goalWork.ts:81-87` `LIVE_GOAL_IDS_SQL`, `LIVE_GOAL_PROJECT_IDS_SQL`: `target_metric IS NOT NULL` |
| Broad discovery (§124) | yes | **no** | `knowledge/discovery.ts:119-120` (`readTarget` null → skipped), `:360` "no target, time or money left", `:643-644` |
| Main planner `readGoalPlan` | yes | **returns null** | `plan.ts:2554-2555` `readTarget` null → `return null`; `target.ts:194` `!goal.target → null` |
| Objective planner `planObjective` | no (returns null) | **yes** | `objectivePlan.ts:632` `goal.target → null`; tick `advanceObjectivePlans` `:770-785` selects `target_metric IS NULL` |
| — model required | — | lane model | `objectivePlan.ts:447-451` (`BRAIN_CHEAP_LLM_URL` or RunPod; `BRAIN_REASONING_MODEL=off` disables); none → `DEGRADED` / skipped `:646`, `:770` |
| — runs when | goal tick | after the cash pass, not when throttled | `russell/loop.ts:4170-4175` (skipped whenever `maxReads` is set, i.e. under SHEDDING) |
| Plan-ready gate / owner notice | yes | **no** | `goals/planReady.ts:180-189` reads `readGoalPlan` only → `NO_READING` |
| Planning session (`brain_planning_run_brain`) | real planner | "starter reading", money planner skipped | `planning/sessionPlanning.ts:898-902` |
| Operator plan summary | stored cash reading | falls back to objective reading | `operator/actions.ts:136-140` |
| Planning evaluation `read` | `readGoalPlan` | **null** — the objective reading is never read | `scripts/planningEval.ts:178` |

- FACT — the objective planner's own path: interpret (code, `interpretObjective` `objectivePlan.ts:93-140`) →
  ≥4 strategies from the lane model → adversarial critique → one revision → code decides `PLAN_READY` /
  `NEEDS_EVIDENCE` / `NOT_SUPPORTED` (`decideObjective` `:374-433`). It stores `goal_objective_readings` and changes
  no other row; its `NEEDS_EVIDENCE` questions are not dispatched as research anywhere (no caller of the reading's
  questions outside the reading itself; research entry is target-gated as above).
- FACT — evidence it sees: only §92 construction, and only when an industry is read (`constructionFor`,
  `objectivePlan.ts:565-566`). No research, no discovery, no openings.
- FACT — it cannot reach `PLAN_READY` without a success measure (`objectivePlan.ts:430-433`). `createGoal` writes no
  `outcome` for an OTHER goal (`decide.ts:178,188-189`: `outcome` is undefined without a target), so the measure comes only
  from a rate (`below|above … N%`) or a quantity verb (`open|launch|reach … N <noun>`) regex (`objectivePlan.ts:108-129`).

### Answer

- INFERENCE (from the table) — **Yes, but only to the second, thin planner.** A non-cash objective cannot reach
  Brain's main planning chain (`readGoalPlan`, research sprint, discovery, goal-priority research, plan-ready
  review, the evaluation harness). It reaches `objectivePlan.ts`, and only when a lane model is configured and the
  pass is not throttled; that planner plans from the words alone, never gets research for its questions, and is
  never judged by plan-ready or measured by the evaluation.
- UNKNOWN — whether production has a lane model configured and whether `goal_objective_readings` holds rows for
  the fi1203 OTHER goals (production was not queried, by instruction).

### Interpretation errors the objective planner would plan on (FACT, `interpretObjective` at `7d4cbdf20`)

- Cloud bill: constraint `budget: spend at most $9,000` (the *current bill* read as a spend ceiling) and success
  measure `the measured rate is below 99.9%` — the inverse of "without letting uptime fall below 99.9%". Industry
  `three-person saas`. Both are wrong readings, not unread ones (invariant 39). Not fixed here (out of scope).
- Pottery: no success measure ("from 6 to 25 paying monthly members" matches neither regex) → a question; no
  quantity constraint.
- Tax: no constraints, no success measure; "$50 a month" lost.

### Smallest change to let a non-cash objective reach planning (estimate)

- INFERENCE — making `readGoalPlan` plan a non-cash goal is not small: every stage after `readTarget` is money
  (ledger metric, remaining cents, acceptance by probability of reach, feasibility, capital). Do not do that.
- INFERENCE — the smallest path extends the existing owner (`objectivePlan.ts`), in this order, each small:
  1. Measure it: `scripts/planningEval.ts` `read` falls back to `latestObjectiveReading` exactly as
     `operator/actions.ts:136-140` already does (~5 lines). Without this, no evaluation can see a non-cash plan.
  2. Give it a success measure: `createGoal` writes the objective's own end-state as `outcome` for an OTHER goal
     when the words state one ("to under $5,000", "to 25 paying members"), or leaves it absent (question) — one
     reader extension plus a `setTerms` field already written (`decide.ts:188`).
  3. Feed it evidence: let an objective reading's `NEEDS_EVIDENCE` questions enter goal research — widen
     `LIVE_GOAL_IDS_SQL`/`goalSprint.sprintCandidate` from `target_metric IS NOT NULL` to "has a target or a live
     objective reading" (two predicates, plus tests). This is the largest of the three and touches research
     priority, so it needs its own design check (§19 ownership, §52 grant).
  4. Plan-ready for objective readings: `notifyPlanReady` reads `latestObjectiveReading` when `readGoalPlan` is
     null and treats `PLAN_READY` as its acceptance.
  Steps 1-2 are hours; step 3 is the real work (days), because research authority today is a cash sprint.

## 3. Does the planner read the words or only the parsed terms?

- FACT — main planner: both. The terms come from the target row; the words are re-read on every reading by
  `goalScope` (`target.ts:116-125`: recurring, industry, weekly hours, figureless capital, stated capital),
  `goalObjective` → `interpretObjective` (`objective.ts:182-183`) and `ownerWords` for route proposals
  (`routeProposal.ts:1685-1690`). It never reads `reading.unread`.
- FACT — `unread` is stored only in the `WORKSTREAM_OPENED` event detail (`decide.ts:165-167`). For a CASH goal an
  unplaced money figure refuses creation (`decide.ts:136-139`), so the plan cannot silently lose a money limit; any
  other unread phrase (e.g. "not a deadline") is not seen by the plan.
- FACT — objective planner: passes the full words as `Objective:` to the model plus its own parsed constraints
  (`briefLines`, `objectivePlan.ts:485-494`). It too ignores `createGoal`'s `unread`; it re-parses with a different
  reader (`interpretIntent`/`interpretObjective`), so a figure `readObjective` correctly left unread ("$9,000") can
  reappear in the plan as a wrong constraint.
- INFERENCE — an unread term is visible to the plan only as raw words in a model prompt, never as a marked gap;
  and two readers of one objective disagree (`readObjective` vs `interpretObjective`), which is how the cloud-bill
  goal ends up with a $9,000 "budget" the creation-time reader declined to assert.
