# Current owner intents — verbatim, generated from objectives/intents/registry.json

Generated 2026-12-03 at canonical `b2cec43` by reading the registry; text is the owner's verbatim (registry field `verbatim`, latest version). Regenerate rather than edit.

### INT-PLANNER-READINESS (2 versions; current from objectives/programs/instruction-fidelity/release-01.md, 2026-12-01T07:11:08.672Z)
> “Brain must reliably produce structurally sound, executable and defensible plans across unfamiliar objectives. It must detect and correct constraint drift, unsupported assumptions, incomplete economics, missing transaction links, unavailable capabilities, unclear delivery ownership, broken handoffs, inconsistent calculations, unhandled obligations and other critical structural defects before finalizing a plan. Financial probability belongs to an individual financial goal when that goal requires it. Financial probability is not the definition of planner readiness. Deployment completion, queue clearance, research completion, a benchmark score or a reviewer’s approval cannot substitute for the requested planning outcome.”
> This current correction supersedes any record claiming that the owner defined planner readiness as accuracy ≥ 0.90.
> The prior 90% requirement concerned the probability of reaching a financial target in applicable money goals. Preserve it only where a specific recorded financial goal validly requires it. Do not convert it into a universal planner-completion threshold.
> The postcard plan, its price, Stripe, contact authority and its completion date are not the system objective.

Observable outcome: across unfamiliar objectives Brain produces structurally sound, executable, defensible plans: no critical structural defect remains at finalization, and no deployment, queue, research, benchmark or reviewer proxy stands in for that outcome

### INT-PLANNING-SYSTEM (2 versions; current from objectives/programs/planning-system/release-02.md, 2026-12-01T07:10:36.026Z)
> “Brain must reliably produce structurally sound, executable and defensible plans for unfamiliar objectives without requiring the owner to discover and repair obvious reasoning failures. Brain must preserve the exact objective, research important unknowns, compare meaningful strategies and combinations, expose assumptions, reconcile the economics and execution chain, assign delivery to available capabilities, review and improve the plan, correct defects and continue until no known critical structural defect remains.”
> No more and no less.
> The following are not this goal:
> - producing or completing the postcard-slot plan;
> - reaching a universal 90% planner score;
> - reaching a particular revenue target;
> - obtaining Stripe or buyer-contact authority;
> - clearing a research queue;
> - deploying software;
> - completing a benchmark;
> - receiving reviewer approval;
> - producing a planning document.
> Financial probability remains a property of an individual financial plan when its recorded objective requires it. It is not the definition of structurally sound planning.

Observable outcome: the planning glass ball continues until no known critical structural defect remains in the plans Brain produces for unfamiliar objectives; no postcard plan, 90% score, revenue target, Stripe or contact authority, queue, deployment, benchmark, approval or document stands in

### INT-FINANCIAL-90 (1 versions; current from objectives/programs/brain-architecture/release-01.md, 2026-11-28T22:14:44.000Z)
> Goal acceptance: if a goal explicitly requires a defensible 90% likelihood of a specified outcome, no hypothetical scenario coverage, unmeasured conversion assumption or promising business package qualifies as 90% proof. A candidate and a qualifying accepted plan must be separate.

Observable outcome: a money goal that explicitly requires a defensible 90% likelihood is accepted only on 90% proof; a candidate is kept apart from a qualifying plan

