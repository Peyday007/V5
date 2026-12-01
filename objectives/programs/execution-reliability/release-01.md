ROOT ASSIGNMENT: DEPENDABLE SCHEDULING, EXECUTION AND RECOVERY

Work in Peyday007/V5 against the current canonical production branch.

Build and integrate one shared execution-reliability system for the planning and research/money-finding glass balls. Extend existing owners wherever possible.

This is an implementation assignment. Carry it through appropriate testing, merge, deployment and production verification under existing authority.

OUTCOME

Useful, authorized work must reliably reach eligible workers, execute, deliver its results to the correct consumer and advance its dependencies.

Ordinary interruptions must recover automatically. Permanent defects must enter the existing repair process, preserve unfinished work, and resume it after repair.

The owner must not repeatedly discover idle workers, stranded tasks, missing handoffs or broken continuation and manually restart them.

Preserve each glass ball’s governing objective. Scheduling success does not mean the planning or research objective itself is complete.

HISTORICAL FAILURE PATTERNS

Inspect the preserved records and current implementation. Previously observed failures include:
- Recovery or research-allocation passes repeatedly deferred under persistent database pressure.
- Hundreds of repeated dispatch attempts against workers/projects that could not become eligible without a configuration change.
- Watchdogs counting work as executable that the dispatcher correctly refused.
- Sessions arriving but being rejected because their identities or capabilities were recorded incorrectly.
- Legitimate refusals misclassified as no-shows, causing quarantine.
- Crashed workers or expired leases retaining ownership.
- Work marked complete without its result reaching the next stage.
- Completed dependencies failing to wake subsequent work.
- Continuation depending on one Claude session remaining alive.
- “Continuous” repairs verified through a trigger, component test or deployment rather than interrupted-work recovery through the complete journey.

Treat historical observations as evidence to investigate, not proof that their old causes remain live.

1. FIND THE EARLIEST CURRENT BREAK

Trace representative planning and research work through:

goal → task → eligibility → dispatch → worker arrival → claim/lease
→ execution → accepted result → downstream consumption → next action.

Identify the actual owner, stored state, trigger, failure handling and evidence at every boundary.

Inspect existing dispatch, queue, bins, leases, continuations, watchdogs, capacity controllers, effects engine, failure memory, release coordination and goal operator.

Relevant starting points include:
- server/services/dispatch/
- server/services/bins/
- server/services/engineering/watchdog.ts
- server/services/russell/loop.ts
- server/services/factory/
- server/services/failureMemory/
- planning and research continuation/handoff owners.

When a concrete reversible cause is found, apply the smallest repair and retry the real journey before proposing broader architecture.

Do not spend the assignment merely documenting defects or adding another monitor that cannot act.

2. SELECT ONE EXECUTION FOUNDATION

Assess whether the existing machinery can provide the required guarantees.

Existing open-source candidates, if replacing a deficient mechanism would materially reduce custom code:
- https://github.com/temporalio/temporal
- https://github.com/temporalio/sdk-typescript
- https://github.com/dbos-inc/dbos-transact-ts

Check current official documentation before adopting one.

Make and record the engineering decision: retain and repair the existing foundation, or replace a clearly identified part with one selected foundation.

Evaluate migration effort, operational burden, database contention, durable recovery, worker compatibility, observability and actual required infrastructure. Do not assume installing a workflow library fixes Brain-specific admission, priorities or handoffs.

Do not install competing schedulers. A replacement must have an explicit ownership transfer and a safe migration for unfinished work.

3. ENFORCE THE COMPLETE TASK LIFECYCLE

Every unfinished task must have a truthful, recoverable disposition:
- eligible and ready for dispatch;
- actively owned by a live worker;
- durably waiting on a named dependency with a wakeup and fallback reconciliation;
- undergoing bounded recovery or an active repair;
- blocked on a specific unavailable authority/resource, with a resolution condition.

A task may not silently disappear between these states.

Implement or repair:
- Consistent eligibility rules shared by dispatch and monitoring.
- Worker identity, project access, capability and independent-review eligibility checks.
- Durable dispatch and acknowledgement tracking.
- Atomic ownership, fencing, heartbeats, checkpointing and expired-lease recovery.
- Correct classification of arrival, refusal, provider failure, worker failure and no-show.
- Reliable result delivery and explicit downstream consumption.
- Durable dependency wakeups and reconciliation of missed events.
- Restart/deployment recovery without repeating accepted work.
- Controlled retries with backoff and a reason each retry could succeed.
- Waiting for a prerequisite change instead of repeatedly attempting an unchanged impossibility.

A successful trigger is not a worker arrival. An arrival is not task completion. Task completion is not downstream consumption.

4. PROTECT PROGRESS UNDER LOAD

