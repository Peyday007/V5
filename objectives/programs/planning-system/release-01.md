RUNPOD DEPLOYMENT AND WORKLOAD ROUTING

RunPod is the required execution environment for the self-hosted model and its planning, review, improvement and research workers.

Inspect existing RunPod resources and Brain connections first. Reuse suitable resources. Preserve Brain’s authoritative records and extend its current coordination mechanisms.

Prepare a reproducible deployment: container/configuration, persistent model and work storage, authenticated Brain connection, health checks, telemetry, checkpointing and restart recovery.

Use one shared GPU pool across compatible workloads. Do not allocate a separate GPU per reviewer or role.

Provisional hardware preference: one 48 GB A40 near its published $0.59/hour rate. Compare a 48 GB L40 near $0.82/hour if measurements justify it. These are preferences, not guaranteed prices or spending authorization.

Select the model, context size and concurrency through representative quality and throughput measurements. Record accepted work, repair overhead, latency, memory usage and total cost.

Route suitable routine inference to RunPod, deterministic work to CPU tools, and difficult reasoning or consequential escalations to subscription-authenticated Opus. Adjust routing using measured results.

Connect utilization, queueing, costs and useful throughput to the compute meter and completion forecast.

Support checkpointing and idle shutdown without losing work. Keep coordination and records available when GPU compute is stopped. Report retained-storage costs separately.

This section requires deployment preparation. Provisioning paid resources still requires an existing owner authorization covering the selected resources and spend.

Implement Brain’s complete planning, improvement, measurement and visibility cycle in Peyday007/V5.

This assignment concerns building the planning system. Do not substitute a business-plan document for implementing the system.

OUTCOME

Brain must take an owner’s objective through discovery, evidence gathering, candidate construction, calculation, execution verification, independent review, improvement, repair and rechecking.

It must continue useful, authorized work until it produces a supported, executable plan satisfying the objective, or establishes a genuine blocker with its evidence and required resolution.

The owner should not have to identify each defect, translate findings into tasks, manually advance stages, or repeatedly explain lessons already learned.

The system must provide inspectable progress, timing, resource usage, costs, bottlenecks, forecasts and improvement history.

PRESERVE THIS ASSIGNMENT BEFORE IMPLEMENTING

1. Read the repository’s current instructions and engineering policies.
2. Preserve this complete assignment verbatim in a version-controlled assignment document.
3. Create a requirements ledger covering every section below. Give requirements stable identifiers and links to their source passages.
4. Create a resumable work record containing the current revision, decisions, completed work, unresolved work, evidence locations and next actions.
5. Compare the ledger against the complete assignment to detect omissions before implementation.
6. Keep the root project instructions concise. Add pointers to the assignment and work records rather than copying everything into the root instructions.
7. After context compaction, interruption or a new session, reload the assignment and reconcile the work record before continuing.
8. Preserve the distinction between implemented functionality, documented intentions and behavior demonstrated by an actual run.

Do not depend on conversational memory or an acknowledgment that you “understand.” Demonstrate coverage through implementation and evidence.

OWNER CONSTRAINTS

- Use the existing Claude subscription path. Do not introduce a requirement for paid model API access.
- Use Opus for consequential reasoning and escalations. Minimize subscription consumption where Brain’s existing tools, deterministic calculations or a suitably verified self-hosted worker can perform the work effectively.
- Do not assume a self-hosted worker or RunPod instance is operational merely because it has been discussed.
- No purchases, customer outreach, charging, new accounts or paid compute provisioning are authorized by this assignment. Technical research and repository work are allowed.
- Do not invent a spending allowance, revenue target, deadline, prospect quota, iteration count or completion threshold.
- For a starter-plan request with no new revenue target, support that request directly. Do not insert a $1 placeholder target or import historical budgets.
- Preserve the original $10,000 business goal separately. It is not this system-building assignment’s revenue target.
- Follow applicable repository authorization and release policies. Do not create unnecessary owner approval steps.

FIRST: MAP AND REUSE THE EXISTING SYSTEM

Inspect the current canonical branch and identify the existing owners of:

- objectives, constraints and permissions;
- task queues, leases, dependencies, continuation and recovery;
- discovery, research and evidence storage;
- planning, quantitative inference and calculations;
- reviews, audits, improvement and repair;
- evaluation, regression tests and completion checks;
- telemetry, reporting and resource management;
- the repository-capable Claude connection.

The repository already documents engineering preflight, duplicate-mechanism checks, objective restoration and completion controls. Inspect their actual implementation and behavior before adding replacements.

