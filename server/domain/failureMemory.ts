/**
 * Brain's shared, permanent failure memory: how it has failed, what each failure taught, which check now stands at
 * the decision where the failure would recur, and what the record says happened since
 * (`objectives/programs/failure-prevention/release-01.md`, the owner's assignment of 2026-12-01).
 *
 * One mechanism serves both glass balls. The planning cycle (`services/planning/sessionPlanning.ts`) and the research
 * cycle (`services/research/researchOperation.ts`, `services/cash/answers.ts`) call the same guard
 * (`services/failureMemory/guard.ts`) at their own entry points, and the engineering preflight and every Factory bin
 * read the same catalog. A lesson is GENERAL — it protects every goal in every cycle it names — or it is scoped to one
 * goal by the run-time row that recorded it; one goal's target, budget, permission or evidence is never a catalog
 * field, so it cannot become another goal's requirement.
 *
 * What lives where:
 *
 *  - **This module (pure, reviewed code):** the failure families, the seeded observations R01–R30 with their evidence
 *    level and sources, the mechanisms they belong to (cause status, invariant, checks and their owners, tests, repair,
 *    reopening conditions), structured matching, the deterministic checks themselves, the classification of a new
 *    failure and its route, and the report. A lesson that lives in code cannot be lost by a database restore, a
 *    compaction or a new session, and its check is the code that enforces it — not a note asking a worker to remember.
 *  - **`failure_events` (migration 166):** what happened at run time — each check's invocations (coalesced per hour),
 *    each prevention, detection, investigation, repair, resumption, reopening and false positive, scoped to a goal
 *    where it belongs. Append-only: status is derived from every row, and a recent window never erases a lesson.
 *
 * Rules kept here, each because the catalog's own observations broke it once:
 *
 *  - matching uses operation, resource, failure code, configuration, lineage and path — never wording alone (R08:
 *    a diagnosis that matched words and the wrong architecture). A text resemblance may be shown as a suggestion; it
 *    never certifies a cause (`certified` is false unless code and operation both match a CONFIRMED mechanism);
 *  - observations, hypotheses, confirmed causes, repairs and demonstrated prevention are separate fields;
 *  - an owner report (R18–R21) is recorded as an owner report, never as verified primary evidence;
 *  - unanswered research is a research outcome, not a software defect — and a "missing evidence" label never hides a
 *    producer that wrote nothing its consumer read (R07, the accepted-but-unconsumed check);
 *  - a confirmed blocker on a live goal reaches engineering on that one goal (`failureMemoryWeaknesses`), while the
 *    statistical detectors keep their thresholds for broad prioritization;
 *  - a lesson is never a blacklist: every mechanism names the conditions that reopen or invalidate it.
 *
 * No model call is made anywhere here: lookup and checking are deterministic and cost no GPU or subscription time.
 */
import { FINDING_ROUTES, TEAMS } from './coordinator.ts';
import type { Weakness } from './improvement.ts';

// ------------------------------------------------------------------------------------- vocabulary

export const FAILURE_FAMILIES = {
  F01: 'Assignment/scope drift',
  F02: 'Intermediate-state versus actual-outcome confusion',
  F03: 'Broken handoffs or inactive execution paths',
  F04: 'Resource pressure and misleading diagnosis',
  F05: 'Capability/configuration mismatch',
  F06: 'Incorrect recovery identity or uncertain effect state',
  F07: 'Evidence changing meaning in calculations or reasoning',
  F08: 'Repairs not retained, consulted or enforced on future work',
} as const;
export type FamilyId = keyof typeof FAILURE_FAMILIES;

export type Cycle = 'PLANNING' | 'RESEARCH' | 'ENGINEERING';
export const ENTRY_POINTS = ['PREFLIGHT', 'ASSIGNMENT', 'ACCEPTANCE', 'MONITORING', 'COMPLETION', 'RECOVERY'] as const;
export type EntryPoint = (typeof ENTRY_POINTS)[number];
export type CauseStatus = 'CONFIRMED' | 'SUSPECTED' | 'UNKNOWN';
/** How the observation is known. An owner report is what the owner said, never independently verified evidence. */
export type EvidenceLevel = 'PRIMARY_RECORD' | 'WORK_RECORD' | 'HISTORICAL_AUDIT' | 'OWNER_REPORT' | 'OBSERVATION';
/**
 * Where a mechanism stands. PREVENTED: a deterministic check refuses the condition before its effect. DETECTED: a check
 * finds it at run time and routes it. TEST_GUARDED: a regression test refuses it in the gate, no run-time reader.
 * OPEN: known, no check yet. UNDIAGNOSED: observed, cause not established.
 */
export type MechanismStatus = 'PREVENTED' | 'DETECTED' | 'TEST_GUARDED' | 'OPEN' | 'UNDIAGNOSED';
export type CheckKind = 'ENFORCED' | 'DETECTS' | 'TEST_GUARD';