### INT-INSTRUCTION-FIDELITY (1 versions; current from objectives/programs/instruction-fidelity/release-01.md, 2026-12-01T07:11:08.672Z)
> ROOT ASSIGNMENT: PERMANENT INSTRUCTION-FIDELITY CONTROL PLANE
> Work in Peyday007/V5 against the current canonical production branch.
> This assignment corrects a root failure: explicit owner instructions are repeatedly preserved in text but transformed into unauthorized proxy objectives during specification, implementation, evaluation and reporting.
> Examples already observed:
> - No numerical target became a $1 placeholder.
> - No current budget became an inherited $2,000 budget.
> - “Brain constructs the plan” became an assistant-written plan submitted for Brain’s approval.
> - Structural planning readiness became a 90% benchmark.
> - Time until good planning became deployment or queue-clearance time.
> - Plan construction was treated as blocked by Stripe or buyer-contact authority.
> - Conditional experiments and completed research were treated as completed planning outcomes.
> - A model-written completion specification was labeled authoritative over the owner’s actual instruction.
> Do not solve these examples separately. Build one shared enforcement mechanism that prevents this failure class across planning, research and engineering.
> AUTHORITATIVE OWNER CORRECTION
> Preserve this statement verbatim as the current governing owner intent:
> “Brain must reliably produce structurally sound, executable and defensible plans across unfamiliar objectives. It must detect and correct constraint drift, unsupported assumptions, incomplete economics, missing transaction links, unavailable capabilities, unclear delivery ownership, broken handoffs, inconsistent calculations, unhandled obligations and other critical structural defects before finalizing a plan. Financial probability belongs to an individual financial goal when that goal requires it. Financial probability is not the definition of planner readiness. Deployment completion, queue clearance, research completion, a benchmark score or a reviewer’s approval cannot substitute for the requested planning outcome.”
> This current correction supersedes any record claiming that the owner defined planner readiness as accuracy ≥ 0.90.
> The prior 90% requirement concerned the probability of reaching a financial target in applicable money goals. Preserve it only where a specific recorded financial goal validly requires it. Do not convert it into a universal planner-completion threshold.
> The postcard plan, its price, Stripe, contact authority and its completion date are not the system objective.
> WHAT STRUCTURAL SOUNDNESS MEANS
> A structurally sound plan must:
> 1. Preserve the owner’s actual objective, constraints, exclusions and authority.
> 2. Select a strategy that answers that objective rather than a convenient proxy.
> 3. Establish the complete causal and transaction chain relevant to the plan:
>    payer, reachable buyer, demand, offer, price, market volume, acquisition, agreement, payment, fulfillment, acceptance, settlement, refunds, disputes, recurring obligations and termination where applicable.
> 4. Distinguish sourced facts, calculations, estimates, assumptions, scenarios and unknowns.
> 5. Never count an assumption, placeholder, posted price, model probability or unsupported inference as established evidence.
> 6. Reconcile all economics, cash timing, capacity, labor, correlations, dependencies and downside exposure.
> 7. Assign every execution step to an available performer or named provider with capability, cost, schedule, dependency and evidential basis.
> 8. Compare meaningful alternatives and combinations using the owner’s resources and constraints.
> 9. Carry unknowns into tests, contingencies, stop rules or explicit unresolved blockers.
> 10. Pass independent adversarial review and improvement without allowing the reviewer’s approval to substitute for evidence.
> 11. Refuse finalization while any critical structural defect remains.
> 12. Permit honest real-world uncertainty. Structural soundness does not mean guaranteed commercial success.
> A justified “no plan is established” result may be structurally sound only when it names the actual decisive blocker, shows the alternatives considered and states the smallest action or evidence that could change the conclusion. Generic refusal, failed research or inability to find an idea is not sufficient.
> ROOT CAUSE TO VERIFY
> Inspect the current authority path, including at least:
> - docs/COMPLETION-SPEC.md
> - docs/ARCHITECTURE-RECORD.md
> - objectives/programs/*
> - server/domain/planningCycle.ts
> - server/domain/sessionPlanning.ts
> - server/services/planning/*
> - server/domain/researchMeter.ts
> - server/services/research/*
> - server/domain/failureMemory.ts
> - server/services/failureMemory/*
> - engineering preflight, Factory envelopes, improvement loop and finish checker
> - brain_planning_report and brain_research_report
> - planningReliability and hidden-case evaluation
> Confirm how a derived model interpretation became labeled as an owner requirement, why the existing ledgers and failure-memory checks did not reject it, and which paths trusted it.
> Do not stop after diagnosis.
> SHARED CONTROL PLANE
> Implement one shared instruction-fidelity owner inside V5. Do not create separate copies for planning and research.
> Use GitHub Spec Kit’s constitution/specification/plan/task/analyze workflow where it saves work, and use Open Policy Agent/Conftest or an equally deterministic existing mechanism for hard policy enforcement. Do not install tools merely by name, but do not skip them because a similarly named file exists. Compare required behavior and extend the smallest existing owner that actually satisfies it.
> The control plane must provide:
> A. IMMUTABLE OWNER INTENT
> Store owner instructions in a durable, append-only, versioned record. A mutable Markdown file alone is insufficient.
> Each intent version must contain:
> - intent ID and version;
> - exact verbatim owner wording;
> - source conversation or assignment locator;
> - creation time and actor;
> - digest;
> - scope;
> - superseded version, if any;
> - observable requested outcome.
> Only an authorized owner instruction may create or supersede an OWNER record. Models may propose interpretations but may not label their own text as OWNER.
> Keep a repository snapshot or generated artifact for CI, but make its relationship to the authoritative record explicit and verifiable.
> B. REQUIREMENT PROVENANCE
> Every derived requirement must contain:
> - requirement ID;
> - intent ID and version;
> - classification: OWNER, DERIVED, HISTORICAL or EXAMPLE;
> - exact supporting owner quotation for OWNER requirements;
> - derivation explanation for DERIVED requirements;
> - observable acceptance evidence;
> - forbidden substitutes;
> - affected components;
> - current validity and supersession state.
> A requirement with no valid source must not govern execution, evaluation or completion.
> Historical constraints, examples, previous goals and reviewer preferences cannot silently become current requirements.
> C. PRECEDENCE AND INVALIDATION
> A newer explicit owner correction supersedes conflicting earlier interpretations.
> When an intent changes:
> - identify all dependent specifications, plans, tests, forecasts, reviews and completion claims;
> - mark incompatible descendants stale;
> - prevent stale artifacts from governing work;
> - rederive only the affected requirements;
> - resume the original useful work against the corrected intent.
> Do not delete history. Preserve why each artifact became invalid.
> D. FORBIDDEN PROXY SUBSTITUTION
> Represent and enforce at least these policies:
> - Software deployment is not owner-outcome completion.
> - Queue clearance is not planning readiness.
> - Research completion is not a completed plan.
> - Reviewer approval is not evidence.
> - A benchmark score is not the definition of structural soundness.
> - A financial probability is not planner readiness.
> - A placeholder is not an owner requirement.
> - A historical constraint is not a current constraint.
> - An assistant-authored plan is not Brain-produced merely because Brain checks it.
> - Execution authorization is not required to construct a pre-execution plan unless the owner explicitly made it a planning requirement.
> - An estimate is not established evidence.
> - A conditional experiment is not a proven outcome.
> These policies must fail deterministically before dispatch, finalization, completion reporting and release.
> E. INDEPENDENT INTENT AUDIT
> The implementer cannot self-certify semantic fidelity.
> Add an independent audit that reads:
> 1. the original verbatim owner intent;
> 2. the derived requirements;
> 3. the resulting implementation or plan;
> 4. the claimed completion evidence.
> The auditor must initially judge against the original intent without relying on the implementer’s summary.
> It must report:
> - omitted requirements;
> - unauthorized additions;
> - proxy substitutions;
> - conflicts;
> - weakened requirements;
> - completion claims unsupported by the requested outcome.
> A failed audit routes work back to the owner of the defective interpretation. It does not ask the user to rewrite the instruction.
> F. INTEGRATION POINTS
> Connect the same control plane to:
> Planning:
> - contract creation and change;
> - context construction;
> - candidate comparison;
> - research requests;
> - revision submission;
> - checks;
> - independent review;
> - finalization;
> - continuation;
> - brain_planning_report.
> Research:
> - research objective and allocation;
> - funnel passes;
> - evidence acceptance;
> - opportunity creation;
> - plan handoff;
> - research completion;
> - brain_research_report.
> Engineering:
> - engineering preflight;
> - Factory assignment envelope;
> - implementation plan and task generation;
> - code review;
> - finish checker;
> - merge and deployment completion reports.
> Failure prevention:
> - record instruction drift as a first-class failure mechanism;
> - investigate the first blocked transition;
> - create an engineering repair;
> - resume the affected goal after delivery;
> - verify the same instruction path again;
> - reopen the repair if drift recurs.
> Every report must show the governing intent ID, version and digest.
> G. STRUCTURAL READINESS
> Remove the unauthorized universal planner requirement `accuracy ≥ 0.90`.
> Keep empirical benchmark results visible as evidence. Do not use a numerical planner threshold unless an owner instruction explicitly authorizes it.
> Rebuild planner-readiness reporting around the structural standard above:
> - current known structural failures;
> - affected failure mechanisms;
> - whether the complete end-to-end rubric ran;
> - whether unfamiliar and hidden cases were tested;
> - critical defects remaining;
> - repairs in progress;
> - measured repair-cycle time;
> - estimated date or range for clearing the known structural failures.
> If the date cannot yet be estimated, name the exact missing measurement and automatically gather the smallest safe calibration. Do not substitute a software ETA or a particular business-plan ETA.
> HISTORICAL REGRESSION CORPUS
> Create executable regression cases from the repeated failures already recorded in the repository and failure-memory history.
> At minimum, deliberately attempt these mutations and prove they are rejected:
> 1. Add a $1 target to a targetless starter plan.
> 2. Import a $2,000 budget from another goal.
> 3. Convert a financial 90% threshold into planner readiness.
> 4. Replace the requested outcome date with a deployment date.
> 5. Replace Brain-created planning with assistant-created planning.
> 6. Treat Stripe or buyer-contact permission as necessary for pre-contact plan construction.
> 7. Count exhausted research as satisfied progress.
> 8. Count a conditional experiment as a proven plan.
> 9. Treat posted price as buyer willingness to pay.
> 10. Use an opening with no payer, reach, fulfillment or transaction mechanism.
> 11. Violate remote/no-physical-work constraints using an attractive physical business.
> 12. Let a reviewer approve a plan whose evidence or execution chain is incomplete.
> 13. Reuse a superseded completion specification.
> 14. Allow a report with the wrong intent digest to claim DONE.
> 15. Preserve every source sentence in a ledger while changing its meaning.
> Include valid controls proving that legitimate derived requirements, historical evidence and financial probability can still be used when correctly scoped and sourced.
> LIVE VERIFICATION
> Tests alone are insufficient.
> Before reporting DONE:
> 1. Release the shared control plane through the repository’s normal gate.
> 2. Verify production serves the release.
> 3. Read one live planning goal and one live research goal.
> 4. Show both use the same current intent version and digest.
> 5. Attempt a safe, nondestructive unauthorized derived requirement and show it is refused.
> 6. Show a valid derived requirement is accepted.
> 7. Show a superseded intent invalidates its dependent completion claim.
> 8. Show the planning and research reports expose the conflict and the governing source.
> 9. Show the finish checker refuses a stale or proxy-based DONE claim.
> 10. Resume the two glass balls’ useful work under the corrected objective.
> No outside contact, customer messaging, spending, account creation or paid service is authorized by this assignment.
> COMPLETION RULE
> Do not report DONE because:
> - files were created;
> - a ledger has no omissions;
> - tests passed;
> - a PR merged;
> - deployment succeeded;
> - the control plane produced a report.
> DONE requires:
> - the current owner intent is authoritative and immutable;
> - derived requirements have enforceable provenance;
> - conflicting historical requirements cannot govern;
> - known proxy substitutions are mechanically rejected;
> - both glass balls and engineering use the shared gate;
> - the independent intent audit runs;
> - production demonstrates the behavior;
> - contaminated 90%-based planner-readiness results are invalidated;
> - the original structural-planning objective resumes under the corrected authority.
> Return:
> - the governing intent ID/version/digest and exact verbatim text;
> - the confirmed root cause;
> - changed owners and integration points;
> - policy decisions and rejected mutations;
> - independent-audit result;
> - tests and live production evidence;
> - invalidated artifacts;
> - resumed planning/research state;
> - remaining unknowns;
> - the corrected forecast for when the known structural-planning defects will be cleared.
> Preserve this entire assignment verbatim in the repository before implementation. Map every requirement to its owner, enforcement point and completion evidence. Do not replace it with a shorter interpretation.

Observable outcome: one shared instruction-fidelity control plane refuses proxy substitutions before dispatch, finalization, completion reporting and release across planning, research and engineering, demonstrated on production

### INT-INSTRUCTION-REFEREE (1 versions; current from objectives/programs/instruction-fidelity/release-02.md, 2026-12-01T17:52:45.334Z)
> REFEREE OWNERSHIP AND ENFORCEMENT
> The instruction-fidelity control plane is both the instructor and the independent referee for instruction compliance. Do not create a separate referee system.
> Its responsibility does not end after producing a specification. It must enforce semantic fidelity throughout the entire lifecycle:
> 1. Before work begins:
>    - compare the derived requirements with the verbatim owner intent;
>    - reject omissions, unauthorized additions, weakened requirements, inherited constraints and proxy substitutions.
> 2. During execution:
>    - require every specification, task, plan, revision, review and repair to carry the governing intent ID, version and digest;
>    - reject artifacts produced against a stale or different intent;
>    - detect when the work is optimizing an intermediate milestone instead of the owner’s outcome.
> 3. During review:
>    - ensure reviewers receive the original owner intent directly;
>    - ensure reviewers judge the result against that intent and its authorized structural standard;
>    - prevent reviewers from treating their own approval, a benchmark, deployment or completed research as outcome evidence.
> 4. At completion:
>    - independently compare the original instruction, derived requirements, delivered behavior and claimed evidence;
>    - issue ACCEPTED only when the requested observable outcome is demonstrated;
>    - issue REJECTED with the exact first divergence when it is not;
>    - block DONE, finalization and release claims while rejected.
> 5. After a correction:
>    - supersede the defective interpretation;
>    - invalidate dependent artifacts;
>    - route the failure for repair;
>    - rerun the affected work;
>    - verify the corrected path before resuming completion.
> The implementer, coordinator, planner, internal reviewer and improver cannot overrule the instruction referee or certify their own compliance.
> The instruction referee may use deterministic policy checks and an independent semantic auditor. Deterministic violations block immediately. Semantic judgments must be performed by an evaluator that reads the verbatim owner intent independently of the implementer’s summary.
> The planning evaluator remains responsible for plan quality. It is subordinate to the instruction referee: the instruction referee confirms that the planning evaluator is applying the owner-authorized definition of structural soundness.
> No lifecycle transition may proceed merely because the instruction exists in a document. It proceeds only after the referee confirms that the work still means and pursues the same thing.

Observable outcome: the instruction-fidelity control plane referees every lifecycle transition (before work, execution, review, completion, correction): ACCEPTED only when the requested observable outcome is demonstrated, REJECTED with the exact first divergence otherwise, blocking DONE, finalization and release while rejected, demonstrated on production

### INT-RESEARCH-SYSTEM (1 versions; current from objectives/programs/research-system/release-01.md, 2026-11-30T09:59:54.424Z)
> Make Brain exceptionally efficient at discovering, investigating, verifying, quantifying and combining commercially valuable opportunities throughout the global economy.
> Maximize actionable economic value discovered relative to research time, compute, capital and required owner involvement.
> The system must:
> - Discover opportunities across industries, countries, markets and monetization mechanisms.
> - Rapidly identify which discoveries deserve deeper investigation.
> - Avoid wasting expensive research on commercially irrelevant information.
> - Avoid systematically overlooking unconventional or uncertain opportunities.
> - Convert promising discoveries into evidence-backed commercial opportunity models.
> - Combine opportunities into optimized arrangements.
> - Supply the planning system with existing knowledge and newly requested research.
> - Continuously improve its research capabilities.
> - Make its entire operation transparent, measurable and inspectable.
> The immediate commercial priority is fast cash generation with efficient capital use, minimal asset ownership, minimal physical involvement and maximum utilization of existing resources.
> These are optimization preferences, not invented hard exclusions.
> Do not restrict discovery to familiar industries, countries, business models or previously researched opportunities.
> Do not invent revenue targets, spending limits or deadlines.

Observable outcome: research outcomes: Brain discovers, investigates, verifies, quantifies and combines commercially valuable opportunities across industries, countries, markets and monetization mechanisms, and supplies evidence-backed opportunity models and explicit unresolved questions onward, with actionable economic value discovered measured against research time, compute, capital and owner involvement; no single opportunity, example, invented target, spending limit or deadline stands in for that outcome

### INT-COORDINATOR (1 versions; current from objectives/programs/coordinator/release-01.md, 2026-12-01T21:14:34.910Z)
> ROOT ASSIGNMENT: SHARED COORDINATOR AND OWNER COMMUNICATION
> Work in Peyday007/V5 against the current canonical production branch.
> Build, integrate and verify one shared coordinator for the planning and research/money-finding glass balls and their supporting systems.
> This assignment includes implementation, appropriate testing, merge, deployment and production verification under existing authority.
> OUTCOME
> The owner can give an objective once. The coordinator keeps the responsible systems working together toward that objective, ensures their outputs reach the next responsible owner, and communicates an accurate account of progress, problems, audits, dependencies and timelines.
> The owner must not manually shuttle prompts, reconcile conflicting session reports, retrieve every audit or repeatedly ask whether work is still running.
> The coordinator coordinates. Specialist systems investigate and perform their work. The coordinator routes findings, follows their disposition and verifies that the original workflow advances afterward.
> 1. REUSE THE EXISTING OWNERS
> Inspect current production, repository instructions, preserved owner objectives and active assignments.
> Map the existing:
> - General operator and goal coordinator.
> - Queues, dispatchers, dependency handling and continuations.
> - Scheduling/execution reliability work currently being built.
> - Instruction team and independent referee.
> - Failure-prevention and repair system.
> - Agent toolkit.
> - Planning and research systems.
> - Reporting, audit storage and owner-notification channels.
> Extend existing owners wherever possible. Do not create another scheduler, competing task database, separate instruction authority or duplicate failure system.
> The scheduling assignment already identifies these optional foundations:
> - https://github.com/temporalio/temporal
> - https://github.com/temporalio/sdk-typescript
> - https://github.com/dbos-inc/dbos-transact-ts
> Reuse whichever execution foundation that assignment selects, if any. Verify the actual decision; do not assume a repository was installed merely because a prompt mentioned it.
> Coordinate overlapping implementation through shared records and explicit interfaces. Continue independent work while a dependency is unfinished.
> 2. PRESERVE EACH GOVERNING OBJECTIVE
> Read the owner’s exact current instructions from their preserved sources. Bind coordinated work to the applicable objective, version, constraints and authority.
> Keep distinct:
> - Improving general planning capability.
> - Improving research/opportunity discovery.
> - Pursuing an individual financial or commercial goal.
> - Building and integrating support infrastructure.
> The mailer is one candidate or example. It cannot redefine either glass ball.
> Do not import another goal’s revenue target, budget, probability threshold, deadline, geography or exclusions.
> The instruction team/referee governs compliance. The coordinator cannot overrule it or silently reinterpret the objective.
> Legitimate supporting work, broad discovery and reusable research may serve a system objective without belonging to one individual commercial goal.
> 3. GIVE EVERY HANDOFF AN ACCOUNTABLE OWNER
> For each active objective, maintain a derived operational view of:
> - Required work and acceptance conditions.
> - Dependencies and their current state.
> - Responsible teams and workers.
> - Inputs each team needs.
> - Outputs it must provide.
> - Who consumes each output.
> - The next expected transition.
> - Evidence that the transition occurred.
> Use existing authoritative records. Do not maintain a second independently editable copy of task state.
> Define shared, versioned interfaces for team status and findings, using existing records where possible. They should identify:
> objective/intent, task or artifact, producer, timestamp, status, evidence, finding, severity, responsible owner, next action, dependencies and resolution condition.
> Make the coordinator:
> - Request the next useful authorized action.
> - Order work by decision value and dependencies.
> - Allocate available capacity through the execution owner.
> - Detect conflicting assignments and duplicated work.
> - Ensure accepted outputs reach their consumers.
> - Resume the original workflow after a dependency or repair completes.
> - Detect stagnation without counting repeated activity as progress.
> A recorded finding is not a completed repair. A completed task is not a consumed result. A support-system deployment is not completion of the original objective.
> 4. KEEP DIAGNOSIS WITH THE APPROPRIATE SYSTEM
> When a team reports a problem:
> - Preserve the finding and evidence.
> - Route it to the existing investigator, repair owner or failure system.
> - Track acknowledgement, diagnosis, action and verification.
> - Confirm that affected work resumes after resolution.
> The coordinator should not conduct every investigation itself.
> When a team goes silent, reports stale information, contradicts another authoritative record or produces no expected handoff, the coordinator must recognize the missing transition and request investigation.
> When no eligible owner exists, identify the capability or authority gap explicitly. Do not silently abandon the finding or invent an unnecessary new team.
> Routine waiting and recoverable faults should be handled through the execution system. Escalate when a real owner decision, unavailable authority or unresolved consequential failure requires intervention.
> 5. BUILD THE OWNER-FACING MOUTHPIECE
> Provide one coherent communication surface over the actual coordinated state.
> It must support:
> - On-demand questions about either glass ball or the whole operation.
> - Periodic progress updates.
> - Audit summaries with access to the full audit and evidence.
> - Consequential blocker and deadline notifications.
> - Follow-up questions answered from the same authoritative records.
> Every update should make clear:
> - Which actual objective it concerns.
> - What changed since the previous update.
> - What verified progress occurred.
> - What problems remain and who is handling them.
> - What is running, waiting, stalled or blocked.
> - The next action and checkpoint.
> - The current timeline and its evidential basis.
> - Anything genuinely requiring the owner’s intervention.
> Separate observed facts, derived conclusions, forecasts and unknowns.
> Keep routine updates concise. Preserve detailed findings and evidence so the owner can inspect them without reverse-engineering logs.
> Do not hide bad news behind activity counts, green component checks or an optimistic narrative.
> 6. MAKE DELIVERY REAL AND DURABLE
> Inspect the owner-communication channels already supported and authorized.
> Verify delivery through a channel the owner actually uses. Writing a report into a database or logging “notification sent” is insufficient proof of owner communication.
> Support configurable reporting intervals, including 30 minutes, hourly and a custom interval. Preserve an existing owner-selected cadence. If a default is necessary, label it as an implementation default, never as an owner requirement.
> Use durable scheduling and delivery through the existing execution foundation:
> - Persist the next reporting time and delivery state.
> - Resume after restarts.
> - Prevent duplicate deliveries and catch-up floods.
> - Distinguish generated, submitted, delivered, failed and unknown delivery states according to what the channel can actually establish.
> - Consolidate related routine problems.
> - Send consequential escalations promptly through the authorized route.
> - Preserve the full audit trail.
> If an owner channel requires an unavailable connection or account choice, complete independent implementation and identify that exact dependency. Do not silently substitute a different recipient or channel. Do not claim proactive communication is complete until delivery is demonstrated.
> 7. SHOW THE RIGHT TIMELINES
> Keep separate:
> - Coordinator implementation/integration time.
> - Scheduling repair time.
> - Planning-system readiness.
> - Research-system readiness.
> - Individual business-plan or commercial-execution timelines.
> Use measured durations, dependency order, actual capacity and observed repair throughput.
> Report uncertainty and sample sizes. Queue clearance, deployment completion and one passing example cannot stand in for system readiness.
> When a forecast is unsupported, identify the exact missing measurement and smallest useful calibration. Never manufacture an expected date by multiplying an arbitrary interval.
> 8. SUPERVISE THE COORDINATOR WITHOUT DUPLICATING IT
> Use the execution system’s independent supervision to detect:
> - Coordinator inactivity.
> - Missing or stale team reports.
> - Unacknowledged findings.
> - Missed handoffs.
> - Failed or missed owner updates.
> - Repairs that complete without resuming affected work.
> Preserve coordination state across session termination, service restarts and deployments.
> The coordinator’s recovery must not depend entirely on its own reasoning session remaining alive. Extend the existing supervision and failure mechanisms rather than adding recursive layers of coordinators.
> 9. VERIFY THE WHOLE OPERATION
> Use representative workflows from both glass balls.
> Demonstrate:
> - A governing objective produces appropriate coordinated work.
> - A team reports a problem.
> - The coordinator routes it to the correct investigator.
> - The responsible owner repairs or accurately blocks it.
> - Verification reaches the coordinator.
> - The original work resumes.
> - The owner receives an accurate update through the actual delivery channel.
> Also exercise:
> - A team going silent.
> - A dependency completing while the coordinator is offline.
> - Duplicate or out-of-order status events.
> - Conflicting reports.
> - A rejected instruction/referee verdict.
> - A failed notification.
> - A restart between report generation and delivery.
> - An individual example being incorrectly offered as system completion.
> - An audit finding remaining unresolved despite a task being marked complete.
> Use controlled environments for disruptive tests and safe authorized work for production verification. Label synthetic evidence clearly.
> Have an independent evaluator inspect the original assignment, actual operating paths and observed outcomes. Resolve consequential findings.
> COMPLETION
> Do not report DONE until:
> - One shared coordinator is integrated with both glass balls and their existing support systems.
> - Responsibilities and handoffs are explicit and exercised.
> - Instruction/referee decisions are enforced.
> - Problems reach their responsible owners and remain tracked through resolution.
> - Interrupted coordination resumes correctly.
> - Periodic and on-demand owner communication works through a verified channel.
> - Reports distinguish actual goal progress from supporting activity.
> - Production evidence demonstrates the complete journeys.
> - The original authorized planning and research work is advancing afterward.
> Return:
> - Existing owners reused and any open-source foundation adopted.
> - The actual governing objectives.
> - Integration and production evidence.
> - Communication channel and reporting configuration.
> - Current work, remaining problems, owners and next actions.
> - Timelines with their measurement basis.
> - Any exact unresolved authority or capability dependency.
> No new spending, paid infrastructure, account creation, outside customer contact or commercial execution is authorized. Internal progress reporting to the owner through an existing authorized channel is within scope. Continue all independent useful work when one dependency is blocked.

Observable outcome: the owner gives an objective once and one shared coordinator keeps the planning and research glass balls and their support systems working together: every handoff has an accountable owner, problems reach their investigators and are tracked through resolution and resumption, interrupted coordination resumes, and periodic and on-demand owner communication works through a verified channel, demonstrated on production with the original planning and research work advancing afterward

