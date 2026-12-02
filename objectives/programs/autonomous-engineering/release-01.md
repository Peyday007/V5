OBJECTIVE: AUTONOMOUS ENGINEERING AND SYSTEM MAINTENANCE

Build, incubate, evaluate and progressively authorize a single autonomous engineering system capable of assuming responsibility for the maintenance, correction, integration and continuous improvement of Brain and its existing teams.

The ultimate purpose is to eliminate the owner's need to individually diagnose problems, coordinate engineering sessions, transfer prompts, supervise repairs and repeatedly discover incomplete implementations.

The owner should eventually communicate with one system that manages the underlying engineering responsibilities.

This is not authorization to immediately assume that responsibility. The system must earn it through demonstrated competence.

There are two equally important objectives:

A. ACTUAL CAPABILITY
The system must independently perform useful engineering work, diagnose unfamiliar failures, implement corrections, verify outcomes and manage multiple engineering responsibilities.

B. DEMONSTRATED CAPABILITY
The system must continuously provide sufficient evidence for us to determine whether it can reliably perform those responsibilities, how much of its intended scope it can handle, where it remains incapable, and whether it has credible potential to assume the remaining responsibilities.

Neither objective is secondary.

Visibility, evaluation, reporting and capability measurement must exist alongside engineering execution from the beginning. Do not build the engineering system first and postpone establishing whether it actually works.

==================================================
1. ESTABLISH INFRASTRUCTURE AND FEASIBILITY FIRST
==================================================

Before committing to substantial implementation, establish the available infrastructure and demonstrate that the necessary execution mechanisms are accessible.

Inspect existing:

- Server-side models and inference infrastructure.
- GPU and free-model capacity.
- GitHub repositories and permissions.
- Engineering execution environments.
- Claude Code subscriptions and routine dispatch.
- Existing engineering agents.
- Factory and scheduling systems.
- Black-box evaluation mechanisms.
- Independent referee.
- Failure memory and correction mechanisms.
- Testing, deployment and production verification infrastructure.
- Coordinator and operator capabilities.

Determine what can be reused and what is genuinely missing.

Establish whether an independent engineering server can:

- Read Brain's repositories.
- Understand relevant code and dependencies.
- Modify code in isolated branches.
- Execute tests.
- Investigate failures.
- Submit pull requests.
- Inspect CI results.
- Evaluate actual changes.
- Commission additional engineering work.
- Verify deployed behavior.
- Continue work without manual prompt transfer.

Do not assume that the availability of a model or server establishes engineering competence.

Do not assume that existing Claude dispatch establishes autonomous delegation.

Identify actual infrastructure blockers immediately.

Prefer existing infrastructure. Do not purchase additional capacity or introduce paid API dependencies without explicit authorization.

==================================================
2. FIRST IMPERATIVE: SERVER-SIDE ENGINEERING
==================================================

Establish whether our existing server-side intelligence can independently perform meaningful software engineering without Claude.

This is an initial feasibility gate, not a later evaluation.

Use small but representative broken systems and isolated copies of actual Brain defects.

Give the engineering system the intended observable outcome without providing the diagnosis or implementation solution.

Require it to independently:

- Understand the objective.
- Inspect the relevant implementation.
- Discover the defect.
- Identify its underlying cause.
- Determine an appropriate correction.
- Implement the correction.
- Execute meaningful tests.
- Evaluate whether the intended outcome has been restored.
- Recognize incomplete or unsuccessful corrections.
- Change its approach when necessary.
- Continue until the outcome is demonstrated or a genuine blocker is established.

Measure:

- Problems attempted.
- Problems independently diagnosed.
- Problems independently corrected.
- First-attempt success rate.
- Eventual success rate.
- Incorrect diagnoses.
- Incomplete repairs.
- Regressions introduced.
- False declarations of completion.
- Time to diagnosis.
- Time to verified correction.
- Compute consumption and cost.
- Owner intervention required.

Distinguish actual engineering competence from the ability to produce plausible explanations, recommendations or code.

Do not use Claude to silently rescue these independent server-side tests.

If the server-side models cannot perform adequate engineering, establish exactly which capabilities they lack.