For each requirement, record whether the existing capability is sufficient, needs extension, is broken, or is absent.

Use the smallest defensible changes. Do not build parallel schedulers, databases, evaluators or coordinators when an existing owner can be extended.

REUSABLE COMPONENTS

Evaluate these researched candidates against actual gaps:

- PrefectHQ/prefect: workflow scheduling, dependencies, branching, retries and execution tracking.
- promptfoo/promptfoo: repeatable evaluations, custom-script adapters, comparisons and regression testing.
- SigNoz/signoz: correlated logs, metrics, traces, dashboards and infrastructure visibility.

These are candidates, not mandatory installations. Reuse existing equivalents where suitable. Follow current official installation documentation.

Do not spend time constructing a bespoke observability platform when an appropriate existing component can supply it.

ONE AUTHORITATIVE PROJECT STATE

Use Brain’s existing storage and repository abstractions.

Preserve:

- the original owner request;
- sourced requirements, constraints and permissions;
- completion requirements and their dependencies;
- evidence, calculations, assumptions and unresolved questions;
- candidate arrangements and reasons for selection or rejection;
- plan versions, findings, repairs and verification results;
- task state, measurements and history.

Every governing owner requirement must have a traceable source. Model suggestions and reviewer preferences must not silently become owner requirements.

Every assignment and result must identify the relevant objective, task, plan and revision.

Review and verification results apply to the revision they actually examined. Changes invalidate affected conclusions and checks.

COORDINATOR AND WORKFLOW

The coordinator must:

- preserve the objective;
- identify and prioritize consequential unresolved requirements;
- assign work to the appropriate existing workers and tools;
- manage dependencies and useful concurrency;
- route findings into research, calculation, verification, redesign or engineering repair;
- reconcile conflicting findings against evidence and the original assignment;
- reopen selection when a better arrangement or contradictory evidence warrants it;
- detect stalled work, repeated ineffective repairs and unexplained idle capacity;
- resume interrupted work without losing history;
- distinguish completed tasks from achievement of the requested outcome.

Continuation must be operationally implemented in the workflow. Do not rely solely on asking a model to “keep going.”

An unresolved item must have a next action, an evidence-backed blocker, or a supported explanation that it does not affect the decision.

PLANNING AND RESEARCH

Brain and Opus must work together through the actual planning workflow.

Do not write a plan from general knowledge and merely submit it to Brain for approval.

Develop materially different candidates and useful combinations. Investigate existing resources, reusable assets and alternative commercial arrangements.

Build the causal route through:

buyer need → offer → acquisition → payment → fulfillment → retained money and obligations.

Account for capabilities, dependencies, cash timing, capacity, complete costs, owner effort, recurring obligations and failure consequences.

Preserve sources and distinguish:

- observed facts;
- reproducible calculations;
- inferred estimates;
- assumptions;
- unknowns.

Check whether evidence applies to the offer, audience, channel and conditions being modeled.

Research consequential gaps that could change a decision. Reuse valid existing evidence. Do not repeatedly research settled facts or pursue unrelated cleanup.

Unknown inputs must not silently become favorable assumptions.

REVIEWERS, IMPROVERS AND VERIFICATION

Provide distinct responsibilities for:

1. Independent reviewers:
   Examine goal alignment, evidence, economics, execution, missing dependencies, failure conditions and alternatives.

2. Improvers:
   Seek better arrangements, stronger economics, lower effort, useful combinations, reusable assets and more effective deployment of resources.

3. Verification tools:
   Recompute calculations and check explicit constraints, capabilities and relevant external facts.

Reviewers must produce their initial findings independently before seeing one another’s conclusions.

Every material objection must identify the affected claim or dependency, its supporting reasoning or evidence, and what would resolve it.

Apply that standard to both criticism and defense. Unsupported reviewer demands must not become binding requirements.

Improvement proposals must include their evidence, added costs and obligations, and consequences for the rest of the arrangement.

Review during candidate selection and model construction as well as at final verification.

REPAIR AND REPLANNING

Implement explicit return paths:

- Missing evidence → research.
- Incorrect calculation → recalculate dependent conclusions.
- Better candidate → develop and compare.
- Delivery gap → verify alternatives or redesign.
- Plan defect → revise and recheck.
- Recurring defect in Brain → engineering repair and regression verification.

Separate improving the business arrangement from repairing the system that produces it.

Preserve valid work. Recheck affected parts locally, then verify the integrated result where needed.

Track repeated ineffective strategies. A retry must not masquerade as a repair.