export const EVENT_KINDS = ['OBSERVED', 'CHECKED', 'PREVENTED', 'DETECTED', 'ALLOWED', 'INVESTIGATION', 'REPAIRED', 'VERIFIED', 'RESUMED', 'REOPENED', 'INVALIDATED', 'FALSE_POSITIVE'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** The six kinds of failure an investigation distinguishes (assignment, REACTIVE RECOVERY). */
export const FAILURE_CLASSES = [
  'TRANSIENT_INFRASTRUCTURE',
  'CAPABILITY_CONFIGURATION_MISMATCH',
  'BROKEN_SOFTWARE_OR_HANDOFF',
  'INVALID_EVIDENCE_OR_REASONING',
  'NEGATIVE_RESEARCH_FINDING',
  'MISSING_INFORMATION_OR_OWNER_AUTHORITY',
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

// --------------------------------------------------------------------------------- observations

export interface Observation {
  id: string;
  /** As the assignment dated it; "recorded"/"reported" kept where the source says so. */
  when: string;
  families: FamilyId[];
  summary: string;
  evidenceLevel: EvidenceLevel;
  sources: string[];
  mechanismId: string;
  /** Observations of one cascade are one cause, never counted as independent. */
  cascade: string | null;
  causeStatus: CauseStatus;
}

const WR_P = 'objectives/programs/planning-system/WORK-RECORD.md';
const WR_R = 'objectives/programs/research-system/WORK-RECORD.md';
const RUNPOD = 'docs/incidents/RUNPOD-2026-11-15.md';
const LOCK = 'docs/incidents/2026-09-27-factory-tick-lock.md';
const OAUTH = 'docs/incidents/2026-09-27-airyn-connector-refresh.md';
const HANDOFF = 'objectives/programs/failure-prevention/release-01.md';

const O = (id: string, when: string, families: FamilyId[], summary: string, evidenceLevel: EvidenceLevel, sources: string[], mechanismId: string, causeStatus: CauseStatus, cascade: string | null = null): Observation =>
  ({ id, when, families, summary, evidenceLevel, sources, mechanismId, cascade, causeStatus });

/** The thirty seed observations, at the evidence level the assignment gives them. */
export const OBSERVATIONS: readonly Observation[] = [
  O('R01', '2026-09-21', ['F06'], 'JUDGE reply timed out, but the submission had committed; the retry returned ALREADY_RECORDED.', 'OBSERVATION', [HANDOFF, 'CLAUDE.md invariant 26'], 'M-UNKNOWN-EFFECT', 'CONFIRMED'),
  O('R02', '2026-09-26', ['F05'], 'A Factory session built the work but lacked authorization for the destination V5 repository.', 'OBSERVATION', [HANDOFF], 'M-DESTINATION-AUTHORITY', 'CONFIRMED'),
  O('R03', '2026-09-27', ['F04', 'F06'], 'An OAuth replacement response was apparently lost during database contention; token rotation and reconnect state compounded it.', 'PRIMARY_RECORD', [OAUTH], 'M-DB-CONTENTION', 'SUSPECTED', 'DB-2026-09-27'),
  O('R04', '2026-09-27', ['F04'], 'The Factory tick / database lock exhausted connections; a same-SHA restart restored service; the exact lock holder remained unidentified.', 'PRIMARY_RECORD', [LOCK], 'M-DB-CONTENTION', 'SUSPECTED', 'DB-2026-09-27'),
  O('R05', '2026-10-06', ['F03'], 'Seven packets had claimable planning work but no bin, which prevented activation for 17 hours.', 'OBSERVATION', [HANDOFF], 'M-WORK-WITHOUT-ROUTE', 'CONFIRMED'),
  O('R06', 'recorded 2026-10-12', ['F07', 'F01'], 'An audited document existed but only 2/12 fragments passed and it answered the wrong geographic scope.', 'WORK_RECORD', [HANDOFF], 'M-EVIDENCE-SCOPE', 'CONFIRMED'),
  O('R07', 'recorded 2026-10-12', ['F03', 'F02'], 'A research metric read a field written only by another execution path, producing a structurally zero reading.', 'WORK_RECORD', [HANDOFF, WR_R], 'M-PRODUCER-CONSUMER', 'CONFIRMED'),
  O('R08', 'recorded 2026-10-12', ['F01', 'F04'], 'An earlier diagnosis used the wrong project architecture and recommended foundations that already existed.', 'WORK_RECORD', [HANDOFF], 'M-ANSWER-DRIFT', 'CONFIRMED'),
  O('R09', '2026-11-05..15', ['F06', 'F04'], 'A stopped GPU could not restart on an occupied host; relocation was initially missing.', 'PRIMARY_RECORD', [RUNPOD], 'M-STALE-RESOURCE-IDENTITY', 'CONFIRMED', 'RUNPOD-2026-11-15'),
  O('R10', '2026-11-15', ['F04'], 'A stopped-pod proxy 404 was misreported as an authentication failure.', 'PRIMARY_RECORD', [RUNPOD], 'M-MISLEADING-DIAGNOSIS', 'CONFIRMED', 'RUNPOD-2026-11-15'),
  O('R11', '2026-11-15', ['F02'], 'Hourly GPU monitoring remained green despite repeated refused starts.', 'PRIMARY_RECORD', [RUNPOD], 'M-GREEN-WHILE-FAILING', 'CONFIRMED', 'RUNPOD-2026-11-15'),
  O('R12', '2026-11-15', ['F06'], "The old pod's refusal counters affected a replacement pod.", 'PRIMARY_RECORD', [RUNPOD], 'M-STALE-RESOURCE-IDENTITY', 'CONFIRMED', 'RUNPOD-2026-11-15'),
  O('R13', '2026-11-15..16', ['F02', 'F06'], 'Recovery migrated successfully, but the test required restarting the original pod.', 'PRIMARY_RECORD', [RUNPOD], 'M-STALE-RESOURCE-IDENTITY', 'CONFIRMED', 'RUNPOD-2026-11-15'),
  O('R14', '2026-11-21', ['F03', 'F04'], 'Configured routines/Factory capacity was idle beside waiting work.', 'HISTORICAL_AUDIT', [HANDOFF, 'docs/ARCHITECTURE-RECORD.md §98 §118'], 'M-WORK-WITHOUT-ROUTE', 'CONFIRMED'),
  O('R15', '2026-11-21', ['F03', 'F06'], 'Research work was lost to lease expiry, according to the historical audit.', 'HISTORICAL_AUDIT', [HANDOFF], 'M-LOST-HANDOFF', 'SUSPECTED'),
  O('R16', '2026-11-21', ['F04'], 'Flaky CI and merge/deploy overlap wasted release time.', 'HISTORICAL_AUDIT', [HANDOFF, 'scripts/release-wait.ts'], 'M-RELEASE-CONTENTION', 'CONFIRMED'),
  O('R17', '2026-11-21', ['F04', 'F01'], 'Extra compute was discussed while event-loop, admission and release bottlenecks were documented.', 'HISTORICAL_AUDIT', [HANDOFF], 'M-MISLEADING-DIAGNOSIS', 'CONFIRMED'),
  O('R18', 'reported 2026-11-24', ['F07'], 'A bounty was treated as a selling price.', 'OWNER_REPORT', [HANDOFF, 'server/domain/paymentNature.ts (audit 2026-11-23)'], 'M-QUANTITY-MEANING', 'UNKNOWN', 'PLAN-AUDIT-2026-11-24'),
  O('R19', 'reported 2026-11-24', ['F07'], 'One company was counted as many buyers.', 'OWNER_REPORT', [HANDOFF], 'M-QUANTITY-MEANING', 'UNKNOWN', 'PLAN-AUDIT-2026-11-24'),
  O('R20', 'reported 2026-11-24', ['F07'], 'Grants were treated as sales.', 'OWNER_REPORT', [HANDOFF], 'M-QUANTITY-MEANING', 'UNKNOWN', 'PLAN-AUDIT-2026-11-24'),
  O('R21', 'reported 2026-11-24', ['F07'], 'Unrelated offer/HVAC evidence was spliced into an arrangement.', 'OWNER_REPORT', [HANDOFF], 'M-QUANTITY-MEANING', 'UNKNOWN', 'PLAN-AUDIT-2026-11-24'),
  O('R22', '2026-11-30', ['F01'], 'A no-target starter request inherited a $2,000 allowance and a $1 placeholder.', 'WORK_RECORD', [WR_P], 'M-INHERITED-CONSTRAINT', 'CONFIRMED'),
  O('R23', '2026-11-30', ['F02'], 'Exhausted unresolved approaches were counted as satisfied progress.', 'WORK_RECORD', [WR_P], 'M-PROGRESS-CONFLATION', 'CONFIRMED', 'METER-2026-11-30'),
  O('R24', '2026-11-30', ['F05', 'F02'], 'Historical worker identities were counted as capacity; dependencies were dropped and at least one worker assumed.', 'WORK_RECORD', [WR_P], 'M-PHANTOM-CAPACITY', 'CONFIRMED', 'METER-2026-11-30'),
  O('R25', '2026-11-30', ['F07', 'F02'], 'Calendar-day spend was labeled rolling-24-hour spend; absent configuration could appear as zero spend.', 'WORK_RECORD', [WR_P], 'M-WINDOW-MEANING', 'CONFIRMED', 'METER-2026-11-30'),
  O('R26', '2026-11-30', ['F05'], 'The A40 recipe loaded weights but failed CUDA graph capture under its FP8 KV-cache configuration.', 'WORK_RECORD', [WR_P, 'PR #1424'], 'M-CONFIG-HARDWARE', 'CONFIRMED'),
  O('R27', '2026-11-30', ['F05'], 'A RunPod diagnostic used a retired API path without the supported fallback.', 'WORK_RECORD', [WR_P, 'PR #1418'], 'M-RETIRED-INTERFACE', 'CONFIRMED'),
  O('R28', '2026-11-30', ['F04'], 'The cold-start goal-plan test exceeded its CI bound under load.', 'WORK_RECORD', [WR_P, 'PR #1432'], 'M-RELEASE-CONTENTION', 'CONFIRMED'),
  O('R29', '2026-11-30', ['F02', 'F08'], 'A report comparison showed no newly satisfied requirements and more exhausted questions; the exact cause was not established.', 'OBSERVATION', [WR_P], 'M-NO-OUTCOME-PROGRESS', 'UNKNOWN'),
  O('R30', '2026-11-30', ['F01'], 'A software-release ETA was answered when the owner asked for the time to a useful business plan.', 'OBSERVATION', [HANDOFF], 'M-ANSWER-DRIFT', 'CONFIRMED'),
];

// ----------------------------------------------------------------------------------- mechanisms

export interface CheckRef {
  id: string;
  entryPoint: EntryPoint;
  cycles: readonly Cycle[];
  kind: CheckKind;
  /** The existing component that runs it: a source file for a run-time check, a test file for a test guard. */
  owner: string;
}

export interface Mechanism {
  id: string;
  title: string;
  families: FamilyId[];
  /** The boundary where it happens, the capability it breaks and the operations it is seen in. */
  boundary: string;
  capability: string;
  operations: string[];
  /** Structured signature: what a new failure must share for this mechanism to be a candidate. */
  signature: { failureCodes: string[]; resources: string[]; configKeys: string[]; lineage: string[] };
  /** Code, configuration and environment it applies to (paths a change touching them should be shown it). */
  paths: string[];
  /** GENERAL: every goal in every listed cycle. A goal-scoped lesson exists only as a run-time row with its goal. */
  scope: 'GENERAL';
  cycles: Cycle[];
  causeStatus: CauseStatus;
  /** The established cause (CONFIRMED), or the hypothesis (SUSPECTED), or what is unknown. */
  cause: string;
  invariant: string;
  checks: CheckRef[];
  tests: { regression: string[]; changedContext: string[]; mustAllow: string[] };
  repair: { revision: string; verification: string } | null;
  status: MechanismStatus;
  ownerIntervention: string | null;
  reopenWhen: string[];
}

const PLAN = 'server/services/planning/sessionPlanning.ts';
const ANSWERS = 'server/services/cash/answers.ts';
const FUNNEL = 'server/services/research/researchOperation.ts';
const ENG = 'server/domain/engineering.ts';
const TEST = 'tests/failureMemory.test.ts';
const JOURNEY = 'tests/failureMemoryJourney.test.ts';
const BOTH: Cycle[] = ['PLANNING', 'RESEARCH'];

const M = (m: Mechanism): Mechanism => m;

export const MECHANISMS: readonly Mechanism[] = [
  M({
    id: 'M-UNKNOWN-EFFECT', title: 'A timeout read as "the effect did not happen"', families: ['F06'],
    boundary: 'MCP / work-queue mutation', capability: 'exactly-once effects', operations: ['submit', 'complete_work', 'record_verdict'],
    signature: { failureCodes: ['TIMEOUT', 'ALREADY_RECORDED', 'ECONNRESET'], resources: ['work_item', 'submission'], configKeys: [], lineage: [] },
    paths: ['server/mcp/', 'server/repos/workQueue.ts', 'server/services/effects/'], scope: 'GENERAL', cycles: ['PLANNING', 'RESEARCH', 'ENGINEERING'],
    causeStatus: 'CONFIRMED', cause: 'A reply lost after the commit; the retry was correctly refused as a second effect.',
    invariant: 'Invariant 26: an unknown outcome is recorded as unknown and never auto-retried; mutations are idempotent by work item.',
    checks: [{ id: 'IDEMPOTENT_MUTATION', entryPoint: 'ACCEPTANCE', cycles: ['PLANNING', 'RESEARCH', 'ENGINEERING'], kind: 'TEST_GUARD', owner: 'tests/idempotency.test.ts' }],
    tests: { regression: ['tests/idempotency.test.ts'], changedContext: ['tests/idempotencyHttp.test.ts'], mustAllow: ['tests/idempotency.test.ts'] },
    repair: { revision: 'idempotent MCP mutations (§20)', verification: 'tests/idempotency.test.ts' }, status: 'TEST_GUARDED', ownerIntervention: null,
    reopenWhen: ['a mutating tool without an idempotency key', 'a retry that performs a second effect'],
  }),
  M({
    id: 'M-DESTINATION-AUTHORITY', title: 'Work built for a destination its worker may not write', families: ['F05'],
    boundary: 'Factory assignment → repository push', capability: 'delivering engineering', operations: ['factory_start', 'push', 'merge'],
    signature: { failureCodes: ['403', 'PERMISSION_DENIED', 'MISSING_AUTHORITY'], resources: ['repository'], configKeys: ['repository'], lineage: [] },
    paths: ['server/services/factory/', 'server/domain/engineering.ts'], scope: 'GENERAL', cycles: ['ENGINEERING'],
    causeStatus: 'CONFIRMED', cause: 'The session was assigned work in a repository its grant did not cover; nothing checked the destination before building.',
    invariant: 'A worker is assigned only where it holds authority for the destination; a new repository or grant stays with a person.',
    checks: [{ id: 'AUTHORITY_AT_PREFLIGHT', entryPoint: 'PREFLIGHT', cycles: ['ENGINEERING'], kind: 'ENFORCED', owner: ENG }],
    tests: { regression: ['tests/engineeringPolicy.test.ts'], changedContext: [TEST], mustAllow: [TEST] },
    repair: { revision: 'preflight humanAuthorityRequired (AUTHORITY_MARKERS)', verification: 'tests/engineeringPolicy.test.ts' }, status: 'PREVENTED', ownerIntervention: null,
    reopenWhen: ['a Factory bin fails a push with a permission refusal'],
  }),
  M({
    id: 'M-DB-CONTENTION', title: 'Database contention cascades into lost responses and stuck locks', families: ['F04', 'F06'],
    boundary: 'database pool', capability: 'serving any request', operations: ['factory_tick', 'oauth_token', 'mcp_authenticate'],
    signature: { failureCodes: ['POOL_EXHAUSTED', 'SQLITE_BUSY', 'TIMEOUT', 'LOCK_TIMEOUT'], resources: ['db_pool', 'oauth_token'], configKeys: [], lineage: [] },
    paths: ['server/db/', 'server/services/infra/', 'server/services/factory/scheduler.ts', 'server/services/identity/'], scope: 'GENERAL', cycles: ['PLANNING', 'RESEARCH', 'ENGINEERING'],
    causeStatus: 'SUSPECTED', cause: 'Hypothesis: a long-held lock from the Factory tick exhausted connections; the lock holder was never identified (R04), and the lost OAuth response is "apparently" (R03).',
    invariant: '§63/§64: under pressure Brain defers optional work itself and says so; an outage is recorded (infra_incidents), never charged to a worker.',
    checks: [{ id: 'PRESSURE_DEFERRAL', entryPoint: 'MONITORING', cycles: ['PLANNING', 'RESEARCH', 'ENGINEERING'], kind: 'DETECTS', owner: 'server/services/failureMemory/cycles.ts' }],
    tests: { regression: ['tests/airynDurability.test.ts', 'tests/connectionReliability.test.ts'], changedContext: [], mustAllow: [] },
    repair: { revision: 'same-SHA restart restored service; pressure deferral and incident recording added later (§63)', verification: LOCK }, status: 'DETECTED', ownerIntervention: null,
    reopenWhen: ['an incident with the same surface after the deferral is active', 'the lock holder is identified (cause becomes CONFIRMED)'],
  }),
  M({
    id: 'M-WORK-WITHOUT-ROUTE', title: 'Claimable work that no worker can be handed', families: ['F03', 'F04'],
    boundary: 'work queue → bin → worker', capability: 'activating queued work', operations: ['enqueue', 'bin_assign', 'dispatch'],
    signature: { failureCodes: ['NO_BIN', 'IDLE_WITH_EXECUTABLE_WORK'], resources: ['work_item', 'bin'], configKeys: [], lineage: ['work_items.bin_id'] },
    paths: ['server/repos/workQueue.ts', 'server/services/bins/', 'server/services/dispatch/', PLAN], scope: 'GENERAL', cycles: BOTH,
    causeStatus: 'CONFIRMED', cause: 'Routines are handed bins only (§118); work queued without a bin is invisible to them.',
    invariant: 'Every queued planning item rides a bin; idle capacity beside executable work is a recorded defect (§98).',
    checks: [{ id: 'BINLESS_PLANNING_WORK', entryPoint: 'MONITORING', cycles: ['PLANNING'], kind: 'DETECTS', owner: PLAN }],
    tests: { regression: ['tests/watchdogFactoryContinuation.test.ts'], changedContext: [JOURNEY], mustAllow: [JOURNEY] },
    repair: { revision: 'reviewBin carries every planning item; watchdog dispatch continuation (§98)', verification: 'tests/sessionPlanningPath.test.ts' }, status: 'DETECTED', ownerIntervention: null,
    reopenWhen: ['a QUEUED planning item with no bin', 'an IDLE_WITH_EXECUTABLE_WORK intervention for a planning pool'],
  }),
  M({
    id: 'M-EVIDENCE-SCOPE', title: 'Evidence about a different scope accepted as an answer', families: ['F07', 'F01'],
    boundary: 'evidence gate', capability: 'accepting research', operations: ['gate_fragment', 'verify_research'],
    signature: { failureCodes: ['SCOPE_MISMATCH'], resources: ['research_claim'], configKeys: ['geography', 'population', 'timeframe'], lineage: ['research_fragments.geography'] },
    paths: ['server/services/research/submission.ts', 'server/services/research/approvalEnvelope.ts'], scope: 'GENERAL', cycles: BOTH,
    causeStatus: 'CONFIRMED', cause: 'A document was read as an answer without checking the scope the question stated.',
    invariant: 'Invariant 34 / §14: a claim is accepted only when its scope matches the question; a mismatch blocks it.',
    checks: [{ id: 'SCOPE_MATCH_AT_GATE', entryPoint: 'ACCEPTANCE', cycles: BOTH, kind: 'ENFORCED', owner: 'server/services/research/submission.ts' }],
    tests: { regression: ['tests/sessionPlanningPath.test.ts'], changedContext: [], mustAllow: ['tests/sessionPlanningPath.test.ts'] },
    repair: { revision: 'gateFragment scope answers', verification: 'tests/sessionPlanningPath.test.ts' }, status: 'PREVENTED', ownerIntervention: null,
    reopenWhen: ['an accepted claim later found to state another geography or population'],
  }),
  M({
    id: 'M-PRODUCER-CONSUMER', title: 'A consumer reads what its producer never writes (structural zero, accepted-but-unconsumed)', families: ['F03', 'F02'],
    boundary: 'research → card → plan; rows → report', capability: 'evidence reaching the decision that needs it', operations: ['apply_research_answers', 'verify_research', 'report'],
    signature: { failureCodes: ['ACCEPTED_NOT_CONSUMED', 'STRUCTURAL_ZERO'], resources: ['cash_need', 'card_fact', 'metric'], configKeys: [], lineage: ['cash_needs.request_key', 'research_fragments.started_at'] },
    paths: [ANSWERS, PLAN, FUNNEL, 'server/domain/researchMeter.ts', 'server/services/planning/planningMeter.ts'], scope: 'GENERAL', cycles: BOTH,
    causeStatus: 'CONFIRMED', cause: 'R07: a metric read a field only another path wrote. The same shape: accepted research whose need the application pass skips (no question key, no field) silently, so a "missing evidence" reading hides a broken connection.',
    invariant: 'Accepted evidence is applied or the reason it is not is stated; a figure that is zero while its activity is not is reported as a defect, never as a reading.',
    checks: [
      { id: 'ACCEPTED_EVIDENCE_CONSUMED', entryPoint: 'ACCEPTANCE', cycles: BOTH, kind: 'DETECTS', owner: PLAN },
      { id: 'ACCEPTED_EVIDENCE_CONSUMED', entryPoint: 'COMPLETION', cycles: ['PLANNING'], kind: 'DETECTS', owner: PLAN },
      { id: 'STRUCTURAL_ZERO', entryPoint: 'COMPLETION', cycles: ['RESEARCH'], kind: 'DETECTS', owner: FUNNEL },
      { id: 'PLAN_READS_EVIDENCE', entryPoint: 'MONITORING', cycles: ['PLANNING'], kind: 'DETECTS', owner: 'server/services/failureMemory/cycles.ts' },
    ],
    tests: { regression: [JOURNEY], changedContext: [JOURNEY], mustAllow: [JOURNEY, 'tests/sessionPlanningPath.test.ts'] },
    repair: { revision: 'research report reads timing from work_items (2026-11-30); this change adds the run-time checks', verification: JOURNEY }, status: 'DETECTED', ownerIntervention: null,
    reopenWhen: ['an accepted claim whose need is neither applied nor reported unanswered', 'a report figure zero beside non-zero activity'],
  }),
  M({
    id: 'M-ANSWER-DRIFT', title: 'An answer to a different question than the one asked', families: ['F01'],
    boundary: 'assignment → deliverable', capability: 'delivering the owner\'s outcome', operations: ['diagnose', 'finalize_plan', 'estimate'],
    signature: { failureCodes: ['SUPERSEDED_CONTRACT', 'WRONG_SUBJECT'], resources: ['goal_contract', 'assignment'], configKeys: [], lineage: ['plan_revision.contract_digest'] },
    paths: [PLAN, 'server/domain/sessionPlanning.ts', '.claude/hooks/'], scope: 'GENERAL', cycles: ['PLANNING', 'ENGINEERING'],
    causeStatus: 'CONFIRMED', cause: 'The deliverable was bound to an earlier or different statement of the objective (wrong architecture R08, software ETA for a business-plan question R30).',
    invariant: 'A plan is published only when it was built on the current contract; the owner\'s words are the contract (finish-the-job ledger).',
    checks: [{ id: 'ORIGINAL_OUTCOME_BOUND', entryPoint: 'COMPLETION', cycles: ['PLANNING'], kind: 'ENFORCED', owner: PLAN }],
    tests: { regression: ['tests/sessionPlanningPath.test.ts'], changedContext: [JOURNEY], mustAllow: ['tests/sessionPlanningPath.test.ts'] },
    repair: { revision: 'finalizePlan refuses a revision built on a superseded contract; owner words verbatim in the finish ledger', verification: 'tests/sessionPlanningPath.test.ts' }, status: 'PREVENTED', ownerIntervention: null,
    reopenWhen: ['a published plan whose contract digest is not the current one', 'an owner correction naming the wrong question'],
  }),
  M({
    id: 'M-STALE-RESOURCE-IDENTITY', title: 'A replacement resource judged by its predecessor\'s identity or state', families: ['F06', 'F04', 'F02'],
    boundary: 'GPU supervisor', capability: 'recovering a stopped pod', operations: ['pod_start', 'pod_migrate', 'supervise'],
    signature: { failureCodes: ['HOST_FULL', 'START_REFUSED'], resources: ['runpod_pod'], configKeys: ['pod_id'], lineage: ['RUNPOD_POD rows'] },
    paths: ['server/services/cheap/runpodPod.ts', 'server/services/cheap/runpodRestore.ts'], scope: 'GENERAL', cycles: ['RESEARCH'],
    causeStatus: 'CONFIRMED', cause: 'Refusal counters were keyed to no pod identity; the test asserted the original pod restarted rather than that the journey recovered.',
    invariant: 'Counters and recovery state belong to one resource identity; recovery is judged by the journey (a serving pod), not by which pod serves.',
    checks: [{ id: 'POD_IDENTITY_COUNTERS', entryPoint: 'ASSIGNMENT', cycles: ['RESEARCH'], kind: 'TEST_GUARD', owner: 'tests/runpodPod.test.ts' }],
    tests: { regression: ['tests/runpodPod.test.ts'], changedContext: ['tests/runpodContinuous.test.ts'], mustAllow: ['tests/runpodPod.test.ts'] },
    repair: { revision: 'f76dbc7 (relocation + per-pod refusal runs)', verification: RUNPOD }, status: 'TEST_GUARDED', ownerIntervention: null,
    reopenWhen: ['a refusal counted against a pod id that did not produce it'],
  }),
  M({
    id: 'M-MISLEADING-DIAGNOSIS', title: 'A symptom reported as a different cause (404 as auth; compute as the bottleneck)', families: ['F04'],
    boundary: 'diagnosis', capability: 'choosing the repair', operations: ['probe', 'diagnose', 'capacity_decision'],
    signature: { failureCodes: ['404', '401'], resources: ['proxy', 'capacity'], configKeys: [], lineage: [] },
    paths: ['server/services/cheap/', 'server/services/engineering/'], scope: 'GENERAL', cycles: ['RESEARCH', 'ENGINEERING'],
    causeStatus: 'CONFIRMED', cause: 'The status code was mapped to a cause without reading the resource state; bottlenecks were assumed rather than measured.',
    invariant: 'A diagnosis names the first blocked transition read from the resource, and a capacity change cites a measured limiting stage (§115).',
    checks: [{ id: 'FIRST_BLOCKED_TRANSITION', entryPoint: 'RECOVERY', cycles: ['PLANNING', 'RESEARCH', 'ENGINEERING'], kind: 'DETECTS', owner: 'server/services/failureMemory/guard.ts' }],
    tests: { regression: ['tests/runpodPod.test.ts'], changedContext: [TEST], mustAllow: [TEST] },
    repair: { revision: 'stopped-pod probe reads pod state before auth (RUNPOD-2026-11-15); investigation names the first blocked transition (this change)', verification: TEST }, status: 'DETECTED', ownerIntervention: null,
    reopenWhen: ['an investigation classified one way and repaired as another'],
  }),
  M({
    id: 'M-GREEN-WHILE-FAILING', title: 'A monitor reports healthy while the journey fails', families: ['F02'],
    boundary: 'monitoring', capability: 'noticing failure', operations: ['gpu_status', 'readiness_report'],
    signature: { failureCodes: ['START_REFUSED'], resources: ['runpod_pod', 'report'], configKeys: [], lineage: [] },
    paths: ['server/services/cheap/gpuStatus.ts', 'server/services/planning/planningMeter.ts'], scope: 'GENERAL', cycles: BOTH,
    causeStatus: 'CONFIRMED', cause: 'The monitor read configuration (a pod exists) rather than the outcome (it serves).',
    invariant: '§18: configuration is a request, only a real operation is a fact; readiness reports outcome, activity and reliability separately.',
    checks: [{ id: 'OUTCOME_NOT_CONFIG', entryPoint: 'MONITORING', cycles: BOTH, kind: 'TEST_GUARD', owner: 'tests/planningSystemCycle.test.ts' }],
    tests: { regression: ['tests/planningSystemCycle.test.ts'], changedContext: ['tests/runpodPod.test.ts'], mustAllow: [] },
    repair: { revision: 'gpuStatus counts refusals; meter readiness/activity/reliability split (PR #1417)', verification: 'tests/planningSystemCycle.test.ts' }, status: 'TEST_GUARDED', ownerIntervention: null,
    reopenWhen: ['a green reading beside refused starts or failed work'],
  }),
  M({
    id: 'M-LOST-HANDOFF', title: 'Waiting on work that no longer exists', families: ['F03', 'F06'],
    boundary: 'continuation → work queue', capability: 'resuming dependent work', operations: ['continue_planning', 'lease_expiry'],
    signature: { failureCodes: ['LEASE_EXPIRED', 'CANCELLED', 'DEPENDENCY_GONE'], resources: ['work_item'], configKeys: [], lineage: ['continuation.dependency.ref'] },
    paths: [PLAN, 'server/repos/workQueue.ts'], scope: 'GENERAL', cycles: BOTH,
    causeStatus: 'SUSPECTED', cause: 'The audit reports research lost to lease expiry; the exact path was not reproduced. The detectable shape: an action waits on an item that is gone, failed or cancelled.',
    invariant: 'An action waiting on a dependency names one that exists and can still finish; otherwise it is surfaced, never waited on for ever.',
    checks: [{ id: 'DEPENDENCY_STILL_LIVE', entryPoint: 'MONITORING', cycles: ['PLANNING'], kind: 'DETECTS', owner: PLAN }],
    tests: { regression: [TEST], changedContext: [TEST], mustAllow: [TEST] },
    repair: null, status: 'DETECTED', ownerIntervention: null,
    reopenWhen: ['a research item lost to lease expiry is reproduced (cause becomes CONFIRMED)'],
  }),
  M({
    id: 'M-RELEASE-CONTENTION', title: 'Release time lost to load-sensitive gates and overlapping deploys', families: ['F04'],
    boundary: 'CI and Deploy', capability: 'releasing a verified SHA', operations: ['merge', 'deploy', 'ci_shard'],
    signature: { failureCodes: ['TEST_TIMEOUT', 'SUPERSEDED_DEPLOY'], resources: ['ci_shard', 'deploy'], configKeys: [], lineage: [] },
    paths: ['.github/workflows/', 'scripts/release-wait.ts', 'tests/'], scope: 'GENERAL', cycles: ['ENGINEERING'],
    causeStatus: 'CONFIRMED', cause: 'A cold-start read crossing the default bound on a loaded shard (R28); a merge superseding a deploy in its gate (R16).',
    invariant: 'A merge waits for a deploy in its gate (release-wait); a load-sensitive bound is changed with its measurement, never an assertion weakened.',
    checks: [{ id: 'RELEASE_WAIT', entryPoint: 'COMPLETION', cycles: ['ENGINEERING'], kind: 'TEST_GUARD', owner: 'tests/releaseWait.test.ts' }],
    tests: { regression: ['tests/releaseWait.test.ts'], changedContext: ['tests/goalPlanReadsNewEvidence.test.ts'], mustAllow: [] },
    repair: { revision: 'release-wait; PR #1432 (measured bound)', verification: 'Deploy 46545812944' }, status: 'TEST_GUARDED', ownerIntervention: null,
    reopenWhen: ['a Deploy superseded in its gate', 'a test timeout on a shard without a code change'],
  }),
  M({
    id: 'M-QUANTITY-MEANING', title: 'A figure carried into a calculation with a different meaning (bounty as price, grant as sale, one company as many buyers, spliced evidence)', families: ['F07'],
    boundary: 'evidence → card field → forecast', capability: 'pricing and sizing an arrangement', operations: ['apply_research_answers', 'construct_arrangement', 'forecast'],
    signature: { failureCodes: ['NON_PURCHASE_PRICE', 'SINGLE_BUYER_POPULATION', 'EVIDENCE_NOT_ABOUT'], resources: ['card_fact.price', 'buyer_population'], configKeys: [], lineage: ['research_claims.claim → cash_opportunities.price_cents'] },
    paths: [ANSWERS, 'server/domain/paymentNature.ts', 'server/services/goals/commercialReality.ts', 'server/services/cash/construct.ts'], scope: 'GENERAL', cycles: BOTH,
    causeStatus: 'UNKNOWN', cause: 'Owner reports (R18–R21); their original cause was not independently verified. §116 checks exist in construction and commercial reality; the research-answer path wrote a price without asking what the money is paid for.',
    invariant: '§116: a price is what a buyer pays a supplier; a bounty, grant, prize, rebate or wage is never a price.',
    checks: [{ id: 'PRICE_IS_A_PURCHASE', entryPoint: 'ACCEPTANCE', cycles: BOTH, kind: 'ENFORCED', owner: ANSWERS }],
    tests: { regression: ['tests/paymentNature.test.ts'], changedContext: [JOURNEY], mustAllow: [JOURNEY] },
    repair: { revision: 'paymentNatureOf (audit 2026-11-23); applied at the research-answer acceptance by this change', verification: JOURNEY }, status: 'PREVENTED', ownerIntervention: null,
    reopenWhen: ['a non-purchase payment found on a price field', 'a primary record of the original R18–R21 cause that contradicts this mechanism'],
  }),
  M({
    id: 'M-INHERITED-CONSTRAINT', title: 'A number the owner never stated carried into a goal', families: ['F01'],
    boundary: 'goal contract', capability: 'stating what the owner asked', operations: ['establish_contract', 'continue_planning', 'research_funnel'],
    signature: { failureCodes: ['UNSOURCED_CONSTRAINT'], resources: ['goal_contract.terms'], configKeys: ['targetCents', 'totalSpendCapCents'], lineage: ['workstreams.target → contract.terms'] },
    paths: ['server/domain/sessionPlanning.ts', PLAN, FUNNEL], scope: 'GENERAL', cycles: BOTH,
    causeStatus: 'CONFIRMED', cause: 'A historical goal\'s budget and a $1 placeholder filled fields a starter request left empty.',
    invariant: 'A target or cap the stored goal does not state is never inserted; every term is sourced to the goal it binds.',
    checks: [
      { id: 'CONTRACT_TERMS_SOURCED', entryPoint: 'ASSIGNMENT', cycles: ['PLANNING'], kind: 'DETECTS', owner: PLAN },
      { id: 'CONTRACT_TERMS_SOURCED', entryPoint: 'ASSIGNMENT', cycles: ['RESEARCH'], kind: 'DETECTS', owner: FUNNEL },
    ],
    tests: { regression: ['tests/planningSystemCycle.test.ts'], changedContext: [JOURNEY], mustAllow: ['tests/planningSystemCycle.test.ts'] },
    repair: { revision: 'targetCents null starter contract; contractMismatches (PR planning-system)', verification: 'tests/planningSystemCycle.test.ts' }, status: 'DETECTED', ownerIntervention: null,
    reopenWhen: ['a contract term that differs from the stored goal without an explanation'],
  }),
  M({
    id: 'M-PROGRESS-CONFLATION', title: 'Spent effort reported as progress', families: ['F02'],
    boundary: 'progress report', capability: 'saying how far the work got', operations: ['planning_report', 'continue_planning'],
    signature: { failureCodes: ['EXHAUSTED_AS_SATISFIED'], resources: ['progress'], configKeys: [], lineage: ['continuation.actions[EXHAUSTED]'] },
    paths: ['server/domain/planningCycle.ts', 'server/services/planning/planningMeter.ts'], scope: 'GENERAL', cycles: BOTH,
    causeStatus: 'CONFIRMED', cause: 'EXHAUSTED actions were counted in progress.satisfied.',
    invariant: 'Satisfied means a later revision\'s check no longer raises the mechanism; an exhausted approach stays unresolved.',
    checks: [{ id: 'EXHAUSTED_NOT_SATISFIED', entryPoint: 'MONITORING', cycles: ['PLANNING'], kind: 'DETECTS', owner: 'server/services/planning/planningMeter.ts' }],
    tests: { regression: ['tests/planningSystemCycle.test.ts'], changedContext: [TEST], mustAllow: ['tests/planningSystemCycle.test.ts'] },
    repair: { revision: 'PR #1417', verification: 'tests/planningSystemCycle.test.ts' }, status: 'DETECTED', ownerIntervention: null,
    reopenWhen: ['a report whose satisfied list shares a key with its exhausted list'],
  }),
  M({
    id: 'M-PHANTOM-CAPACITY', title: 'Capacity counted from history rather than read now', families: ['F05', 'F02'],
    boundary: 'forecast', capability: 'forecasting completion', operations: ['forecast'],
    signature: { failureCodes: ['CAPACITY_ASSUMED'], resources: ['pool'], configKeys: [], lineage: ['bin_events.worker_id → capacity'] },
    paths: ['server/domain/planningCycle.ts', 'server/services/planning/planningMeter.ts', 'server/domain/deadlinePlan.ts'], scope: 'GENERAL', cycles: BOTH,
    causeStatus: 'CONFIRMED', cause: 'Distinct historical workers were read as current slots and dependencies were cleared.',
    invariant: 'Capacity is the pool\'s current reading; ZERO or UNKNOWN gives no finite forecast.',
    checks: [{ id: 'CAPACITY_FROM_READING', entryPoint: 'MONITORING', cycles: BOTH, kind: 'TEST_GUARD', owner: 'tests/planningSystemCycle.test.ts' }],
    tests: { regression: ['tests/planningSystemCycle.test.ts'], changedContext: [], mustAllow: [] },
    repair: { revision: 'PR #1417', verification: 'tests/planningSystemCycle.test.ts' }, status: 'TEST_GUARDED', ownerIntervention: null,
    reopenWhen: ['a finite forecast beside a pool that reads ZERO or UNKNOWN'],
  }),
  M({
    id: 'M-WINDOW-MEANING', title: 'A figure labelled with a window it was not measured over, or absence read as zero', families: ['F07', 'F02'],
    boundary: 'spend reading', capability: 'reporting money', operations: ['gpu_spend'],
    signature: { failureCodes: ['WINDOW_MISLABEL', 'ABSENT_AS_ZERO'], resources: ['spend'], configKeys: [], lineage: ['gpuStatus.spend.todayUsd'] },
    paths: ['server/services/planning/planningMeter.ts', 'server/domain/researchMeter.ts', 'server/services/cheap/gpuStatus.ts'], scope: 'GENERAL', cycles: BOTH,
    causeStatus: 'CONFIRMED', cause: 'spentUsd24h read the calendar-day figure; an unconfigured pool read $0.',
    invariant: 'Each figure names its window; no samples is UNKNOWN, never $0.',
    checks: [{ id: 'WINDOW_NAMED', entryPoint: 'MONITORING', cycles: BOTH, kind: 'TEST_GUARD', owner: 'tests/planningSystemCycle.test.ts' }],
    tests: { regression: ['tests/planningSystemCycle.test.ts'], changedContext: [], mustAllow: [] },
    repair: { revision: 'PR #1417', verification: 'tests/planningSystemCycle.test.ts' }, status: 'TEST_GUARDED', ownerIntervention: null,
    reopenWhen: ['a spend figure without a window name, or $0 with no samples'],
  }),
  M({
    id: 'M-CONFIG-HARDWARE', title: 'A configuration the hardware cannot run', families: ['F05'],
    boundary: 'GPU recipe → card', capability: 'serving the self-hosted model', operations: ['pod_create', 'bench'],
    signature: { failureCodes: ['CUDA_GRAPH_CAPTURE', 'FP8_UNSUPPORTED'], resources: ['runpod_recipe'], configKeys: ['kv-cache-dtype', 'gpuTypes'], lineage: [] },
    paths: ['server/services/cheap/runpodRestore.ts'], scope: 'GENERAL', cycles: ['RESEARCH'],
    causeStatus: 'CONFIRMED', cause: '--kv-cache-dtype fp8 on Ampere (no fp8e4nv).',
    invariant: 'No recipe that can land on an Ampere card asks for an FP8 KV cache.',
    // Run at every pod creation (bench, diagnose, upgrade, authorize, the supervisor's restore all go through createPod).
    checks: [{ id: 'RECIPE_FITS_CARD', entryPoint: 'ASSIGNMENT', cycles: ['RESEARCH'], kind: 'ENFORCED', owner: 'server/services/cheap/runpodRestore.ts' }],
    tests: { regression: ['tests/planningSystemCycle.test.ts', TEST], changedContext: [], mustAllow: ['tests/planningSystemCycle.test.ts'] },
    repair: { revision: 'PR #1424 (19cd124); enforced at pod creation by the research-system reopen', verification: 'cheap-lane 46540555236: READY after 164 s' }, status: 'PREVENTED', ownerIntervention: null,
    reopenWhen: ['a recipe failing startup on a card class it lists', 'a vLLM release that supports fp8e4nv on Ampere (invalidates the restriction)'],
  }),
  M({
    id: 'M-RETIRED-INTERFACE', title: 'A call to a provider interface that was retired, with no supported fallback', families: ['F05'],
    boundary: 'provider API', capability: 'diagnosing and creating pods', operations: ['runpod_diagnose', 'pod_create'],
    signature: { failureCodes: ['FETCH_FAILED', '410', '404'], resources: ['rest.runpod.io'], configKeys: [], lineage: [] },
    paths: ['scripts/runpod-diagnose.ts', 'server/services/cheap/runpodPod.ts', 'server/services/cheap/runpodRestore.ts'], scope: 'GENERAL', cycles: ['RESEARCH'],
    causeStatus: 'CONFIRMED', cause: 'RunPod retired REST v1; the diagnostic had no GraphQL path.',
    invariant: 'Every provider call goes through the one client that carries the supported path.',
    checks: [{ id: 'ONE_PROVIDER_CLIENT', entryPoint: 'PREFLIGHT', cycles: ['ENGINEERING'], kind: 'TEST_GUARD', owner: 'tests/runpodRestore.test.ts' }],
    tests: { regression: ['tests/runpodRestore.test.ts'], changedContext: [], mustAllow: [] },
    repair: { revision: 'PR #1418', verification: 'cheap-lane 46487780217' }, status: 'TEST_GUARDED', ownerIntervention: null,
    reopenWhen: ['a provider call failing with fetch failed / 410 on a path the client does not own'],
  }),
  M({
    id: 'M-NO-OUTCOME-PROGRESS', title: 'Activity without outcome: passes that satisfy nothing while unresolved work grows', families: ['F02', 'F08'],
    boundary: 'progress monitoring', capability: 'noticing ineffective strategy', operations: ['research_funnel', 'continue_planning'],
    signature: { failureCodes: ['NO_NEW_SATISFIED', 'EXHAUSTED_GROWING'], resources: ['goal'], configKeys: [], lineage: [] },
    paths: [FUNNEL, PLAN, 'server/domain/researchFunnel.ts'], scope: 'GENERAL', cycles: BOTH,
    causeStatus: 'UNKNOWN', cause: 'Not established (R29). It may be a legitimate research limit (the market does not publish the figure) or a broken loop; the check detects the shape and an investigation decides which.',
    invariant: 'A strategy that repeatedly makes no outcome progress is reassessed — never retried unchanged, never forced into success or into a software defect.',
    checks: [
      { id: 'OUTCOME_PROGRESS', entryPoint: 'MONITORING', cycles: ['RESEARCH'], kind: 'DETECTS', owner: FUNNEL },
      { id: 'OUTCOME_PROGRESS', entryPoint: 'MONITORING', cycles: ['PLANNING'], kind: 'DETECTS', owner: PLAN },
    ],
    tests: { regression: [TEST], changedContext: [JOURNEY], mustAllow: [TEST] },
    repair: null, status: 'UNDIAGNOSED', ownerIntervention: null,
    reopenWhen: ['an investigation establishes the cause'],
  }),
  M({
    id: 'M-INSTRUCTION-DRIFT', title: 'An owner instruction kept in text but turned into a proxy objective (§128)', families: ['F01', 'F02'],
    boundary: 'owner instruction → specification → implementation → evaluation → report', capability: 'delivering what the owner asked, not a convenient proxy',
    operations: ['establish_contract', 'submit_revision', 'record_review', 'finalize_plan', 'planning_report', 'research_funnel', 'research_report', 'engineering_preflight', 'factory_envelope', 'factory_release', 'finish_check'],
    signature: { failureCodes: ['STALE_INTENT', 'WRONG_DIGEST', 'NEGATED_SOURCE', 'UNSOURCED_VALUE', 'OWNER_LABEL_ON_NON_OWNER_TEXT', 'DEPLOYMENT_AS_OUTCOME', 'QUEUE_AS_READINESS', 'RESEARCH_AS_PLAN', 'APPROVAL_AS_EVIDENCE', 'BENCHMARK_AS_STRUCTURE', 'FINANCIAL_PROBABILITY_AS_READINESS', 'PLACEHOLDER_AS_REQUIREMENT', 'ASSISTANT_PLAN_AS_BRAIN', 'EXECUTION_AUTH_FOR_PLANNING', 'ESTIMATE_AS_EVIDENCE', 'CONDITIONAL_AS_PROVEN', 'UNBOUND_ARTIFACT', 'OPTIMIZES_MILESTONE', 'OUTCOME_NOT_DEMONSTRATED', 'SEMANTIC_DIVERGENCE', 'SEMANTIC_AUDIT_MISSING', 'EVALUATOR_DEFINITION_NOT_OWNER'], resources: ['owner_intents', 'intent_requirements', 'intent_bindings', 'intent_verdicts', 'goal_contract'], configKeys: ['planningReliability.target'], lineage: ['owner_intents → intent_requirements → intent_bindings'] },
    paths: ['server/domain/instructionFidelity.ts', 'server/services/intent/', 'docs/COMPLETION-SPEC.md', 'server/domain/planningCycle.ts', 'server/domain/evolutionSuites.ts', PLAN, FUNNEL, ENG, '.claude/hooks/finish-job.mjs'], scope: 'GENERAL', cycles: ['PLANNING', 'RESEARCH', 'ENGINEERING'],
    causeStatus: 'CONFIRMED',
    cause: 'A model-written document (COMPLETION-SPEC v1, §114) labelled its own reading "owner" and was trusted by planReadiness (PLANNER_RELIABILITY ≥ 0.90) and the planningReliability suite target; nothing required a requirement to quote the owner verbatim, nothing tied an artifact to a version of the owner\'s words, and the failure memory checked contract terms against the stored goal, never requirements against the owner\'s words. The same gap produced the $1 placeholder, the inherited $2,000, the deployment ETA, the Stripe precondition and the conditional plan counted as done.',
    invariant: 'A requirement governs only when it quotes an owner intent verbatim and current; a claim is judged against the governing intent\'s version and digest; deployment, queue clearance, research completion, reviewer approval, a benchmark score, a financial probability, a placeholder, an estimate or a conditional experiment never stands in for the requested outcome.',
    checks: [
      { id: 'INTENT_GATE', entryPoint: 'ASSIGNMENT', cycles: ['PLANNING'], kind: 'ENFORCED', owner: PLAN },
      { id: 'INTENT_GATE', entryPoint: 'COMPLETION', cycles: ['PLANNING'], kind: 'ENFORCED', owner: PLAN },
      // Research and engineering record their decisions (DETECTS): they carry no plan or completion claim to refuse;
      // refusal is at the contract, review evidence, finalization, requirement provenance and the finish checker.
      { id: 'INTENT_GATE', entryPoint: 'ASSIGNMENT', cycles: ['RESEARCH'], kind: 'DETECTS', owner: FUNNEL },
      { id: 'INTENT_GATE', entryPoint: 'PREFLIGHT', cycles: ['ENGINEERING'], kind: 'DETECTS', owner: 'server/mcp/engineeringTools.ts' },
      { id: 'INTENT_AUDIT', entryPoint: 'COMPLETION', cycles: ['PLANNING'], kind: 'DETECTS', owner: PLAN },
      // The referee (release 02): every transition is judged against the governing intent; REJECTED blocks finalization
      // and release, and is routed (DETECTED → investigation → improvement loop) with its first divergence.
      { id: 'INTENT_REFEREE', entryPoint: 'ACCEPTANCE', cycles: ['PLANNING'], kind: 'DETECTS', owner: PLAN },
      { id: 'INTENT_REFEREE', entryPoint: 'COMPLETION', cycles: ['PLANNING'], kind: 'ENFORCED', owner: PLAN },
      { id: 'INTENT_REFEREE', entryPoint: 'COMPLETION', cycles: ['ENGINEERING'], kind: 'ENFORCED', owner: 'server/services/factory/release/plan.ts' },
      { id: 'REQUIREMENT_PROVENANCE', entryPoint: 'ACCEPTANCE', cycles: ['PLANNING', 'RESEARCH', 'ENGINEERING'], kind: 'ENFORCED', owner: 'server/services/intent/gate.ts' },
    ],
    tests: { regression: ['tests/instructionFidelity.test.ts'], changedContext: ['tests/instructionFidelityJourney.test.ts'], mustAllow: ['tests/instructionFidelity.test.ts'] },
    repair: { revision: 'instruction-fidelity control plane (objectives/programs/instruction-fidelity)', verification: 'tests/instructionFidelity.test.ts' }, status: 'PREVENTED', ownerIntervention: null,
    reopenWhen: ['a requirement governs without a verbatim current quotation', 'a report or DONE claim carries a superseded intent digest', 'a numerical planner threshold returns without an owner sentence stating it', 'the corpus (npm run intent -- corpus) misses a mutation'],
  }),
];

export function mechanism(id: string): Mechanism | undefined {
  return MECHANISMS.find((m) => m.id === id);
}

// ------------------------------------------------------------------------------------- matching

/** What is known about a failure: structured fields only. `text` is never a basis for a match. */
export interface FailureSignature {
  operation?: string | null;
  failureCode?: string | null;
  resource?: string | null;
  configKeys?: readonly string[];
  lineage?: readonly string[];
  paths?: readonly string[];
  text?: string | null;
}

export interface MechanismMatch {
  mechanismId: string;
  /** Which structured fields matched. */
  basis: string[];
  score: number;
  /** True only when code AND operation match a CONFIRMED mechanism. Everything else is a suggestion. */
  certified: boolean;
}

const norm = (s: string) => s.trim().toLowerCase();
const pathHit = (paths: readonly string[], owned: readonly string[]) => paths.some((p) => owned.some((o) => p === o || p.startsWith(o) || o.startsWith(p)));

/**
 * Candidate mechanisms for a failure, from structure: operation, failure code, resource, configuration, lineage and
 * paths. Two failures with similar words and nothing structural in common match nothing; two different symptoms that
 * share a code and an operation match the same mechanism. Pure.
 */
export function matchMechanisms(sig: FailureSignature, catalog: readonly Mechanism[] = MECHANISMS): MechanismMatch[] {
  const out: MechanismMatch[] = [];
  for (const m of catalog) {
    const basis: string[] = [];
    if (sig.operation && m.operations.some((o) => norm(o) === norm(sig.operation!))) basis.push('operation');
    if (sig.failureCode && m.signature.failureCodes.some((c) => norm(c) === norm(sig.failureCode!))) basis.push('failureCode');
    if (sig.resource && m.signature.resources.some((r) => norm(r) === norm(sig.resource!))) basis.push('resource');
    if ((sig.configKeys ?? []).some((k) => m.signature.configKeys.some((c) => norm(c) === norm(k)))) basis.push('configuration');
    if ((sig.lineage ?? []).some((k) => m.signature.lineage.some((c) => norm(c) === norm(k)))) basis.push('lineage');
    if ((sig.paths ?? []).length && pathHit(sig.paths!, m.paths)) basis.push('paths');
    if (basis.length === 0) continue;
    const weights: Record<string, number> = { failureCode: 3, operation: 2, resource: 2, lineage: 2, configuration: 1, paths: 1 };
    const score = basis.reduce((s, b) => s + (weights[b] ?? 0), 0);
    out.push({ mechanismId: m.id, basis, score, certified: m.causeStatus === 'CONFIRMED' && basis.includes('failureCode') && basis.includes('operation') });
  }
  return out.sort((a, b) => b.score - a.score || a.mechanismId.localeCompare(b.mechanismId));
}

/** The lessons that apply at one decision: by entry point and cycle, never "load everything". Pure. */
export function lessonsFor(entryPoint: EntryPoint, cycle: Cycle, catalog: readonly Mechanism[] = MECHANISMS): { mechanism: Mechanism; check: CheckRef }[] {
  const out: { mechanism: Mechanism; check: CheckRef }[] = [];
  for (const m of catalog) {
    if (!m.cycles.includes(cycle)) continue;
    for (const c of m.checks) if (c.entryPoint === entryPoint && c.cycles.includes(cycle)) out.push({ mechanism: m, check: c });
  }
  return out;
}

/**
 * What the engineering preflight and a Factory bin are shown: mechanisms whose paths the change touches, with their
 * existing fix, regression tests and reopening conditions. Pure and cheap: the catalog is in memory.
 */
export function relatedFailures(paths: readonly string[]): { mechanismId: string; title: string; status: MechanismStatus; causeStatus: CauseStatus; invariant: string; existingFix: string | null; regressionTests: string[]; reopenWhen: string[]; observations: string[] }[] {
  if (paths.length === 0) return [];
  return MECHANISMS.filter((m) => pathHit(paths, m.paths)).map((m) => ({
    mechanismId: m.id,
    title: m.title,
    status: m.status,
    causeStatus: m.causeStatus,
    invariant: m.invariant,
    existingFix: m.repair?.revision ?? null,
    regressionTests: [...new Set([...m.tests.regression, ...m.tests.changedContext])],
    reopenWhen: m.reopenWhen,
    observations: OBSERVATIONS.filter((o) => o.mechanismId === m.id).map((o) => o.id),
  }));
}

// ------------------------------------------------------------------------------------- checks

/**
 * RETAINED: accepted evidence owed to no open question or field, kept for reuse — reported as such, never a defect
 * (ACCEPTED_EVIDENCE_CONSUMED, release 04 F-12).
 */
export type CheckOutcome = 'PASS' | 'PREVENTED' | 'DETECTED' | 'NOT_APPLICABLE' | 'RETAINED';

export interface CheckResult {
  checkId: string;
  mechanismId: string;
  outcome: CheckOutcome;
  detail: string;
  /** When the outcome is not a defect in Brain, what it is instead (an honest research outcome). */
  classification?: FailureClass;
  evidence?: Record<string, unknown>;
}

/**
 * ACCEPTED_EVIDENCE_CONSUMED — research the gate accepted is either applied to the card or reported unanswered with
 * its reason. Accepted and neither is a broken producer/consumer connection, whatever label the plan then shows.
 * Nothing accepted is not a defect: rejected evidence stays rejected, and research that found nothing stays unresolved.
 */
export function checkAcceptedConsumed(input: {
  needId: string;
  acceptedClaims: number;
  applied: boolean;
  unanswered: { state: string; detail: string } | null;
  submittedUnanswered?: boolean;
  /**
   * The research path's distinction (release 04, F-12): the opening's card field the accepted evidence was owed to, or
   * null when it was owed to none (a question tied to no opening, a general finding) — evidence retained for reuse,
   * which no card is expected to take. Omitted by callers that only ever check an expected handoff.
   */
  expectedField?: string | null;
  opportunityId?: string | null;
}): CheckResult {
  const base = { checkId: 'ACCEPTED_EVIDENCE_CONSUMED', mechanismId: 'M-PRODUCER-CONSUMER' };
  if (input.submittedUnanswered) return { ...base, outcome: 'NOT_APPLICABLE', classification: 'NEGATIVE_RESEARCH_FINDING', detail: `research on ${input.needId} searched and found nothing that settles it: the question stays unresolved; not a software defect` };
  if (input.acceptedClaims === 0) return { ...base, outcome: 'NOT_APPLICABLE', classification: 'INVALID_EVIDENCE_OR_REASONING', detail: `no claim for ${input.needId} passed the evidence gate: the evidence did not establish it; the question stays open` };
  if (input.expectedField === null) return { ...base, outcome: 'RETAINED', detail: `${input.acceptedClaims} accepted claim(s) from ${input.needId} are owed to no open question or opening field: retained for reuse, not a handoff`, evidence: { needId: input.needId, acceptedClaims: input.acceptedClaims, opportunityId: input.opportunityId ?? null } };
  if (input.applied) return { ...base, outcome: 'PASS', detail: `accepted evidence for ${input.needId} reached the card` };
  if (input.unanswered) return { ...base, outcome: 'NOT_APPLICABLE', classification: 'INVALID_EVIDENCE_OR_REASONING', detail: `accepted evidence for ${input.needId} does not establish the field (${input.unanswered.state}): ${input.unanswered.detail.slice(0, 200)}` };
  const where = input.expectedField ? ` for the ${input.expectedField} of ${input.opportunityId ?? 'its opening'}` : '';
  return { ...base, outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `${input.acceptedClaims} accepted claim(s) for ${input.needId}${where} were neither applied to the card nor reported unanswered: the application pass did not take them and recorded no reason`, evidence: { needId: input.needId, acceptedClaims: input.acceptedClaims, ...(input.expectedField ? { field: input.expectedField, opportunityId: input.opportunityId ?? null } : {}) } };
}

/**
 * PRICE_IS_A_PURCHASE — a field whose answer says what buyers pay (`PRICE_SHOWN_FIELDS` in cash/construct.ts: the
 * price lane `revenueRange`, `price`, `buyingEvidence`) takes only money a buyer pays a supplier (§116). `nature` from
 * paymentNatureOf.
 */
export function checkPriceIsPurchase(input: { field: string; priceField: boolean; claimId: string; nature: string; cue: string | null }): CheckResult {
  const base = { checkId: 'PRICE_IS_A_PURCHASE', mechanismId: 'M-QUANTITY-MEANING' };
  if (!input.priceField) return { ...base, outcome: 'NOT_APPLICABLE', detail: `${input.field} does not say what buyers pay` };
  if (input.nature === 'PURCHASE') return { ...base, outcome: 'PASS', detail: `claim ${input.claimId} states a purchase` };
  return { ...base, outcome: 'PREVENTED', classification: 'INVALID_EVIDENCE_OR_REASONING', detail: `claim ${input.claimId} states a ${input.nature.toLowerCase().replace(/_/g, ' ')}${input.cue ? ` ("${input.cue}")` : ''}, not a purchase — not what a buyer pays a supplier: refused for ${input.field}`, evidence: { claimId: input.claimId, nature: input.nature, cue: input.cue } };
}

/**
 * RECIPE_FITS_CARD — a pod recipe asks only for what every card it may land on can run (M-CONFIG-HARDWARE): no FP8
 * KV cache where an Ampere card (no fp8e4nv) is in its list. Run at pod creation; a refusal creates nothing and costs
 * nothing, where the failure it prevents costs a 40-minute restart loop (cheap-lane 46512048832). `ampere` is the
 * provider client's own list (runpodRestore.AMPERE_GPUS), never a copy.
 */
export function checkRecipeFitsCard(input: { recipeKey: string; args: readonly string[]; gpus: readonly string[]; ampere: ReadonlySet<string> }): CheckResult {
  const base = { checkId: 'RECIPE_FITS_CARD', mechanismId: 'M-CONFIG-HARDWARE' };
  const at = input.args.indexOf('--kv-cache-dtype');
  const kv = at >= 0 ? (input.args[at + 1] ?? '') : '';
  const fp8 = kv.toLowerCase().startsWith('fp8');
  const ampere = input.gpus.filter((g) => input.ampere.has(g));
  if (!fp8 || ampere.length === 0) return { ...base, outcome: 'PASS', detail: `recipe ${input.recipeKey}: ${fp8 ? 'FP8 KV cache on non-Ampere cards only' : 'no FP8 KV cache'}` };
  return {
    ...base,
    outcome: 'PREVENTED',
    classification: 'CAPABILITY_CONFIGURATION_MISMATCH',
    detail: `recipe ${input.recipeKey} asks for --kv-cache-dtype ${kv} and may land on ${ampere.join(', ')}, which has no fp8e4nv: refused before any pod is created`,
    evidence: { recipe: input.recipeKey, kvCacheDtype: kv, ampere },
  };
}

/** CONTRACT_TERMS_SOURCED — every term binding the goal is stated by the stored goal or explained. `mismatches` from contractMismatches. */
export function checkTermsSourced(input: { goalId: string; mismatches: readonly string[]; contract: boolean }): CheckResult {
  const base = { checkId: 'CONTRACT_TERMS_SOURCED', mechanismId: 'M-INHERITED-CONSTRAINT' };
  if (!input.contract) return { ...base, outcome: 'NOT_APPLICABLE', detail: 'no contract yet' };
  if (input.mismatches.length === 0) return { ...base, outcome: 'PASS', detail: `goal ${input.goalId}: every contract term is the stored goal's or explained` };
  return { ...base, outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `goal ${input.goalId}: ${input.mismatches.length} unsourced term(s): ${input.mismatches.slice(0, 3).join('; ')}`, evidence: { mismatches: input.mismatches.slice(0, 10) } };
}

/** BINLESS_PLANNING_WORK — queued planning work every routine can be handed (§118: routines are handed bins only). */
export function checkBinlessWork(items: readonly { id: string; state: string; binId: string | null; workType: string }[]): CheckResult {
  const base = { checkId: 'BINLESS_PLANNING_WORK', mechanismId: 'M-WORK-WITHOUT-ROUTE' };
  const stranded = items.filter((i) => i.state === 'QUEUED' && !i.binId);
  if (stranded.length === 0) return { ...base, outcome: 'PASS', detail: `${items.filter((i) => i.state === 'QUEUED').length} queued planning item(s), each on a bin` };
  return { ...base, outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `${stranded.length} queued planning item(s) have no bin and cannot be handed to a routine: ${stranded.slice(0, 5).map((i) => `${i.workType} ${i.id}`).join(', ')}`, evidence: { items: stranded.map((i) => i.id) } };
}

/** DEPENDENCY_STILL_LIVE — an action waits only on work that exists and can still finish. */
export function checkDependenciesLive(waits: readonly { actionKey: string; ref: string; itemState: string | null }[]): CheckResult {
  const base = { checkId: 'DEPENDENCY_STILL_LIVE', mechanismId: 'M-LOST-HANDOFF' };
  const lost = waits.filter((w) => w.itemState === null || w.itemState === 'FAILED' || w.itemState === 'CANCELLED' || w.itemState === 'DEAD');
  if (lost.length === 0) return { ...base, outcome: waits.length ? 'PASS' : 'NOT_APPLICABLE', detail: `${waits.length} waiting action(s), each on live work` };
  return { ...base, outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `${lost.length} action(s) wait on work that is gone or ended without finishing: ${lost.slice(0, 5).map((w) => `${w.actionKey} → ${w.ref} (${w.itemState ?? 'missing'})`).join(', ')}`, evidence: { lost } };
}

/** EXHAUSTED_NOT_SATISFIED — a report never lists one key as both satisfied and exhausted. */
export function checkExhaustedNotSatisfied(satisfied: readonly string[], exhausted: readonly string[]): CheckResult {
  const base = { checkId: 'EXHAUSTED_NOT_SATISFIED', mechanismId: 'M-PROGRESS-CONFLATION' };
  const both = satisfied.filter((s) => exhausted.includes(s));
  if (both.length === 0) return { ...base, outcome: 'PASS', detail: `${satisfied.length} satisfied, ${exhausted.length} exhausted, none counted twice` };
  return { ...base, outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `${both.length} exhausted approach(es) counted as satisfied: ${both.slice(0, 5).join(', ')}`, evidence: { both } };
}

/** STRUCTURAL_ZERO — a figure that reads zero while the activity it measures is not zero. */
export function checkStructuralZero(readings: readonly { name: string; value: number | null; activity: number }[]): CheckResult {
  const base = { checkId: 'STRUCTURAL_ZERO', mechanismId: 'M-PRODUCER-CONSUMER' };
  const zero = readings.filter((r) => r.value === 0 && r.activity > 0);
  if (zero.length === 0) return { ...base, outcome: 'PASS', detail: `${readings.length} reading(s) consistent with their activity` };
  return { ...base, outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `structurally zero: ${zero.map((z) => `${z.name}=0 over ${z.activity} unit(s) of activity`).join('; ')} — its producer does not write what it reads`, evidence: { zero } };
}

/**
 * PLAN_READS_EVIDENCE — a live goal's plan is assessed after the validated evidence that could change it (§90, §100:
 * "evidence reaches the plan when it arrives"). Evidence validated after the goal's last assessment that has waited
 * longer than `maxLagMs` is a producer whose consumer never ran. A paused, archived or cancelled goal is not read by
 * design (NOT_APPLICABLE), and evidence still inside the lag is the next pass's work (PASS). `lastAssessedAt` is the
 * latest of the stored reading and any in-process read whose conclusion matched it (no new row, C-11). Pure.
 */
export const PLAN_EVIDENCE_LAG_MS = 6 * 3_600_000;
export function checkPlanReadsEvidence(input: {
  goalId: string;
  live: boolean;
  lastAssessedAt: string | null;
  /** Validated evidence after the last assessment: how many, and the earliest one's validation time. */
  unread: { count: number; earliestAt: string | null };
  now: number;
  maxLagMs?: number;
}): CheckResult {
  const base = { checkId: 'PLAN_READS_EVIDENCE', mechanismId: 'M-PRODUCER-CONSUMER' };
  const lag = input.maxLagMs ?? PLAN_EVIDENCE_LAG_MS;
  if (!input.live) return { ...base, outcome: 'NOT_APPLICABLE', detail: `goal ${input.goalId} is paused, archived or cancelled: its plan is not read by design` };
  if (input.unread.count === 0 || !input.unread.earliestAt) return { ...base, outcome: 'PASS', detail: `goal ${input.goalId}: no validated evidence newer than its plan assessment (${input.lastAssessedAt ?? 'none'})` };
  const waited = input.now - Date.parse(input.unread.earliestAt);
  if (waited <= lag) return { ...base, outcome: 'PASS', detail: `goal ${input.goalId}: ${input.unread.count} validated item(s) newer than its assessment, waiting ${Math.round(waited / 60_000)} min (within ${Math.round(lag / 3_600_000)} h)` };
  return {
    ...base,
    outcome: 'DETECTED',
    classification: 'BROKEN_SOFTWARE_OR_HANDOFF',
    detail: `goal ${input.goalId}: ${input.unread.count} validated evidence item(s) since ${input.unread.earliestAt} have not reached its plan — last assessment ${input.lastAssessedAt ?? 'never'}, ${Math.round(waited / 3_600_000)} h of evidence unread (bound ${Math.round(lag / 3_600_000)} h)`,
    evidence: { goalId: input.goalId, lastAssessedAt: input.lastAssessedAt, unread: input.unread.count, earliestAt: input.unread.earliestAt },
  };
}

/**
 * OUTCOME_PROGRESS — across the last passes, did anything newly reach the outcome while unresolved work grew? Needs at
 * least `minPasses` readings; fewer is NOT_APPLICABLE (no verdict from too little). A stall is DETECTED with cause
 * UNKNOWN: an investigation decides whether it is a research limit or a broken loop — it is never auto-classified as
 * software, and never as success.
 */
export const OUTCOME_STALL_PASSES = 3;
export function checkOutcomeProgress(passes: readonly { at: string; satisfied: number; exhausted: number }[], minPasses = OUTCOME_STALL_PASSES): CheckResult {
  const base = { checkId: 'OUTCOME_PROGRESS', mechanismId: 'M-NO-OUTCOME-PROGRESS' };
  if (passes.length < minPasses) return { ...base, outcome: 'NOT_APPLICABLE', detail: `${passes.length} pass(es) recorded; ${minPasses} needed to judge progress` };
  const recent = [...passes].sort((a, b) => a.at.localeCompare(b.at)).slice(-minPasses);
  const first = recent[0]!;
  const last = recent[recent.length - 1]!;
  if (last.satisfied > first.satisfied) return { ...base, outcome: 'PASS', detail: `${last.satisfied - first.satisfied} newly satisfied over ${minPasses} passes` };
  if (last.exhausted > first.exhausted) {
    return { ...base, outcome: 'DETECTED', classification: 'NEGATIVE_RESEARCH_FINDING', detail: `no newly satisfied requirement over ${minPasses} passes while exhausted grew ${first.exhausted} → ${last.exhausted}: the strategy is reassessed (cause not established)`, evidence: { first, last } };
  }
  return { ...base, outcome: 'PASS', detail: `no change over ${minPasses} passes and nothing newly exhausted` };
}

/**
 * SCOPE_MATCH_AT_GATE — the evidence gate refused every claim whose scope did not match the question (§14, invariant
 * 34). The gate enforces it; this records what it refused, so the lesson is counted where it acted. Pure.
 */
export function checkScopeAtGate(judgements: readonly { claimId: string; accepted: boolean; failedCondition: string | null }[]): CheckResult {
  const base = { checkId: 'SCOPE_MATCH_AT_GATE', mechanismId: 'M-EVIDENCE-SCOPE' };
  if (judgements.length === 0) return { ...base, outcome: 'NOT_APPLICABLE', detail: 'no claim was judged' };
  const refused = judgements.filter((j) => !j.accepted && j.failedCondition === 'SCOPE_MATCH').map((j) => j.claimId);
  const leaked = judgements.filter((j) => j.accepted && j.failedCondition === 'SCOPE_MATCH').map((j) => j.claimId);
  if (leaked.length) return { ...base, outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `${leaked.length} claim(s) accepted although their scope failed: ${leaked.slice(0, 5).join(', ')}`, evidence: { leaked } };
  if (refused.length) return { ...base, outcome: 'PREVENTED', classification: 'INVALID_EVIDENCE_OR_REASONING', detail: `${refused.length} claim(s) refused at the gate: scope does not match the question`, evidence: { refused } };
  return { ...base, outcome: 'PASS', detail: `${judgements.length} claim(s) judged, none refused for scope` };
}

/**
 * PRESSURE_DEFERRAL — the database is answering (state NORMAL), or Brain is shedding optional work and says why
 * (§63). Under pressure the cycle's timings measure contention, not its work: a forecast read then is slowed by the
 * database. Pure over the `db/pressure.ts` reading.
 */
export function checkPressureDeferral(reading: { state: string; reason?: string | null; since?: string | null; p90Ms?: number | null; failures?: number }): CheckResult {
  const base = { checkId: 'PRESSURE_DEFERRAL', mechanismId: 'M-DB-CONTENTION' };
  if (reading.state === 'NORMAL') return { ...base, outcome: 'PASS', detail: `database answering (p90 ${reading.p90Ms ?? 'unknown'} ms)` };
  return {
    ...base,
    outcome: 'DETECTED',
    classification: 'TRANSIENT_INFRASTRUCTURE',
    detail: `database ${reading.state} since ${reading.since ?? 'unknown'}: ${reading.reason ?? 'no reason recorded'}; optional work deferred, and this pass's timings include contention`,
    evidence: { state: reading.state, p90Ms: reading.p90Ms ?? null, failures: reading.failures ?? null, since: reading.since ?? null },
  };
}

/**
 * FIRST_BLOCKED_TRANSITION — a diagnosis names what the failing component reported (a code or the resource), not only
 * a symptom's text (M-MISLEADING-DIAGNOSIS). Pure.
 */
export function checkFirstBlockedTransition(r: Pick<FailureReport, 'failureCode' | 'resource' | 'message'>): CheckResult {
  const base = { checkId: 'FIRST_BLOCKED_TRANSITION', mechanismId: 'M-MISLEADING-DIAGNOSIS' };
  if (r.failureCode || r.resource) return { ...base, outcome: 'PASS', detail: `named by the component: ${[r.failureCode, r.resource].filter(Boolean).join(' on ')}` };
  return { ...base, outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `diagnosed from the message alone (no code or resource read): ${r.message.slice(0, 160)}` };
}

// ---------------------------------------------------------------------------------- investigation

export interface FailureReport {
  cycle: Cycle;
  entryPoint: EntryPoint;
  goalId: string | null;
  operation: string;
  /** An error's message or a check's detail. */
  message: string;
  failureCode?: string | null;
  resource?: string | null;
  classification?: FailureClass | null;
  /** The work it interrupted, so it is resumed, not redone. */
  workRef?: string | null;
  /** Prior investigations with this same signature and input: an unchanged retry is never repeated. */
  priorSameInput?: number;
}

export interface Investigation {
  classification: FailureClass;
  failureCode: string;
  matches: MechanismMatch[];
  familiar: boolean;
  /** The first blocked or incorrect transition, as far as the report states it. */
  firstBlockedTransition: string;
  route: 'WAIT_AND_RESUME' | 'REROUTE_CONFIGURATION' | 'ENGINEERING_REPAIR' | 'RESEARCH_REMAINS_OPEN' | 'OWNER_ONLY' | 'REASSESS_STRATEGY';
  next: string;
  /** Whether the goal's other authorized work continues meanwhile. Always true: a failure stops only what depends on it. */
  independentWorkContinues: true;
}

const TRANSIENT = /\b(?:timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|SQLITE_BUSY|database is locked|too many clients|pool (?:is )?exhausted|no free connection|caller\(s\) waiting|connection terminated|503|502|504|rate limit|429)\b/i;
const AUTHORITY = /\b(?:MISSING_AUTHORITY|not authori[sz]ed|forbidden|permission denied|403|requires? (?:the )?owner|secret|credential|login)\b/i;
const CAPABILITY = /\b(?:not supported|unsupported|incompatible|no such (?:model|recipe|gpu)|capability|not configured|NOT_CONFIGURED|fp8|cuda)\b/i;
const EVIDENCE = /\b(?:gate|unsourced|scope does not match|not accepted|rejected|INSUFFICIENT|invalid evidence|QUOTE_NOT_IN_SOURCE)\b/i;
const NEGATIVE = /\b(?:no (?:answer|support|evidence) found|unanswered|NO_SUPPORT|nothing (?:it found )?supports|exhausted)\b/i;

/** Classify a failure, deterministic over its code and message. An explicit classification from a check wins. Pure. */
export function classifyFailure(r: Pick<FailureReport, 'message' | 'failureCode' | 'classification'>): FailureClass {
  if (r.classification) return r.classification;
  const text = `${r.failureCode ?? ''} ${r.message}`;
  if (TRANSIENT.test(text)) return 'TRANSIENT_INFRASTRUCTURE';
  if (AUTHORITY.test(text)) return 'MISSING_INFORMATION_OR_OWNER_AUTHORITY';
  if (CAPABILITY.test(text)) return 'CAPABILITY_CONFIGURATION_MISMATCH';
  if (NEGATIVE.test(text)) return 'NEGATIVE_RESEARCH_FINDING';
  if (EVIDENCE.test(text)) return 'INVALID_EVIDENCE_OR_REASONING';
  // An exception nothing explains is a defect in Brain until shown otherwise: investigated, never swallowed.
  return 'BROKEN_SOFTWARE_OR_HANDOFF';
}

/** A stable code for a failure: the given code, else the error's shape with identifiers and numbers removed. Pure. */
export function failureCodeOf(r: Pick<FailureReport, 'message' | 'failureCode'>): string {
  if (r.failureCode) return r.failureCode.slice(0, 80);
  return r.message
    .replace(/\b(?:wst|opp|need|wki|rev|imp|bin|clm|fr|inc|fev)_[a-z0-9]+\b/gi, '<id>')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<id>')
    .replace(/\d+/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'UNSPECIFIED';
}

/** At most this many investigations of one unchanged signature before the strategy itself is reassessed. */
export const MAX_SAME_INPUT_ATTEMPTS = 3;

/**
 * Investigate one failure — familiar or not. Matching suggests mechanisms; classification decides the route. Unfamiliar
 * failures (no match) are still classified and routed: absence of history never means "ignore". Pure.
 */
export function investigate(r: FailureReport, catalog: readonly Mechanism[] = MECHANISMS): Investigation {
  const classification = classifyFailure(r);
  const failureCode = failureCodeOf(r);
  const matches = matchMechanisms({ operation: r.operation, failureCode: r.failureCode ?? null, resource: r.resource ?? null }, catalog);
  const first = `${r.cycle} ${r.entryPoint.toLowerCase()} → ${r.operation}: ${r.message.slice(0, 200)}`;
  const base = { classification, failureCode, matches, familiar: matches.some((m) => m.basis.includes('failureCode') || m.basis.includes('lineage')), firstBlockedTransition: first, independentWorkContinues: true as const };
  if ((r.priorSameInput ?? 0) >= MAX_SAME_INPUT_ATTEMPTS) {
    return { ...base, route: 'REASSESS_STRATEGY', next: `the same failure recurred ${r.priorSameInput} times on unchanged input: stop repeating it, reassess its cause and strategy (an engineering candidate's next attempt must use a different method)` };
  }
  switch (classification) {
    case 'TRANSIENT_INFRASTRUCTURE':
      return { ...base, route: 'WAIT_AND_RESUME', next: 'the goal\'s next scheduled pass resumes the work once the resource answers; no immediate retry of the same input, and the outage is recorded, never masked by a fallback' };
    case 'CAPABILITY_CONFIGURATION_MISMATCH':
      return { ...base, route: 'REROUTE_CONFIGURATION', next: 'route the work to a configuration the capability actually holds; the mismatch is recorded against the configuration, never a permanent blacklist' };
    case 'BROKEN_SOFTWARE_OR_HANDOFF':
      return { ...base, route: 'ENGINEERING_REPAIR', next: 'the improvement loop raises a repair for this goal now (one goal suffices); Factory repairs it, the original journey is re-run, and the goal\'s planning resumes' };
    case 'INVALID_EVIDENCE_OR_REASONING':
      return { ...base, route: 'RESEARCH_REMAINS_OPEN', next: 'the evidence does not establish the answer: the question stays open for better evidence; acceptance criteria are not loosened' };
    case 'NEGATIVE_RESEARCH_FINDING':
      return { ...base, route: 'RESEARCH_REMAINS_OPEN', next: 'an honest research outcome: the question stays unresolved and is reported as such; not a software defect and not a success' };
    case 'MISSING_INFORMATION_OR_OWNER_AUTHORITY':
      return { ...base, route: 'OWNER_ONLY', next: 'surfaced only after authorized remedies: name exactly the authority or fact required; every independent piece of work continues' };
  }
}

// ---------------------------------------------------------------------------- engineering intake

export interface OpenInvestigation {
  key: string;
  goalId: string;
  goalLive: boolean;
  classification: FailureClass;
  failureCode: string;
  mechanismId: string | null;
  cycle: Cycle;
  detail: string;
  occurrences: number;
  firstAt: string;
  lastAt: string;
  repaired: boolean;
}

/**
 * A confirmed blocker on a live goal is engineering work now (assignment: "actionable without waiting for recurrence on
 * three goals"). Only BROKEN_SOFTWARE_OR_HANDOFF on a live goal, not already repaired, becomes a weakness; research
 * outcomes, missing information and owner authority never do. The statistical detectors keep their thresholds for
 * broad prioritization; this is the second, narrower path. Pure.
 */
export function failureMemoryWeaknesses(open: readonly OpenInvestigation[]): Weakness[] {
  const out: Weakness[] = [];
  const seen = new Set<string>();
  for (const o of open) {
    if (!o.goalLive || o.repaired || o.classification !== 'BROKEN_SOFTWARE_OR_HANDOFF') continue;
    const key = `FAILURE:${o.goalId}:${o.mechanismId ?? 'UNFAMILIAR'}:${o.failureCode}`.slice(0, 200);
    if (seen.has(key)) continue;
    seen.add(key);
    const m = o.mechanismId ? mechanism(o.mechanismId) : undefined;
    out.push({
      key,
      kind: 'FAILURE_MEMORY_BLOCKER',
      title: `A ${o.cycle.toLowerCase()} failure blocks goal ${o.goalId}: ${(m?.title ?? 'unfamiliar failure').slice(0, 120)}`,
      problem: `${o.detail.slice(0, 400)} (${o.occurrences} occurrence(s) ${o.firstAt} → ${o.lastAt}, ${m ? `mechanism ${m.id}` : 'no recorded mechanism matches'})`,
      metric: o.cycle === 'RESEARCH' ? 'RESEARCH_DEFECT_RATE' : 'PLANNING_BRAIN_DEFECT_RATE',
      downstreamMetric: 'OWNER_INTERVENTIONS_PER_DAY',
      ownerComponent: m?.checks[0]?.owner ?? (o.cycle === 'RESEARCH' ? FUNNEL : PLAN),
      mutationScope: [...new Set([...(m?.paths ?? [PLAN, FUNNEL, ANSWERS]).map((p) => (p.endsWith('/') ? `${p}**` : p)), 'tests/failureMemory*.test.ts'])],
      frequency: o.occurrences,
      denominator: o.occurrences,
      // Observed on one goal, but the defect is in code every goal runs: ranked as general, with a full share.
      scope: 'GENERAL',
      severity: 'HIGH',
      researchQuestion: `What breaks "${o.failureCode.slice(0, 100)}" at ${o.cycle.toLowerCase()} and how is it repaired?`,
      samples: [o.detail.slice(0, 300)],
      knownCause: m && m.causeStatus === 'CONFIRMED' ? m.cause : null,
    });
  }
  return out;
}

/** A goal-less execution investigation, per operation (`executionInvestigations`). */
export interface ExecutionInvestigation {
  operation: string;
  detail: string;
  occurrences: number;
  firstAt: string;
  lastAt: string;
  resumedAt: string | null;
  /** The last VERIFIED or REPAIRED for the operation, if any. */
  closedAt: string | null;
  /** The last VERIFIED alone: a REPAIRED finding is still open until a transition that held verifies it. */
  verifiedAt: string | null;
  episodesClosed: number;
  /**
   * The last REOPENED for the operation, and how many: a VERIFIED closure the same failure came back after inside its
   * monitoring window (`recurrence.ts`). Each one is a repair that did not hold, so one is already recurrence.
   */
  reopenedAt?: string | null;
  reopenedCount?: number;
}

/** An open execution finding becomes repair work after this long unverified, or at this many closed episodes (recurring). */
export const EXECUTION_OPEN_BOUND_MS = 60 * 60_000;
export const EXECUTION_RECURRING_EPISODES = 3;

/** The files a repair of each execution operation may touch; anything else falls to the dispatcher and the watchdog. */
const EXECUTION_SCOPE: Record<string, string[]> = {
  dispatch_tick_stuck: ['server/services/dispatch/**', 'server/repos/bins.ts', 'tests/dispatchTick*.test.ts'],
  dispatch_tick_abandoned: ['server/services/dispatch/**', 'server/repos/bins.ts', 'tests/dispatchTick*.test.ts'],
  dispatch_tick_failed: ['server/services/dispatch/**', 'server/repos/bins.ts', 'tests/dispatch*.test.ts'],
  dispatch_idle_with_executable_work: ['server/services/dispatch/**', 'server/services/engineering/watchdog.ts', 'server/repos/bins.ts', 'tests/brainUtilization.test.ts'],
  supervision_stale: ['server/services/engineering/watchdog.ts', 'server/services/russell/loop.ts', 'server/services/planning/**', 'tests/executionLifecycle*.test.ts'],
  // A failed release of the canonical branch (Release 03: engineering failures were outside failure memory). The
  // engineering cycle's reading records each one and closes it when a later run of the same workflow succeeds, so one
  // red run that the next green one cleared raises nothing, and one left red, or red again and again, is work.
  'release:deploy': ['.github/workflows/deploy.yml', 'Dockerfile', 'fly.toml', 'tests/deploymentOwnership.test.ts'],
  'release:full_gate': ['.github/workflows/postgres-suite.yml', 'scripts/test-postgres.sh', 'tests/testingWorkflow.test.ts'],
  // The rest of the engineering execution failures the owner's 2026-12-03 assignment lists, read from the claim trial's
  // records and the canonical branch's merges by the same cycle reading (engineeringCycle.ts `executionFailures`).
  'claim:incomplete': ['.claude/hooks/finish-job.mjs', '.claude/skills/finish-the-job/SKILL.md', 'tests/finishJob.test.ts'],
  'claim:stopped_without_recovery': ['.claude/hooks/finish-job.mjs', '.claude/hooks/engineering-guard.mjs', 'tests/finishJob.test.ts'],
  // The owner reached a deficient claim before the judge did: the judge's latency and the claim gate are the repair.
  'claim:owner_found_first': ['scripts/engineering-trial.ts', 'server/domain/engineeringTrial.ts', '.claude/hooks/finish-job.mjs', 'tests/engineeringTrial.test.ts'],
  'claim:false_accept': ['server/domain/engineeringTrial.ts', 'scripts/engineering-trial.ts', 'tests/engineeringTrial.test.ts'],
  'canonical:revert': ['scripts/test-impacted.mjs', '.github/workflows/postgres-suite.yml', 'tests/testingWorkflow.test.ts'],
};

/**
 * The execution operations this route owns — the ones the execution path itself records and closes (RESUMED →
 * VERIFIED). Other goal-less ENGINEERING investigations are not execution defects and have their own owners: a referee
 * verdict on a Factory release is an enforced outcome (§128), the coordinator routes its own findings to improvement
 * (§130), an operator run's failure is the operator's. Reading them here would send unrelated work at the dispatcher.
 * The coordinator's execution-owned findings are the exception, below: they are measured as execution recovery.
 */
const DISPATCH_OPERATIONS: readonly string[] = Object.keys(EXECUTION_SCOPE);

/**
 * The operation the coordinator records a finding's investigation, VERIFIED close and REOPENED recurrence under
 * (`coordinator.ts` routeFinding / closeCleared): `coordinator:<code>`.
 */
export const coordinatorOperation = (code: string): string => `coordinator:${code}`;

/**
 * The coordinator's findings whose owner is the execution route (EXECUTION_STARVATION, STALE_LEASE, IDLE_BESIDE_WORK,
 * …), as the operations they are recorded under. They are execution recovery, whoever's pass detected them: production,
 * 2026-12-02, EXECUTION_STARVATION and STALE_LEASE were each closed VERIFIED four times in 24 h and then REOPENED under
 * `coordinator:<code>`, while `brain_operator_capacity` execution.recovery read {verified: 25, reopened: 0} because it
 * counted only the dispatcher's own operations — the recurrence was recorded and never measured. Derived from
 * FINDING_ROUTES, so every execution-owned finding the coordinator gains is counted without another list to keep.
 */
export const COORDINATOR_EXECUTION_OPERATIONS: readonly string[] = Object.entries(FINDING_ROUTES)
  .filter(([, route]) => route.owner === 'EXECUTION')
  .map(([code]) => coordinatorOperation(code));

/**
 * Every operation whose INVESTIGATION / RESUMED / VERIFIED / REPAIRED / REOPENED rows are execution recovery — what
 * `executionLifecycle` (watchdog) reads as `recovery`, and so what the operator measures. The dispatcher's own
 * operations (which also have a repair scope, `executionDefectWeaknesses`) and the coordinator's execution-owned
 * findings (which are routed through the coordinator's own recurrence path and carry no repair scope here).
 */
export const EXECUTION_OPERATIONS: readonly string[] = [...DISPATCH_OPERATIONS, ...COORDINATOR_EXECUTION_OPERATIONS];

/**
 * What a repair of one of the coordinator's execution-owned findings may touch: the execution owner's own code (the
 * dispatcher, the watchdog, the bins), which is where starvation, stale leases and idle capacity are produced.
 * Production, 2026-12-02: EXECUTION_STARVATION and STALE_LEASE were REOPENED four times each and no consumer turned the
 * reopening into work, because these operations had no repair scope and `executionDefectWeaknesses` skipped them.
 */
const COORDINATOR_EXECUTION_SCOPE: readonly string[] = ['server/services/dispatch/**', 'server/services/engineering/watchdog.ts', 'server/repos/bins.ts', 'tests/dispatch*.test.ts', 'tests/executionLifecycle*.test.ts'];

/**
 * The operation a goal-less aged acknowledgement is read under (`executionInvestigations`): `acknowledgement_aged:<code>`.
 * An acknowledgement with no goal has no goal-keyed consumer (`openInvestigations` reads goal-bound rows only), so the
 * execution-defect route is the improvement loop's door for it, one weakness per finding code.
 */
export const AGED_ACKNOWLEDGEMENT_OPERATION = 'acknowledgement_aged';
export const AGED_ACKNOWLEDGEMENT_PREFIX = `${AGED_ACKNOWLEDGEMENT_OPERATION}:`;

/** The owning team's code, as a scope: the directory of its owner module. */
function teamScope(code: string): string[] | undefined {
  const route = (FINDING_ROUTES as Record<string, { owner: string } | undefined>)[code];
  const owner = route ? TEAMS.find((t) => t.id === route.owner)?.owner : undefined;
  if (!owner) return undefined;
  return [`${owner.slice(0, owner.lastIndexOf('/'))}/**`];
}

/**
 * The files a repair of an execution investigation may touch, or undefined when the operation is not the execution
 * route's to repair (a referee verdict, an operator run): the dispatcher's own operations, the coordinator's
 * execution-owned findings, and a goal-less finding acknowledged past its bound (its owning team's code).
 */
export function executionRepairScope(operation: string): readonly string[] | undefined {
  if (EXECUTION_SCOPE[operation]) return EXECUTION_SCOPE[operation];
  if (COORDINATOR_EXECUTION_OPERATIONS.includes(operation)) return COORDINATOR_EXECUTION_SCOPE;
  if (operation.startsWith(AGED_ACKNOWLEDGEMENT_PREFIX)) return teamScope(operation.slice(AGED_ACKNOWLEDGEMENT_PREFIX.length));
  return undefined;
}

/**
 * The second route out of failure memory (assignment §5: detect, classify, investigate, route, verify): a goal-less
 * execution finding that its own continuation did not clear within its bound, or that keeps recurring, is engineering
 * work for the improvement loop — keyed `EXECUTION:<operation>`, so every recurrence is one candidate. A finding that
 * was resumed and verified inside its bound is a transient the system already recovered from, and raises nothing.
 * Pure.
 */
export function executionDefectWeaknesses(rows: readonly ExecutionInvestigation[], nowIso: string): Weakness[] {
  const now = Date.parse(nowIso);
  const out: Weakness[] = [];
  for (const r of rows) {
    const scope = executionRepairScope(r.operation);
    if (!scope || scope.length === 0) continue;
    const open = !(r.closedAt && r.closedAt >= r.lastAt);
    const stuckOpen = open && now - Date.parse(r.lastAt) >= EXECUTION_OPEN_BOUND_MS;
    // A REOPENED closure is a verified repair that did not hold: the recurrence is already established, so the shared
    // mechanism is repair work now, not after two more verified repairs.
    const reopened = (r.reopenedCount ?? 0) > 0;
    const recurring = reopened || (r.episodesClosed >= EXECUTION_RECURRING_EPISODES && r.occurrences >= EXECUTION_RECURRING_EPISODES);
    if (!stuckOpen && !recurring) continue;
    out.push({
      key: `EXECUTION:${r.operation}`.slice(0, 200),
      kind: 'EXECUTION_DEFECT',
      title: `An execution defect ${stuckOpen ? 'its continuation did not clear' : 'keeps recurring'}: ${r.operation}`,
      problem: `${r.detail.slice(0, 400)} (${r.occurrences} occurrence(s) ${r.firstAt} → ${r.lastAt}; ${r.episodesClosed} episode(s) verified cleared${reopened ? `; reopened ${r.reopenedCount} time(s) after a verified repair, last ${r.reopenedAt}` : ''}; ${open ? `open, ${r.resumedAt && r.resumedAt >= r.lastAt ? 'resumed' : 'not resumed'} since its last occurrence` : 'currently clear'})`,
      metric: 'AUTO_RECOVERY_RATE',
      downstreamMetric: 'OWNER_INTERVENTIONS_PER_DAY',
      ownerComponent: scope[0]!.replace('/**', '/'),
      mutationScope: [...scope],
      frequency: r.occurrences,
      denominator: r.occurrences,
      scope: 'GENERAL',
      severity: stuckOpen ? 'HIGH' : 'MEDIUM',
      researchQuestion: `What causes "${r.operation}" in Brain's execution path and how is it repaired?`,
      samples: [r.detail.slice(0, 300)],
      knownCause: null,
    });
  }
  return out;
}

// ------------------------------------------------------------------------------------- report

export interface FailureEventView {
  mechanismId: string | null;
  kind: EventKind;
  cycle: string;
  entryPoint: string;
  checkId: string | null;
  goalId: string | null;
  classification: string | null;
  failureCode: string | null;
  detail: string | null;
  occurrences: number;
  overheadMs: number;
  lastAt: string;
}

/**
 * The failure memory's section of the planning and research reports: lessons consulted and checks executed; what was
 * prevented, detected, repaired, recurring and unresolved; resumed work; owner intervention; overhead; false positives
 * and invalidated lessons; and any run-time check the catalog names that nothing has invoked (an integration defect).
 * Prevalence is measured over the rows given; the catalog's lessons are listed whatever the window. Pure.
 */
export function failureMemoryReport(events: readonly FailureEventView[], scope: { cycle?: Cycle; goalId?: string | null } = {}) {
  // A goal's report shows every protection that ran for it, in either cycle (the answer pass is shared); the cycle
  // scopes only which of the catalog's run-time checks are expected to have run.
  const inScope = events.filter((e) => !scope.goalId || e.goalId === scope.goalId || e.goalId === null);
  const sum = (kind: EventKind) => inScope.filter((e) => e.kind === kind).reduce((s, e) => s + e.occurrences, 0);
  const byCheck = new Map<string, { checks: number; prevented: number; detected: number; allowed: number; overheadMs: number }>();
  for (const e of inScope) {
    if (!e.checkId) continue;
    const k = `${e.checkId}@${e.entryPoint}/${e.cycle}`;
    const g = byCheck.get(k) ?? { checks: 0, prevented: 0, detected: 0, allowed: 0, overheadMs: 0 };
    if (e.kind === 'CHECKED') { g.checks += e.occurrences; g.overheadMs += e.overheadMs; }
    if (e.kind === 'PREVENTED') g.prevented += e.occurrences;
    if (e.kind === 'DETECTED') g.detected += e.occurrences;
    if (e.kind === 'ALLOWED') g.allowed += e.occurrences;
    byCheck.set(k, g);
  }
  const runtime = MECHANISMS.flatMap((m) => m.checks.filter((c) => c.kind !== 'TEST_GUARD').flatMap((c) => c.cycles.map((cy) => ({ m, c, cy }))))
    .filter((x) => !scope.cycle || x.cy === scope.cycle);
  const neverInvoked = runtime.filter((x) => !byCheck.has(`${x.c.id}@${x.c.entryPoint}/${x.cy}`)).map((x) => `${x.c.id}@${x.c.entryPoint}/${x.cy}`);
  const investigations = inScope.filter((e) => e.kind === 'INVESTIGATION');
  const repairedKeys = new Set(inScope.filter((e) => e.kind === 'REPAIRED' || e.kind === 'VERIFIED').map((e) => `${e.mechanismId}|${e.failureCode}`));
  const unresolved = investigations.filter((e) => !repairedKeys.has(`${e.mechanismId}|${e.failureCode}`));
  const recurring = investigations.filter((e) => e.occurrences > 1 || (e.mechanismId && sum('REPAIRED') > 0 && inScope.some((r) => r.kind === 'REPAIRED' && r.mechanismId === e.mechanismId && r.lastAt < e.lastAt)));
  return {
    lessonsInCatalog: MECHANISMS.length,
    observationsSeeded: OBSERVATIONS.length,
    lessonsConsulted: [...new Set(inScope.filter((e) => e.kind === 'CHECKED' && e.mechanismId).map((e) => e.mechanismId!))],
    checksExecuted: sum('CHECKED'),
    prevented: sum('PREVENTED'),
    detected: sum('DETECTED'),
    allowed: sum('ALLOWED'),
    investigations: investigations.length,
    byClassification: Object.fromEntries(FAILURE_CLASSES.map((c) => [c, investigations.filter((e) => e.classification === c).length])),
    repaired: sum('REPAIRED'),
    verified: sum('VERIFIED'),
    recurring: recurring.map((e) => ({ mechanismId: e.mechanismId, failureCode: e.failureCode, occurrences: e.occurrences, lastAt: e.lastAt })),
    unresolved: unresolved.slice(0, 20).map((e) => ({ mechanismId: e.mechanismId, classification: e.classification, failureCode: e.failureCode, goalId: e.goalId, detail: (e.detail ?? '').slice(0, 200), lastAt: e.lastAt })),
    resumedWork: inScope.filter((e) => e.kind === 'RESUMED').map((e) => ({ goalId: e.goalId, detail: (e.detail ?? '').slice(0, 200), at: e.lastAt })),
    ownerIntervention: investigations.filter((e) => e.classification === 'MISSING_INFORMATION_OR_OWNER_AUTHORITY').map((e) => ({ goalId: e.goalId, detail: (e.detail ?? '').slice(0, 200) })),
    overhead: { checkMs: inScope.filter((e) => e.kind === 'CHECKED').reduce((s, e) => s + e.overheadMs, 0), investigationMs: investigations.reduce((s, e) => s + e.overheadMs, 0) },
    falsePositives: sum('FALSE_POSITIVE'),
    invalidated: sum('INVALIDATED'),
    reopened: sum('REOPENED'),
    byCheck: Object.fromEntries(byCheck),
    neverInvoked,
    note: 'Prevalence is counted over the rows read; the catalog keeps every lesson whatever this window shows. Outcome improvement is the planning/research report\'s own measures, not these counts.',
  };
}