==================================================
3. SECOND IMPERATIVE: AUTONOMOUS CLAUDE DELEGATION
==================================================

Independently establish whether the server can use Claude Code as an engineering resource without requiring the owner to manually transfer prompts.

Use existing subscription-based Claude execution mechanisms where supported and authorized.

Do not assume paid API access is required.

Verify actual supported access, permissions, usage limits and automation mechanisms.

Demonstrate the complete delegation cycle:

- Server identifies an engineering problem.
- Server determines that delegation is appropriate.
- Server constructs an adequate engineering assignment.
- Server submits the assignment to Claude Code.
- Claude performs the engineering work.
- Server receives the actual results.
- Server inspects code changes and test evidence.
- Server identifies incomplete or incorrect work.
- Server automatically constructs and submits follow-up assignments.
- Server verifies the final observable outcome.
- Server records the completed correction.

The owner must not manually diagnose the problem, construct the engineering prompt, transfer it, retrieve the response or determine the next assignment.

Test cases where Claude's first response:

- Misunderstands the objective.
- Produces an incomplete implementation.
- Fixes a symptom instead of the underlying cause.
- Introduces another defect.
- Incorrectly declares completion.
- Requires additional investigation.

Establish whether the server can recognize these situations and continue directing the work.

Measure delegated engineering competence separately from independent server-side engineering competence.

A server that cannot independently solve difficult programming problems may still be suitable if it can competently manage stronger engineering agents.

However, successful delegation requires demonstrated judgment, not merely automated prompt submission.

==================================================
4. SELECT THE ENGINEERING ARCHITECTURE FROM EVIDENCE
==================================================

Use the initial experiments to determine which operating model is justified:

A. Server-side intelligence performs most engineering independently.

B. Server-side intelligence manages engineering while Claude performs most implementation.

C. Hybrid operation, with inexpensive server-side models performing suitable work and Claude handling more difficult assignments.

Do not select an architecture based solely on theoretical model capability.

Compare actual:

- Engineering success rates.
- Diagnostic accuracy.
- Verification accuracy.
- Ability to manage unsuccessful attempts.
- Cost per verified correction.
- Time per verified correction.
- Owner intervention.
- Available execution capacity.

Select the architecture that offers the strongest sustainable autonomous engineering performance.

If none demonstrates adequate potential, report that conclusion directly before expanding implementation.

Do not spend several days building an elaborate system around an unproven engineering capability.

==================================================
5. INCUBATION ENVIRONMENT
==================================================

Establish an isolated incubation environment where the engineering system can develop and demonstrate competence before receiving broad production authority.

Reuse existing repositories, environments, black-box mechanisms and engineering infrastructure wherever appropriate.

The environment must support realistic engineering work without exposing Brain's production systems to uncontrolled changes.

The incubation process must include:

A. SMALL CONTROLLED PROBLEMS

Use representative software systems with independently established defects.

Cover:

- Incorrect logic.
- Missing functionality.
- Broken integrations.
- Incomplete implementation.
- Incorrect acceptance conditions.
- Scheduling failures.
- Invalid state transitions.
- Failed handoffs.
- Incorrect reporting.
- Semantic objective drift.

B. BLIND PROBLEMS

Provide only the intended outcome.

Do not reveal the underlying defect, affected files or expected solution.

Determine whether the system can independently discover what is wrong.

C. MULTIPLE SIMULTANEOUS PROBLEMS

Introduce several unrelated defects across different systems.

Determine whether it can:

- Discover multiple problems.
- Prioritize appropriately.
- Allocate engineering resources.
- Execute independent repairs concurrently.
- Preserve dependencies.
- Avoid abandoning unresolved requirements.
- Maintain an accurate understanding of overall progress.

D. MISLEADING SUCCESS

Create situations where an initial correction appears successful but does not satisfy the complete objective.

Determine whether the system recognizes the incomplete outcome and continues working.

E. UNFAMILIAR PROBLEMS

Evaluate against defects and systems not used during development.

Establish whether its engineering capability generalizes rather than merely reproducing solutions to known examples.

F. ACTUAL BRAIN PROBLEMS

As soon as the system demonstrates meaningful competence, introduce genuine unresolved Brain defects in isolated environments.

