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

## GB2 — opportunities (discovery, investigation, verification, quantification, prioritization, combination)

Per goal, over the plan's `allocation`, `unmodelled`, `planSet` and `forecast.construction`:

| code | defect |
|---|---|
| O1 | discovery: the openings are near-duplicates of one offering, or come from one industry/geography/mechanism when the goal allows others |
| O2 | investigation/verification: an opening counted on a claim with no published source, or with an ASSUMED/CONTESTED input presented as a fact |
| O3 | quantification: a price that is a total, award or market size; a volume that is a census; cost ≥ price on a counted opening |
| O4 | prioritization: the leading or chosen opening is weaker on its own evidence than one ranked below it, or is one the allocator excluded |
| O5 | combination: a combination that double-counts one buyer, includes an excluded or loss-making leg, or shares a failure the plan does not state |

Verdict per goal: **ACCEPT** (no O1–O5 defect in what the plan counts) or **REJECT** (each defect with code, cited
field, mechanism).

## Output

One JSON object per goal: `{ goalId, readAt, gb1: { verdict, defects: [{code, field, evidence, mechanism, layer, consequenceOf}] }, gb2: { verdict, defects: [...] } }`,
then a table grouping all defects by mechanism with counts. No percentages beyond k/n.

`layer` is the **first** functional layer whose output is wrong (`LAYER-MAP.md`):
- GB1: L1 objective and constraint comprehension, L2 world understanding and evidence, L3 strategy construction,
  L4 quantitative reasoning, L5 executable decomposition, L6 whole-plan validation.
- GB2: G1 discovery, G2 investigation, G3 verification, G4 quantification, G5 prioritization, G6 combination.

A defect that only inherits an upstream error is still listed and still decides the verdict exactly as above (any
critical defect makes the plan DEFECTIVE or the goal REJECT); it names that upstream defect in `consequenceOf`, and only
the per-layer and per-mechanism origin counts skip it.
End with a table that gives, per layer, the goals in which a defect originates (k/n over the goals that exercise it).
