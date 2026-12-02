ROOT ASSIGNMENT: SHARED COORDINATOR AND OWNER COMMUNICATION

Work in Peyday007/V5 against the current canonical production branch.

Build, integrate and verify one shared coordinator for the planning and research/money-finding glass balls and their supporting systems.

This assignment includes implementation, appropriate testing, merge, deployment and production verification under existing authority.

OUTCOME

The owner can give an objective once. The coordinator keeps the responsible systems working together toward that objective, ensures their outputs reach the next responsible owner, and communicates an accurate account of progress, problems, audits, dependencies and timelines.

The owner must not manually shuttle prompts, reconcile conflicting session reports, retrieve every audit or repeatedly ask whether work is still running.

The coordinator coordinates. Specialist systems investigate and perform their work. The coordinator routes findings, follows their disposition and verifies that the original workflow advances afterward.

1. REUSE THE EXISTING OWNERS

Inspect current production, repository instructions, preserved owner objectives and active assignments.

Map the existing:
- General operator and goal coordinator.
- Queues, dispatchers, dependency handling and continuations.
- Scheduling/execution reliability work currently being built.
- Instruction team and independent referee.
- Failure-prevention and repair system.
- Agent toolkit.
- Planning and research systems.
- Reporting, audit storage and owner-notification channels.

Extend existing owners wherever possible. Do not create another scheduler, competing task database, separate instruction authority or duplicate failure system.

The scheduling assignment already identifies these optional foundations:
- https://github.com/temporalio/temporal
- https://github.com/temporalio/sdk-typescript
- https://github.com/dbos-inc/dbos-transact-ts

Reuse whichever execution foundation that assignment selects, if any. Verify the actual decision; do not assume a repository was installed merely because a prompt mentioned it.

Coordinate overlapping implementation through shared records and explicit interfaces. Continue independent work while a dependency is unfinished.

2. PRESERVE EACH GOVERNING OBJECTIVE

Read the owner’s exact current instructions from their preserved sources. Bind coordinated work to the applicable objective, version, constraints and authority.

Keep distinct:
- Improving general planning capability.
- Improving research/opportunity discovery.
- Pursuing an individual financial or commercial goal.
- Building and integrating support infrastructure.

The mailer is one candidate or example. It cannot redefine either glass ball.

Do not import another goal’s revenue target, budget, probability threshold, deadline, geography or exclusions.

The instruction team/referee governs compliance. The coordinator cannot overrule it or silently reinterpret the objective.

Legitimate supporting work, broad discovery and reusable research may serve a system objective without belonging to one individual commercial goal.

3. GIVE EVERY HANDOFF AN ACCOUNTABLE OWNER

For each active objective, maintain a derived operational view of:
- Required work and acceptance conditions.
- Dependencies and their current state.
- Responsible teams and workers.
- Inputs each team needs.
- Outputs it must provide.
- Who consumes each output.
- The next expected transition.
- Evidence that the transition occurred.

Use existing authoritative records. Do not maintain a second independently editable copy of task state.

Define shared, versioned interfaces for team status and findings, using existing records where possible. They should identify:
objective/intent, task or artifact, producer, timestamp, status, evidence, finding, severity, responsible owner, next action, dependencies and resolution condition.

Make the coordinator:
- Request the next useful authorized action.
- Order work by decision value and dependencies.
- Allocate available capacity through the execution owner.
- Detect conflicting assignments and duplicated work.
- Ensure accepted outputs reach their consumers.
- Resume the original workflow after a dependency or repair completes.
- Detect stagnation without counting repeated activity as progress.

A recorded finding is not a completed repair. A completed task is not a consumed result. A support-system deployment is not completion of the original objective.

4. KEEP DIAGNOSIS WITH THE APPROPRIATE SYSTEM

When a team reports a problem:
- Preserve the finding and evidence.
- Route it to the existing investigator, repair owner or failure system.
- Track acknowledgement, diagnosis, action and verification.
- Confirm that affected work resumes after resolution.

The coordinator should not conduct every investigation itself.

When a team goes silent, reports stale information, contradicts another authoritative record or produces no expected handoff, the coordinator must recognize the missing transition and request investigation.

When no eligible owner exists, identify the capability or authority gap explicitly. Do not silently abandon the finding or invent an unnecessary new team.

Routine waiting and recoverable faults should be handled through the execution system. Escalate when a real owner decision, unavailable authority or unresolved consequential failure requires intervention.

5. BUILD THE OWNER-FACING MOUTHPIECE

Provide one coherent communication surface over the actual coordinated state.

It must support:
- On-demand questions about either glass ball or the whole operation.
- Periodic progress updates.
- Audit summaries with access to the full audit and evidence.
- Consequential blocker and deadline notifications.
- Follow-up questions answered from the same authoritative records.