Incubation should progressively produce useful engineering work.

Do not prolong synthetic evaluation unnecessarily when real defects can safely provide stronger evidence.

==================================================
6. THE COMPLETE ENGINEERING RESPONSIBILITY
==================================================

The eventual system must be capable of managing the full engineering lifecycle.

Its responsibility includes:

- Understanding governing objectives.
- Detecting discrepancies between intended and actual behavior.
- Identifying failures without waiting for the owner.
- Investigating underlying causes.
- Selecting appropriate corrections.
- Assigning work to suitable engineering resources.
- Performing engineering directly when appropriate.
- Managing delegated engineering.
- Testing actual outcomes.
- Detecting incomplete repairs.
- Correcting regressions.
- Verifying production behavior.
- Preserving previously demonstrated capabilities.
- Continuing unresolved work.
- Monitoring for recurrence.
- Improving its own engineering methods.

The system must address both individual defects and recurring foundational failure mechanisms.

When a recurring mechanism is discovered, correct the mechanism rather than repeatedly treating its individual manifestations.

For every foundational defect, establish:

- What failed.
- Why it failed.
- Why existing mechanisms failed to prevent or correct it.
- What correction addresses the underlying cause.
- What evidence demonstrates resolution.
- What prevents recurrence.

==================================================
7. EXISTING TEAMS AND SYSTEMS
==================================================

The eventual responsibility includes maintaining and improving:

- Planning glass ball.
- Opportunity glass ball.
- Instruction-fidelity system.
- Independent referee.
- Failure memory and repair system.
- Research toolkit.
- Scheduling and execution system.
- Coordinator.
- Black-box evaluation mechanisms.
- Engineering infrastructure.
- Relevant integrations between these systems.

Do not unnecessarily replace functioning components.

Do not create another specialized team whenever an existing team fails.

Determine why the existing responsibility was not fulfilled and correct that mechanism.

The autonomous engineering system should consolidate accountability while preserving useful specialization.

It must eventually be capable of repairing the referee, failure system and other mechanisms that currently supervise Brain.

Those systems must not be treated as inherently correct simply because they were designed to enforce correctness.

==================================================
8. PREVENT PREMATURE COMPLETION
==================================================

A recurring historical failure has been accepting implementations that satisfy component tests while failing their actual system-wide responsibilities.

Address this directly.

For every engineering assignment:

- Preserve the complete governing objective.
- Identify all material responsibilities and execution paths.
- Establish observable acceptance conditions.
- Verify actual behavior rather than relying on implementation descriptions.
- Test ordinary operation.
- Test deliberately unfavorable conditions.
- Test attempted bypasses.
- Test unfamiliar cases.
- Verify integration with downstream systems.
- Verify that previously working behavior remains intact.

Use existing black-box and referee mechanisms wherever suitable.

Do not create another redundant reviewer simply because an existing mechanism has shortcomings.

Where possible, use objective behavioral experiments rather than relying exclusively on model judgments.

For example:

- Introduce a stranded task and observe whether it gets executed.
- Introduce an invalid plan and observe whether publication is blocked.
- Introduce a broken handoff and observe whether the downstream system eventually receives and consumes the result.
- Introduce a failure and observe whether it becomes verified corrective work.

Deliberately introduce controlled defects into isolated environments to determine whether acceptance tests actually detect the failures they claim to prevent.

The implementation agent must not be able to silently weaken acceptance conditions, remove failing tests or redefine the objective to manufacture success.

Changes to acceptance criteria require separate scrutiny and preserved evidence.

==================================================
9. CONTINUOUS ENGINEERING
==================================================

The system must demonstrate that it can continue productive engineering without the owner repeatedly prompting it.

It should independently:

- Discover unresolved work.
- Select the next useful action.
- Perform or delegate that action.
- Evaluate the result.
- Generate follow-up work.
- Continue when an attempted solution fails.
- Reprioritize when new information changes the situation.
- Work on independent problems concurrently.
- Resume interrupted work.
- Recognize when a different approach or stronger model is necessary.

Avoid endless repetition of unsuccessful approaches.

A failed attempt must produce information that informs the next attempt.

If an approach repeatedly fails, investigate why, change the strategy, delegate to a more suitable resource or establish a genuine blocker.

