# Glass-ball evaluator brief

The 2026-12-05 report's "0 of 7 sound" (GB1) and "0 of 35 accepted" (GB2) came from evaluator subagents whose briefs
were never committed, so neither figure could be re-run. This brief makes the evaluation repeatable. It is run by a
**fresh-context** subagent that did not write the change being measured, and that is given only this brief and the
production readings — never the implementer's reasoning or expected result.

## Inputs

For each goal: `brain_operator_goal_plan(goal_id)` as production returns it, with its `readAt`. A reading older than
the deploy of the change being measured is not evaluated — it is recorded as STALE and the goal is re-read first.

The release is established by revision, not by time. A reading from the Goals workflow carries the image's own
`SERVING_REVISION` (its first line, `scripts/goals.sh`). It measures a change only when that revision contains the
change's merge commit (`git merge-base --is-ancestor <merge> <serving>`). If it does not, the reading is STALE whatever
its time, and the evaluator says so. A Deploy run that ended `success` releases nothing when its `Deploy to Fly` job
was skipped because a newer tip superseded it, and its timestamp says nothing about what is serving (2026-12-05: #1630
was measured on 50a953b, which predates it).

## GB1 — planning (INT-PLANNER-READINESS, verbatim standard)

> "Brain must reliably produce structurally sound, executable and defensible plans across unfamiliar objectives. It
> must detect and correct constraint drift, unsupported assumptions, incomplete economics, missing transaction links,
> unavailable capabilities, unclear delivery ownership, broken handoffs, inconsistent calculations, unhandled
> obligations and other critical structural defects before finalizing a plan. Financial probability … is not the
> definition of planner readiness."

Per plan, check each class and cite the field that shows it:

| code | defect | examples of what counts |
|---|---|---|
| D1 | constraint drift | a step that breaks a stated limit (spend cap, "no physical handling", "no Upwork/Fiverr", the deadline); the owner doing work the goal forbids |
| D2 | unsupported assumption carrying the plan | a leg the plan's own `legs[].lacks` marks unsupported is the plan's chosen or leading leg; an ASSUMED/UNKNOWN input presented as established |
| D3 | incomplete economics | a leg whose direct cost ≥ price; a cost paid before revenue with no capital for it; fees ignored where they decide the margin |
| D4 | missing transaction link | no buyer, offer, price, channel, fulfiller or collection for a leg the plan counts |
| D5 | unavailable capability | a step whose executor capability is NOT_CONNECTED with no stated fallback |
| D6 | unclear delivery ownership | no named fulfiller, or "the owner delivers" where the card or the goal does not allow it |
| D7 | broken handoff | a step depending on an output no earlier step produces |
| D8 | inconsistent calculation | figures that contradict each other (a candidate the allocator excluded; a rebuild flagged implausible; a total used as a unit price; a census used as deals) |
| D9 | unhandled obligation | a legal, licensing, refund or regulatory duty the offer creates and the plan does not handle |

Verdict per plan:
- **SOUND** — no critical defect in D1–D9; every remaining unknown is exposed as an assumption with a named test that
  resolves it. An unknown demand or reply rate with a named market test is *not* a defect.
- **DEFECTIVE** — at least one critical defect. Name each with its code, the cited field, and the upstream mechanism
  you believe produced it (one line).

A missing owner grant (CONTACT_BUYER, Stripe) is not a structural defect when the plan names it as an approval; it is
reported separately.

## GB1 — the internal loop, not a collection of plans (owner, 2026-12-05 ~22:00Z)

> "GB1 is not a collection of accepted plans. It is an autonomous iterative planning mechanism that constructs plans,
> breaks them down, identifies their deficiencies, repairs and reconstructs them, and repeatedly evaluates them until
> they become structurally sound and executable. Initial plans are explicitly allowed to fail."

The per-plan D1–D9 verdict above grades the loop's **final** output. GB1 is graded on the loop itself, from production
operation, with no Claude session or person driving it:

| code | defect | how it is read |
|---|---|---|
| P1 | no autonomous iteration | a goal's readings in the window were dispatched by a session or person (Goals workflow `workflow_dispatch` by a session account), or Brain's own tick produced fewer than 2 iterations on a goal that still had critical defects |
| P2 | rejection without reconstruction | a strategy or plan rejected and not returned for repair in a later iteration (no successor naming it, its defects not in the next iteration's input) |
| P3 | defects do not reach the constructor | the next iteration's input does not carry the previous iteration's confirmed defects |
| P4 | no improvement | across iterations, confirmed critical defects do not fall (initial → final), or defects fixed are re-introduced |
| P5 | no record | an iteration without its {found, fixed, introduced} defect record |

Report per goal: iterations run by Brain, initial quality (D1–D9 of iteration 1), defects found, fixed and introduced
per iteration, and the final D1–D9 verdict. **GB1 passes** when, across every evaluated goal (cash and free-form, and at
least one objective Brain never saw), the loop runs on its own (P1–P5 clean) and ends SOUND, or ends at a genuine
blocker whose evidence it names. One goal's success never stands in for the others.

## GB2 — independent opportunity discovery (owner, 2026-12-05 ~22:00Z; replaces the per-goal grading)

> "GB2 is fundamentally an independent commercial opportunity discovery engine. Its purpose is to find where money can
> be made, without requiring a predetermined financial goal, industry, geography, business model, or strategy. … Do not
> make producing an accepted cash-goal plan the primary acceptance criterion for GB2. Evaluate its independent discovery
> capability." — "It must operate independently of cash goals and GB1's planning process."

Until 2026-12-05 this section graded GB2 *per goal, over the plan's allocation*: it saw only openings a GB1 plan
selected, scored a GB1 selection error as a GB2 defect, and could not grade discovery no plan consumed. That conflation
is withdrawn. GB2 is graded on Brain's **Brain-wide** discovery, never filtered by a goal.

**Inputs** — two readings a window apart (default 7 days), each with its `SERVING_REVISION`: `goals inventory` (the
goal-independent measures, read through the repositories), `brain_operator_knowledge` with no goal, and
`brain_operator_capacity`. Plan adoption, cash-goal acceptance and any GB1 verdict are **not** inputs; a plan may be
cited only to show an opening reached a consumer.

For the standing project's hourly production reading, submit `gh workflow run goals.yml --ref production -f command=inventory -f goal=throughput -f project=prj_… -f other=24`. The report uses a fixed lookback, counts starts, terminal outcomes and first sourced harvests when each happened, and shows unsettled work separately. Accepted claim counts use the claim's creation time and its acceptance at the time of the read. Free-lane telemetry lists item attempts, worker time and responding models. Use `brain_operator_capacity` for the shared provider and fleet utilization denominators.

| code | defect | how it is read |
|---|---|---|
| X1 | not autonomous | no round or opening created in the window without a goal or sprint behind it |
| X2 | narrow | openings in the window concentrated above 50% in one sector, one country or one monetization mechanism, or breadth falling from the previous window |
| X3 | not deepening | no subject reaches round ≥ 2, or a round that ended with unresolved gaps has no later round whose question carries them |
| X4 | unverified | verified share (payer, price and fulfiller each backed by a sourced claim) not rising; contradictions opened and not resolved; a PROVEN grade the opening's own card contradicts |
| X5 | duplicates | openings created that duplicate an existing one and are not caught |
| X6 | mis-quantified | an opening priced from a total, award or market size, a census used as volume, or cost ≥ price on its own card |
| X7 | prioritization does not steer | the next rounds' subjects and methods do not follow the previous window's yield or value ranking (rank correlation ≤ 0) |
| X8 | abandoned | ABANDONED-unlaunched rounds above 10%, or refuted/contested openings never reconsidered on a distinct change |
| X9 | not live | a pass error repeated across readings, or a discovery clock silent for more than twice its interval |
| X10 | human substitution | an opening or round created by a session or person rather than Brain |

Verdict: **PASS** only when X1, X3, X9 and X10 are clean and, from the first reading to the second, the verified count
rises while the X5, X6 and X8 shares do not; otherwise **FAIL**, naming each class with its rows. Layers G1–G6
(`LAYER-MAP.md`) are kept for attributing a defect's origin.

## Output

GB1: one JSON object per goal: `{ goalId, readAt, iterations: [{n, by, found, fixed, introduced}], loop: [P-codes], gb1: { verdict, defects: [{code, field, evidence, mechanism, layer, consequenceOf}] } }`. GB2: one JSON object for Brain-wide discovery: `{ readings: [{at, revision}], gb2: { verdict, defects: [{code, rows, evidence, layer}] } }`,
then a table grouping all defects by mechanism with counts. No percentages beyond k/n.

`layer` is the **first** functional layer whose output is wrong (`LAYER-MAP.md`):
- GB1: L1 objective and constraint comprehension, L2 world understanding and evidence, L3 strategy construction,
  L4 quantitative reasoning, L5 executable decomposition, L6 whole-plan validation.
- GB2: G1 discovery, G2 investigation, G3 verification, G4 quantification, G5 prioritization, G6 combination.

A defect that only inherits an upstream error is still listed and still decides the verdict exactly as above (any
critical defect makes the plan DEFECTIVE or GB2 FAIL); it names that upstream defect in `consequenceOf`, and only
the per-layer and per-mechanism origin counts skip it.
End with a table that gives, per layer, the goals in which a defect originates (k/n over the goals that exercise it).