Do not manufacture certainty when relevant real-world validation is still missing. Produce the conclusion supported by the evidence, including a properly bounded experiment where appropriate.

HIGH LEARNING VALUE FROM EACH RUN

Capture the production history behind each plan:

request, retrieved evidence, candidates, decisions, calculations, assumptions, findings, revisions and outcomes.

Examine the complete planning process within each run instead of fixing only the first visible mistake.

Generate controlled variations around consequential conditions and meaningful combinations. Label synthetic test conditions explicitly; never store them as market evidence.

Group failures by underlying mechanism and repair shared causes.

Retain reproducing cases and test whether repairs transfer to unfamiliar requests. Keep some unfamiliar cases separate from the repair examples.

Measure transferable improvement rather than criticism count, task count or component scores alone.

Maintain lifecycle coverage:

- immediate: discovery, selection, offer, acquisition, payment, fulfillment and economics;
- next: repeatability, retention, recurring obligations, cash timing, capacity and supplier reliability;
- farther out: hiring, delegation, multiple operating units, capital allocation, concentration and expansion.

Prioritize nearer dependencies without forgetting later ones. Test mechanisms that change with scale rather than simply substituting larger revenue numbers.

TIME, PROGRESS AND COMPUTE METERS

Instrument every consequential stage and task.

Time:
- active duration;
- queue and external waiting;
- retries and repair work;
- complete-loop duration.

Progress:
- completion requirements satisfied and supporting evidence;
- remaining requirements and dependencies;
- blockers and newly discovered work.

Track current-plan readiness separately from improvements in Brain’s general planning reliability.

Compute and money:
- resource usage, concurrency and throughput;
- available resource limits;
- actual compute charges and subscription costs;
- estimated model usage, clearly distinguished from actual charges.

Do not double-count costs or treat API-equivalent usage estimates as subscription invoices.

FORECASTING AND SCHEDULING

Use the dependency graph, remaining work, observed durations, expected rework and resource limits to estimate completion.

Keep requested deadlines separate from predicted finish dates.

Report the forecast’s basis, uncertainty and bottleneck. Compare forecasts with actual outcomes and use those differences to improve estimates.

For resource changes, report:

current resources → expected completion → proposed change → expected time saved → added cost → supporting measurements.

Separate work accelerated by compute from work constrained by subscription limits, external waits or sequential dependencies.

Do not invent scaling factors. When measurements are insufficient, identify the smallest useful calibration.

Do not change paid resources outside existing owner authority.

VISIBILITY AND REPORTS

Connect all records using consistent identifiers:

objective → task → evidence → decision → revision → finding → repair → outcome.

Make consequential information directly queryable so the owner can request reports without reconstructing the workflow.

Support reports answering:

- What is running, waiting, blocked or complete?
- What caused the delay or failure?
- What remains before completion?
- What did a repair improve?
- Which failures recur?
- What time and money have been consumed?
- What supports the estimated finish?
- What would additional or reduced compute change?

Every reported figure must have its source or derivation attached and be identifiable as measured, derived, forecast or unknown.

Preserve history and structured results rather than storing important conclusions only in prose.

IMPLEMENTATION AND ACCEPTANCE

Connect the complete workflow before expanding test volume or adding acceleration features.

Use focused checks during development and follow the repository’s engineering test policy.

Demonstrate the integrated path, including:

- preservation of the original request;
- substantive candidate comparison;
- evidence and calculations entering decisions;
- independent review and improvement;
- a consequential finding routed into corrective work;
- revision and affected-check invalidation;
- rechecking and a justified readiness decision;
- interruption recovery;
- traceable timing, progress, resource and outcome reports;
- retention of a repair and its transfer to an unfamiliar request.

Also test that the system handles:

- a request without a new numerical revenue target;
- historical constraints that do not govern the current task;
- unsupported reviewer requirements;
- completed tasks with an unresolved delivery dependency;
- evidence that overturns the preferred candidate;
- unavailable workers and stalled work;
- missing performance data for an ETA or compute comparison.

Do not declare completion solely because repositories were installed, instructions were written, tests were registered, individual components passed, or a review returned “pass.”

Maintain a requirement-by-requirement completion record linking implementation and verification evidence.

Continue all useful, authorized work. Ask the owner only for an actual owner-only requirement that cannot be resolved from available sources, and continue independent work while it is pending.

The final report must state the actual outcome, remaining blockers if any, changed code and configuration, verification evidence, and any genuinely necessary owner action.

Begin by preserving the assignment, mapping it to the current repository and identifying the smallest coherent implementation path. Then carry that path through implementation and verification.