Do not confuse continuous activity with continuous progress.

Demonstrate unattended operation through actual engineering outcomes.

Use existing execution infrastructure wherever possible.

Ensure that ordinary process failures do not permanently stop engineering work.

==================================================
10. VISIBILITY IS A FIRST-CLASS REQUIREMENT
==================================================

From the beginning, provide owner-facing visibility into actual capability and actual progress.

Do not postpone reporting until the engineering system is built.

Do not report only tasks, tokens, leases, workers, pull requests or model calls.

The owner needs to understand what the system can actually accomplish.

Every progress report must answer:

- What problems did it discover?
- What problems did it independently diagnose?
- What problems did it actually fix?
- Which corrections were independently verified?
- What did it fail to fix?
- Why did it fail?
- What is it doing about those failures?
- What engineering capabilities have been demonstrated?
- What capabilities remain unproven?
- What responsibilities can it safely assume today?
- What responsibilities can it not yet assume?
- What changed since the previous report?
- Is its engineering competence improving?
- Is owner intervention decreasing?
- What is the next meaningful capability milestone?
- How long is the remaining work expected to take?

Provide cumulative totals and comparative results over time.

Separate independent server-side work from Claude-delegated work.

Report both successful and unsuccessful experiments.

Maintain a capability matrix showing:

- Capability.
- Tested scope.
- Number of representative attempts.
- Verified successes.
- Failures.
- Owner interventions.
- Remaining limitations.
- Current authorization level.
- Evidence supporting the assessment.

Distinguish verified facts, derived conclusions, estimates and unknowns.

Do not infer competence from architectural completeness.

Do not claim improvement merely because new mechanisms were implemented.

Provide regular reports at the existing owner-selected cadence and on-demand reports.

Immediately surface consequential blockers that materially change feasibility, cost or the expected completion timeline.

==================================================
11. ESTABLISH WHETHER THIS IS A LONG-TERM SOLUTION
==================================================

This is one of the two central objectives.

We need to determine whether the system has credible potential to assume responsibility for the remaining engineering problems across Brain.

Do not simply demonstrate that it can fix several small bugs and then declare that it can maintain everything.

Construct a responsibility map covering the full intended scope.

For every responsibility, determine:

- Whether it has been demonstrated directly.
- Whether related capabilities have been demonstrated.
- Whether the demonstrated capability reasonably transfers.
- What evidence supports that transfer.
- What important differences remain.
- What additional experiment would resolve the uncertainty.
- Whether any missing prerequisite prevents it from assuming the responsibility.

Evaluate its ability to handle:

- Small implementation defects.
- Complex cross-system failures.
- Incorrect system design.
- Missing capabilities.
- Broken integrations.
- Semantic instruction violations.
- Incorrect verification.
- Poor research intelligence.
- Poor planning intelligence.
- Scheduling and resource-allocation failures.
- Its own unsuccessful engineering strategies.
- Failures in systems responsible for detecting failures.

Determine whether its limitations are:

- Correctable implementation defects.
- Insufficient tools or permissions.
- Insufficient engineering knowledge.
- Insufficient reasoning capability.
- Inadequate delegation.
- Inadequate verification.
- Resource constraints.
- Fundamental limitations of the selected architecture.

The owner needs an evidence-backed assessment of whether continued investment is justified.

Use one of these conclusions for each major responsibility:

DEMONSTRATED:
The system has independently performed the responsibility under representative conditions.

PROMISING BUT UNPROVEN:
Relevant capabilities have been demonstrated, but important aspects remain untested.

BLOCKED BUT FIXABLE:
A specific correctable limitation prevents the responsibility from being fulfilled.

NOT CURRENTLY VIABLE:
The available evidence does not support the proposed approach.

UNKNOWN:
There is insufficient evidence to make a defensible determination.

Do not manufacture confidence percentages.

Do not promise that every conceivable future defect can be repaired.

The required outcome is credible demonstrated ability to independently begin, sustain and complete meaningful engineering across unfamiliar problems, together with evidence establishing the boundaries and expansion potential of that capability.

==================================================
12. GRADUAL TRANSFER OF RESPONSIBILITY
==================================================

