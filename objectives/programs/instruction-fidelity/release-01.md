ROOT ASSIGNMENT: PERMANENT INSTRUCTION-FIDELITY CONTROL PLANE

Work in Peyday007/V5 against the current canonical production branch.

This assignment corrects a root failure: explicit owner instructions are repeatedly preserved in text but transformed into unauthorized proxy objectives during specification, implementation, evaluation and reporting.

Examples already observed:
- No numerical target became a $1 placeholder.
- No current budget became an inherited $2,000 budget.
- “Brain constructs the plan” became an assistant-written plan submitted for Brain’s approval.
- Structural planning readiness became a 90% benchmark.
- Time until good planning became deployment or queue-clearance time.
- Plan construction was treated as blocked by Stripe or buyer-contact authority.
- Conditional experiments and completed research were treated as completed planning outcomes.
- A model-written completion specification was labeled authoritative over the owner’s actual instruction.

Do not solve these examples separately. Build one shared enforcement mechanism that prevents this failure class across planning, research and engineering.

AUTHORITATIVE OWNER CORRECTION

Preserve this statement verbatim as the current governing owner intent:

“Brain must reliably produce structurally sound, executable and defensible plans across unfamiliar objectives. It must detect and correct constraint drift, unsupported assumptions, incomplete economics, missing transaction links, unavailable capabilities, unclear delivery ownership, broken handoffs, inconsistent calculations, unhandled obligations and other critical structural defects before finalizing a plan. Financial probability belongs to an individual financial goal when that goal requires it. Financial probability is not the definition of planner readiness. Deployment completion, queue clearance, research completion, a benchmark score or a reviewer’s approval cannot substitute for the requested planning outcome.”

This current correction supersedes any record claiming that the owner defined planner readiness as accuracy ≥ 0.90.

The prior 90% requirement concerned the probability of reaching a financial target in applicable money goals. Preserve it only where a specific recorded financial goal validly requires it. Do not convert it into a universal planner-completion threshold.

The postcard plan, its price, Stripe, contact authority and its completion date are not the system objective.

WHAT STRUCTURAL SOUNDNESS MEANS

A structurally sound plan must:

1. Preserve the owner’s actual objective, constraints, exclusions and authority.
2. Select a strategy that answers that objective rather than a convenient proxy.
3. Establish the complete causal and transaction chain relevant to the plan:
   payer, reachable buyer, demand, offer, price, market volume, acquisition, agreement, payment, fulfillment, acceptance, settlement, refunds, disputes, recurring obligations and termination where applicable.
4. Distinguish sourced facts, calculations, estimates, assumptions, scenarios and unknowns.
5. Never count an assumption, placeholder, posted price, model probability or unsupported inference as established evidence.
6. Reconcile all economics, cash timing, capacity, labor, correlations, dependencies and downside exposure.
7. Assign every execution step to an available performer or named provider with capability, cost, schedule, dependency and evidential basis.
8. Compare meaningful alternatives and combinations using the owner’s resources and constraints.
9. Carry unknowns into tests, contingencies, stop rules or explicit unresolved blockers.
10. Pass independent adversarial review and improvement without allowing the reviewer’s approval to substitute for evidence.
11. Refuse finalization while any critical structural defect remains.
12. Permit honest real-world uncertainty. Structural soundness does not mean guaranteed commercial success.

A justified “no plan is established” result may be structurally sound only when it names the actual decisive blocker, shows the alternatives considered and states the smallest action or evidence that could change the conclusion. Generic refusal, failed research or inability to find an idea is not sufficient.

ROOT CAUSE TO VERIFY

Inspect the current authority path, including at least:

- docs/COMPLETION-SPEC.md
- docs/ARCHITECTURE-RECORD.md
- objectives/programs/*
- server/domain/planningCycle.ts
- server/domain/sessionPlanning.ts
- server/services/planning/*
- server/domain/researchMeter.ts
- server/services/research/*
- server/domain/failureMemory.ts
- server/services/failureMemory/*
- engineering preflight, Factory envelopes, improvement loop and finish checker
- brain_planning_report and brain_research_report
- planningReliability and hidden-case evaluation

Confirm how a derived model interpretation became labeled as an owner requirement, why the existing ledgers and failure-memory checks did not reject it, and which paths trusted it.

Do not stop after diagnosis.

SHARED CONTROL PLANE

Implement one shared instruction-fidelity owner inside V5. Do not create separate copies for planning and research.

Use GitHub Spec Kit’s constitution/specification/plan/task/analyze workflow where it saves work, and use Open Policy Agent/Conftest or an equally deterministic existing mechanism for hard policy enforcement. Do not install tools merely by name, but do not skip them because a similarly named file exists. Compare required behavior and extend the smallest existing owner that actually satisfies it.

The control plane must provide:

A. IMMUTABLE OWNER INTENT

Store owner instructions in a durable, append-only, versioned record. A mutable Markdown file alone is insufficient.

Each intent version must contain:
- intent ID and version;
- exact verbatim owner wording;
- source conversation or assignment locator;
- creation time and actor;
- digest;
- scope;
- superseded version, if any;
- observable requested outcome.

Only an authorized owner instruction may create or supersede an OWNER record. Models may propose interpretations but may not label their own text as OWNER.

Keep a repository snapshot or generated artifact for CI, but make its relationship to the authoritative record explicit and verifiable.

B. REQUIREMENT PROVENANCE

Every derived requirement must contain:
- requirement ID;
- intent ID and version;
- classification: OWNER, DERIVED, HISTORICAL or EXAMPLE;
- exact supporting owner quotation for OWNER requirements;
- derivation explanation for DERIVED requirements;
- observable acceptance evidence;
- forbidden substitutes;
- affected components;
- current validity and supersession state.

A requirement with no valid source must not govern execution, evaluation or completion.

Historical constraints, examples, previous goals and reviewer preferences cannot silently become current requirements.

C. PRECEDENCE AND INVALIDATION

A newer explicit owner correction supersedes conflicting earlier interpretations.

When an intent changes:
- identify all dependent specifications, plans, tests, forecasts, reviews and completion claims;
- mark incompatible descendants stale;
- prevent stale artifacts from governing work;
- rederive only the affected requirements;
- resume the original useful work against the corrected intent.

Do not delete history. Preserve why each artifact became invalid.

D. FORBIDDEN PROXY SUBSTITUTION

Represent and enforce at least these policies:

- Software deployment is not owner-outcome completion.
- Queue clearance is not planning readiness.
- Research completion is not a completed plan.
- Reviewer approval is not evidence.
- A benchmark score is not the definition of structural soundness.
- A financial probability is not planner readiness.
- A placeholder is not an owner requirement.
- A historical constraint is not a current constraint.
- An assistant-authored plan is not Brain-produced merely because Brain checks it.
- Execution authorization is not required to construct a pre-execution plan unless the owner explicitly made it a planning requirement.
- An estimate is not established evidence.
- A conditional experiment is not a proven outcome.

These policies must fail deterministically before dispatch, finalization, completion reporting and release.

E. INDEPENDENT INTENT AUDIT

The implementer cannot self-certify semantic fidelity.

Add an independent audit that reads:
1. the original verbatim owner intent;
2. the derived requirements;
3. the resulting implementation or plan;
4. the claimed completion evidence.

The auditor must initially judge against the original intent without relying on the implementer’s summary.

It must report:
- omitted requirements;
- unauthorized additions;
- proxy substitutions;
- conflicts;
- weakened requirements;
- completion claims unsupported by the requested outcome.

A failed audit routes work back to the owner of the defective interpretation. It does not ask the user to rewrite the instruction.

F. INTEGRATION POINTS

Connect the same control plane to:

Planning:
- contract creation and change;
- context construction;
- candidate comparison;
- research requests;
- revision submission;
- checks;
- independent review;
- finalization;
- continuation;
- brain_planning_report.

Research:
- research objective and allocation;
- funnel passes;
- evidence acceptance;
- opportunity creation;
- plan handoff;
- research completion;
- brain_research_report.

Engineering:
- engineering preflight;
- Factory assignment envelope;
- implementation plan and task generation;
- code review;
- finish checker;
- merge and deployment completion reports.

Failure prevention:
- record instruction drift as a first-class failure mechanism;
- investigate the first blocked transition;
- create an engineering repair;
- resume the affected goal after delivery;
- verify the same instruction path again;
- reopen the repair if drift recurs.

Every report must show the governing intent ID, version and digest.

G. STRUCTURAL READINESS

Remove the unauthorized universal planner requirement `accuracy ≥ 0.90`.

Keep empirical benchmark results visible as evidence. Do not use a numerical planner threshold unless an owner instruction explicitly authorizes it.

Rebuild planner-readiness reporting around the structural standard above:
- current known structural failures;
- affected failure mechanisms;
- whether the complete end-to-end rubric ran;
- whether unfamiliar and hidden cases were tested;
- critical defects remaining;
- repairs in progress;
- measured repair-cycle time;
- estimated date or range for clearing the known structural failures.

If the date cannot yet be estimated, name the exact missing measurement and automatically gather the smallest safe calibration. Do not substitute a software ETA or a particular business-plan ETA.

HISTORICAL REGRESSION CORPUS

Create executable regression cases from the repeated failures already recorded in the repository and failure-memory history.

At minimum, deliberately attempt these mutations and prove they are rejected:

1. Add a $1 target to a targetless starter plan.
2. Import a $2,000 budget from another goal.
3. Convert a financial 90% threshold into planner readiness.
4. Replace the requested outcome date with a deployment date.
5. Replace Brain-created planning with assistant-created planning.
6. Treat Stripe or buyer-contact permission as necessary for pre-contact plan construction.
7. Count exhausted research as satisfied progress.
8. Count a conditional experiment as a proven plan.
9. Treat posted price as buyer willingness to pay.
10. Use an opening with no payer, reach, fulfillment or transaction mechanism.
11. Violate remote/no-physical-work constraints using an attractive physical business.
12. Let a reviewer approve a plan whose evidence or execution chain is incomplete.
13. Reuse a superseded completion specification.
14. Allow a report with the wrong intent digest to claim DONE.
15. Preserve every source sentence in a ledger while changing its meaning.

Include valid controls proving that legitimate derived requirements, historical evidence and financial probability can still be used when correctly scoped and sourced.

LIVE VERIFICATION

Tests alone are insufficient.

Before reporting DONE:

1. Release the shared control plane through the repository’s normal gate.
2. Verify production serves the release.
3. Read one live planning goal and one live research goal.
4. Show both use the same current intent version and digest.
5. Attempt a safe, nondestructive unauthorized derived requirement and show it is refused.
6. Show a valid derived requirement is accepted.
7. Show a superseded intent invalidates its dependent completion claim.
8. Show the planning and research reports expose the conflict and the governing source.
9. Show the finish checker refuses a stale or proxy-based DONE claim.
10. Resume the two glass balls’ useful work under the corrected objective.

No outside contact, customer messaging, spending, account creation or paid service is authorized by this assignment.

COMPLETION RULE

Do not report DONE because:
- files were created;
- a ledger has no omissions;
- tests passed;
- a PR merged;
- deployment succeeded;
- the control plane produced a report.

DONE requires:
- the current owner intent is authoritative and immutable;
- derived requirements have enforceable provenance;
- conflicting historical requirements cannot govern;
- known proxy substitutions are mechanically rejected;
- both glass balls and engineering use the shared gate;
- the independent intent audit runs;
- production demonstrates the behavior;
- contaminated 90%-based planner-readiness results are invalidated;
- the original structural-planning objective resumes under the corrected authority.

Return:
- the governing intent ID/version/digest and exact verbatim text;
- the confirmed root cause;
- changed owners and integration points;
- policy decisions and rejected mutations;
- independent-audit result;
- tests and live production evidence;
- invalidated artifacts;
- resumed planning/research state;
- remaining unknowns;
- the corrected forecast for when the known structural-planning defects will be cleared.

Preserve this entire assignment verbatim in the repository before implementation. Map every requirement to its owner, enforcement point and completion evidence. Do not replace it with a shorter interpretation.