Every update should make clear:
- Which actual objective it concerns.
- What changed since the previous update.
- What verified progress occurred.
- What problems remain and who is handling them.
- What is running, waiting, stalled or blocked.
- The next action and checkpoint.
- The current timeline and its evidential basis.
- Anything genuinely requiring the owner’s intervention.

Separate observed facts, derived conclusions, forecasts and unknowns.

Keep routine updates concise. Preserve detailed findings and evidence so the owner can inspect them without reverse-engineering logs.

Do not hide bad news behind activity counts, green component checks or an optimistic narrative.

6. MAKE DELIVERY REAL AND DURABLE

Inspect the owner-communication channels already supported and authorized.

Verify delivery through a channel the owner actually uses. Writing a report into a database or logging “notification sent” is insufficient proof of owner communication.

Support configurable reporting intervals, including 30 minutes, hourly and a custom interval. Preserve an existing owner-selected cadence. If a default is necessary, label it as an implementation default, never as an owner requirement.

Use durable scheduling and delivery through the existing execution foundation:
- Persist the next reporting time and delivery state.
- Resume after restarts.
- Prevent duplicate deliveries and catch-up floods.
- Distinguish generated, submitted, delivered, failed and unknown delivery states according to what the channel can actually establish.
- Consolidate related routine problems.
- Send consequential escalations promptly through the authorized route.
- Preserve the full audit trail.

If an owner channel requires an unavailable connection or account choice, complete independent implementation and identify that exact dependency. Do not silently substitute a different recipient or channel. Do not claim proactive communication is complete until delivery is demonstrated.

7. SHOW THE RIGHT TIMELINES

Keep separate:
- Coordinator implementation/integration time.
- Scheduling repair time.
- Planning-system readiness.
- Research-system readiness.
- Individual business-plan or commercial-execution timelines.

Use measured durations, dependency order, actual capacity and observed repair throughput.

Report uncertainty and sample sizes. Queue clearance, deployment completion and one passing example cannot stand in for system readiness.

When a forecast is unsupported, identify the exact missing measurement and smallest useful calibration. Never manufacture an expected date by multiplying an arbitrary interval.

8. SUPERVISE THE COORDINATOR WITHOUT DUPLICATING IT

Use the execution system’s independent supervision to detect:
- Coordinator inactivity.
- Missing or stale team reports.
- Unacknowledged findings.
- Missed handoffs.
- Failed or missed owner updates.
- Repairs that complete without resuming affected work.

Preserve coordination state across session termination, service restarts and deployments.

The coordinator’s recovery must not depend entirely on its own reasoning session remaining alive. Extend the existing supervision and failure mechanisms rather than adding recursive layers of coordinators.

9. VERIFY THE WHOLE OPERATION

Use representative workflows from both glass balls.

Demonstrate:
- A governing objective produces appropriate coordinated work.
- A team reports a problem.
- The coordinator routes it to the correct investigator.
- The responsible owner repairs or accurately blocks it.
- Verification reaches the coordinator.
- The original work resumes.
- The owner receives an accurate update through the actual delivery channel.

Also exercise:
- A team going silent.
- A dependency completing while the coordinator is offline.
- Duplicate or out-of-order status events.
- Conflicting reports.
- A rejected instruction/referee verdict.
- A failed notification.
- A restart between report generation and delivery.
- An individual example being incorrectly offered as system completion.
- An audit finding remaining unresolved despite a task being marked complete.

Use controlled environments for disruptive tests and safe authorized work for production verification. Label synthetic evidence clearly.

Have an independent evaluator inspect the original assignment, actual operating paths and observed outcomes. Resolve consequential findings.

COMPLETION

Do not report DONE until:
- One shared coordinator is integrated with both glass balls and their existing support systems.
- Responsibilities and handoffs are explicit and exercised.
- Instruction/referee decisions are enforced.
- Problems reach their responsible owners and remain tracked through resolution.
- Interrupted coordination resumes correctly.
- Periodic and on-demand owner communication works through a verified channel.
- Reports distinguish actual goal progress from supporting activity.
- Production evidence demonstrates the complete journeys.
- The original authorized planning and research work is advancing afterward.

Return:
- Existing owners reused and any open-source foundation adopted.
- The actual governing objectives.
- Integration and production evidence.
- Communication channel and reporting configuration.
- Current work, remaining problems, owners and next actions.
- Timelines with their measurement basis.
- Any exact unresolved authority or capability dependency.

No new spending, paid infrastructure, account creation, outside customer contact or commercial execution is authorized. Internal progress reporting to the owner through an existing authorized channel is within scope. Continue all independent useful work when one dependency is blocked.