The system earns authority through demonstrated competence.

LEVEL 0: FEASIBILITY

Demonstrate infrastructure access, independent engineering and autonomous delegation.

LEVEL 1: CONTROLLED ENGINEERING

Independently repair representative defects in isolated environments.

LEVEL 2: GENERALIZED ENGINEERING

Handle unfamiliar defects, unsuccessful first attempts and multiple simultaneous responsibilities.

LEVEL 3: REAL BRAIN ENGINEERING

Independently investigate and repair actual Brain defects through isolated branches and existing verification processes.

LEVEL 4: LIMITED MAINTENANCE AUTHORITY

Assume responsibility for a defined Brain subsystem under controlled production permissions.

Demonstrate detection, correction, verification and continuing maintenance.

LEVEL 5: MULTI-SYSTEM MANAGEMENT

Manage engineering responsibilities across multiple existing teams and their integrations.

Demonstrate that unresolved problems do not disappear between teams.

LEVEL 6: GENERAL ENGINEERING ACCOUNTABILITY

Assume broad responsibility for maintaining and improving Brain, within explicitly authorized permissions and resource limits.

The owner should communicate primarily with this system rather than individually supervising every underlying team.

Graduation must depend on demonstrated outcomes.

Do not automatically advance because a certain number of hours have passed, an implementation was deployed or an arbitrary test count was reached.

Do not unnecessarily delay useful work when competence has already been established for a limited responsibility.

==================================================
13. EFFICIENCY AND TIME
==================================================

This must not become another prolonged infrastructure project that produces little useful engineering.

Optimize for the earliest demonstration of genuine autonomous engineering competence.

Before substantial implementation:

- Establish existing capabilities.
- Identify missing prerequisites.
- Estimate the work required for the initial feasibility experiments.
- Establish which experiments can run concurrently.
- Identify the earliest point at which real Brain defects can be assigned safely.

Provide separate estimates for:

- Initial feasibility determination.
- First independently verified repair.
- First successful autonomous Claude delegation.
- First successful unfamiliar repair.
- First successful multi-problem engineering assignment.
- Limited responsibility for an actual Brain subsystem.
- Broader engineering accountability.

Base estimates on actual work, dependencies, capacity and observed performance.

Revise estimates when evidence changes.

Do not substitute historical release cadence for actual critical-path analysis.

Do not wait until the entire system is complete before producing useful repairs.

If the architecture demonstrates insufficient potential, identify that early rather than continuing to build around it.

==================================================
14. AUTHORITY AND SAFETY
==================================================

Initially operate in isolated environments and branches.

Preserve existing production systems and governing objectives.

Do not introduce uncontrolled production modifications.

Use existing CI, verification and deployment controls.

Do not silently grant yourself additional permissions.

Do not authorize commercial spending, outside contact, paid API usage or additional infrastructure purchases without owner approval.

Do not modify governing objectives or acceptance standards to make performance appear better.

Expansion of production authority must be justified by demonstrated competence and explicit authorization.

==================================================
15. INITIAL DELIVERABLE AND EXECUTION
==================================================

Begin by establishing the actual available infrastructure and the shortest path to the initial capability experiments.

Then execute those experiments.

The first substantive report must contain:

1. What infrastructure already exists.
2. What infrastructure is missing.
3. Whether independent server-side engineering works.
4. Whether autonomous Claude delegation works.
5. Actual defects attempted and their outcomes.
6. Whether the system recognized and corrected unsuccessful attempts.
7. Whether it can independently continue engineering.
8. The strongest demonstrated capabilities.
9. The most consequential remaining limitations.
10. The recommended architecture based on evidence.
11. Whether the project currently demonstrates credible long-term potential.
12. The fastest defensible path to expanded responsibility.
13. Estimated remaining time and resource requirements.

Report supported findings as they become available.

Do not wait until the entire incubation process is complete before informing the owner of consequential results.

Continue independently executable work within authorized limits.

The ultimate success condition is not the existence of another engineering team.

It is demonstrated autonomous engineering capability that progressively removes the owner's need to personally maintain and coordinate Brain's individual systems.

Actual engineering capability and continuous evidence of that capability must remain inseparable throughout development.