Use actual eligible capacity and bottleneck measurements.

Prevent expanding discovery or repeated impossible dispatches from starving verification, handoffs, continuation and recovery.

Essential recovery must retain an operating path under ordinary database or workload pressure. Its survival cannot depend entirely on the stalled session or overloaded loop it supervises.

Use a small independent supervision path or strengthen the existing one. Independence does not require duplicating the entire scheduler.

Detect when supervision itself stops running.

Preserve authorized priorities, fairness, resource limits and external permissions. Do not maximize worker occupancy at the expense of useful accepted throughput.

5. CONNECT AUTOMATIC REPAIR

Use the existing failure system to detect, classify, investigate, route and verify execution defects.

Transient failures should recover automatically where safe. Permanent failures require a changed input, configuration, dependency or implementation; repeating them is not repair.

After repair, automatically resume the original affected work and verify that the formerly broken transition now succeeds.

Bound repeated unsuccessful recovery. Change strategy or escalate with evidence when autonomous work cannot resolve the cause.

Do not treat a timeout or lost acknowledgement as proof that an external effect did not occur. Use the existing effects engine, stable idempotency keys and reconciliation. Do not claim exactly-once external effects where the underlying provider cannot guarantee them.

Negative business results are legitimate outcomes, not scheduler failures.

6. CONNECT THE OTHER SHARED SYSTEMS

Instruction team/referee:
Read the applicable current owner objective and authority. Enforce its verdict at relevant transitions. Hold only affected work when enforcement is unavailable or rejects it.

Agent toolkit:
Use existing worker capabilities and research tools where appropriate.

Overall coordinator:
Expose trustworthy task states, dependencies, priorities, capacity, results and repair status. The coordinator selects work toward the objective; this execution system ensures that authorized work actually advances.

Do not create another general reasoning team or replace either glass ball’s planning/research logic.

7. MAKE OPERATION VISIBLE

Extend existing reports with:
- Work ready, running, waiting, recovering, repairing and blocked.
- The next expected transition and its responsible owner.
- Why waiting work cannot run despite available capacity.
- Dispatch-to-arrival, queue, execution, verification and consumption delays.
- Stale leases, missed wakeups, duplicate attempts and stranded results.
- Last successful supervision/recovery pass.
- Recovery attempts, outcomes and unresolved causes.
- Useful accepted-and-consumed throughput.
- Owner interventions required.

Label measured, derived, forecast and unknown figures. Do not count documents, attempts, triggers or smaller backlogs as outcome progress.

Give a defensible integration timeline from measured work and dependencies. Separate implementation/release time from observation time needed to establish dependable operation. Update it when evidence changes.

8. PROVE RECOVERY THROUGH THE COMPLETE JOURNEY

Use the existing historical regressions and materially different planning/research workflows.

In controlled environments, exercise:
- Worker death after claiming work.
- Service restart during unfinished work.
- Lost dispatch acknowledgement.
- Expired lease followed by takeover.
- Duplicate delivery and stale-worker writes.
- Temporarily unavailable connectors/providers.
- Worker identity, access or capability changes.
- Database pressure and capacity exhaustion.
- Missed dependency wakeups.
- Results accepted but not consumed.
- Deployments while work remains unfinished.

Then verify the operating integration on production with safe authorized work. Do not disrupt unrelated live jobs.

For each case establish:
- Work is preserved.
- Recovery occurs automatically within the configured detection/recovery bounds.
- Accepted work is not unnecessarily repeated.
- External effects are reconciled safely.
- Results reach the next stage.
- The original workflow advances without an owner “continue” prompt.
- A genuinely unresolvable condition produces a precise blocker rather than silent inactivity.

Have an independent evaluator inspect the original assignment, actual paths and evidence. Resolve consequential findings. Choose observation duration and coverage based on the failure mechanisms; do not invent a universal reliability percentage.

COMPLETION

Do not report DONE until:
- One accountable execution foundation and lifecycle govern both glass balls.
- The identified consequential execution failures are repaired and rechecked.
- Recovery and downstream consumption are demonstrated.
- Supervision survives ordinary interruptions.
- Existing work resumes toward its original objectives.
- Production reports show the actual operating state.
- Independent evaluation accepts the demonstrated scope.

Return:
- Confirmed causes and general repairs.
- Existing owners reused and any repository adopted.
- Production evidence from both glass balls.
- Remaining limitations and exact unresolved dependencies.
- Measured recovery behavior and required owner interventions.
- Current timeline and next checkpoint if incomplete.

No new spending, paid infrastructure, account creation, outside contact or commercial execution is authorized. Continue all useful work within existing authority; isolate any genuine authorization dependency rather than stopping unrelated work.
