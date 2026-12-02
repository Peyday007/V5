# The instruction team across both glass balls (release 05)

Owner text: `release-05.md` (verbatim). One shared instruction registry (`owner_intents`, snapshot
`objectives/intents/registry.json`), one referee and gate (`server/services/intent/gate.ts`), one failure memory
(`M-INSTRUCTION-DRIFT`). Nothing here is a second registry, referee or coordinator. Updated 2026-12-02 (UTC).

## Governing objectives (read from the registry, not restated)

| glass ball | governing intent | version / digest | source |
|---|---|---|---|
| Planning | `INT-PLANNING-SYSTEM` | v2, `5ee846a62f10…` | `objectives/programs/planning-system/release-02.md` |
| Planning readiness standard | `INT-PLANNER-READINESS` | v2, `0cfb9f16b287…` | `objectives/programs/instruction-fidelity/release-01.md` (owner correction) |
| Opportunity research | `INT-RESEARCH-SYSTEM` | v1, `1e5ad32df3f0…` | `objectives/programs/research-system/release-01.md` §1 |

Individual goals keep their own terms. `INT-FINANCIAL-90` is conditional ("if a goal explicitly requires a defensible
90% likelihood …"), so it imports nothing into either system; a goal's acceptance floor is read only from its own words
or contract (`requiredProbabilityFor`). No registry discrepancy was found that needed a repair.

## Boundaries and what controls them

Fail-closed means: a REFUSE, or an objective/referee that cannot be read, holds that one transition with its reason
recorded, routes it to failure memory, keeps the work, and lets independent work continue.

**Research** (`INT-RESEARCH-SYSTEM`):
- **Funnel dispatch** — gate: `transition` in `runResearchFunnel`. Fail-closed; a held pass dispatches nothing (`RESEARCH_FUNNEL_HELD`).
- **Fragment dispatch** — gate: stamp + `transition` at `createFragments`. Fail-closed (`FragmentDispatchHeld`).
- **Handoff to planning** — gate: `handoffTransition`. Fail-closed; an opening with no payer or no mechanism is withheld.
- **Evidence acceptance** — gate: `acceptanceTransition`. Fail-closed; a stale stamp is refused (`AcceptanceHeldError`).
- **Packet completion and report claims** — gate: `transition` and `judgeClaim`. Fail-closed; an example or activity count is not system progress.
- **Selection** — the goal's own terms (`goalSelectionTerms`). Unreadable terms hold that goal's pass (`GOAL_TERMS_UNREADABLE`).

**Planning** (`INT-PLANNING-SYSTEM`):
- **Contract** — gate: `refereeHold`. Fail-closed.
- **Revision submission** — gate: `intentGate` before review. **New in release 05:**
  - A REFUSE becomes the check problem `INSTRUCTION_REFUSED`; an unreadable intent becomes `INSTRUCTION_UNREADABLE`.
  - The revision is kept but never reviewed, and a `PLANNING_HELD` event is recorded. Before this release the verdict was only returned to the caller.
- **Research verification dispatch and acceptance** — gate: `refereeHold`. Fail-closed.
- **Review dispatch and recorded review** — gate: `refereeHold` and `referee`. Fail-closed.
- **Research handoff decisions** — gate: governing intent + `refereeHold`. **New in release 05:**
  - Each decision carries the intent it was made under.
  - An opening is ADOPTED only into a revision that carries the current stamp; otherwise it is DEFERRED with the referee's reason, recorded once.
  - An unreadable intent leaves the decisions undecided and routes the dependency.
  - A failure is routed to failure memory instead of `console.warn`.
- **Continuation dispatches (research / continue / stop review)** — gate: `refereeHold`. Fail-closed; queued work is kept.
- **Finalize / publish** — gate: `intentGate` + `referee` + stale-contract check. Fail-closed.
- **Report claims (progress, planner ready)** — gate: `intentGate`. Fail-closed; a claim with no verdict is withheld or held.

**Deliberately unchanged:** a published plan is not retracted when the intent cannot be read (`intentDrift(…, null)`).
The transitions that need the intent hold on their own; retracting on an outage would replan every goal on a database
blip. A changed intent does make it stale.

**Not gated, and why:** `admitRoutes`, `linkOpening` and `runBrain` record inputs and calculations, not decisions. Each
is consumed only through a gated boundary (revision submission, review, finalize).

## Evidence

- **Synthetic (tests):**
  - `tests/sessionPlanningPath.test.ts` (release 03 + release 05 blocks).
  - `tests/researchInstructionIntegration.test.ts`, `researchFunnelRepairs`, `researchEvaluatorRepairs`, `researchRelease04Probability`.
- **Production:**
  - Research: Admin `research enforce` runs 46789805004 (the $10,000 goal) and 46789552856 (the starter goal), 15 PROBE PASS each, 2026-12-02 01:46 UTC.
  - Planning: Admin `planning enforce` after this release (recorded below).

## Independent evaluation (2026-12-02)

An independent evaluator read the owner text, the PR #1491 diff and the gate, and returned one consequential finding,
which is fixed in 734c1fd:

- **The finding.** A revision refused at submission still became the continuation's current revision. A refused
  NO_PLAN citing missing authority made the goal BLOCKED on owner authorization, which is the conflict the gate had
  refused, and no repair was queued.
- **The fix.** The continuation now reads `INSTRUCTION_REFUSED` / `INSTRUCTION_UNREADABLE` as structural defects
  before the NO_PLAN and authority branches, so the existing `REPAIR_STRUCTURE` route corrects the revision.
- **The test.** A refused NO_PLAN continues ACTIVE with `REPAIR_STRUCTURE`, with no authority request and no stop.

Minor findings fixed in the same commit:
- Handoffs are not adopted into a gate-held revision.
- An unreadable-intent hold on handoffs is recorded once per outage.
- The execution-authority construction check no longer refuses a NO_PLAN that names its gap as missing evidence.
- The planning probe now:
  - validates the invented floor without storing anything;
  - asserts the specific violation codes;
  - reports NOT_SHOWN instead of passing on an empty set;
  - fails on unbound open items.

**Left as recorded:**
- The submit gate reads the problem count from before the forecast. That affects only the displayed structural
  reading, never the verdict.
- The probe's own refusals are written to failure memory under `probe:` work refs on the probed goal.

## Parallel delivery by the planning session (coordinated through the record, not waited on)

7fed502 (#1492) extends the same shared gate to research launches:
- `startNeedWork` / `startDependentWork` / path research run only where a goal they serve admits them by its own terms.
  Shared discovery that no goal links proceeds, and unreadable terms hold the launch.
- A fragment produced under a superseded research objective is blocked at acceptance, so the packet's repair re-creates it.
- Opportunity creation is judged under `INT-RESEARCH-SYSTEM`.
- Route proposal holds when a goal's exclusions cannot be read.

It complements the boundaries above and does not duplicate them.

## Production verification (serving 173c097, Deploy 46799720692, Fly success)

- **Planning, `planning enforce` on wst_2e937999ee3e4a83a7bb** (run 46804584935): ADMIN OK.
  - Objective resolved: INT-PLANNING-SYSTEM v2 with readiness standard INT-PLANNER-READINESS v2. No floor is imported.
  - Held or refused: a stale binding, an example offered as the system (EXAMPLE_AS_SYSTEM), a deployment offered as the
    outcome (DEPLOYMENT_AS_OUTCOME), and an invented 90% floor.
  - A compliant transition was allowed.
  - 2 of 2 open items were bound to the current objective.
  - 3 refusals were recorded in failure memory as PREVENTED.
- **Planning, same probe on wst_5e3a85b8ae854e2a9cc4** (run 46805408977): ADMIN FAIL, on purpose.
  - Every refusal probe passed.
  - 2 open planning items carried no binding. The follow-up PR retires such verifications.
- **Research, `research enforce` on wst_5e3a85b8ae854e2a9cc4** (run 46805151667): 15 of 15 PROBE PASS on the released code.
- **`routines trace`** (run 46805270185, query fix live):
  - executable 2, eligible surfaces 9, active 5, target 12.
  - 200 dispatchable RESEARCH_PACKET bins (190 PLAY_RESEARCH, 10 GRUNT), all `PENDING:NO_SURFACE_SERVES_THIS_PROJECT`, every
    project NOT_SERVED. No enabled Routine's worker is a member of those projects.
  - This is the earliest stage for F-10. Owner: the scheduling/execution session (fleet membership). Next action: grant
    the enabled Routine workers membership of the projects holding those bins, or retire the PLAY_RESEARCH bins as obsolete.
