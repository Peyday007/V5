/**
 * The black box's safeguards, named (release 03 §3, §6): each one is a single guard expression in the code that
 * enforces a lifecycle rule, with the replacement that disables it. `ablation.ts` disables each one in an isolated
 * worktree and requires the tests a developer's gate would run (the tests that import the file, plus any named
 * here) to fail. A safeguard whose absence no test notices is a verification gap, and becomes an engineering
 * assignment. `tests/engineeringAblation.test.ts` refuses an entry whose guard text no longer occurs exactly once,
 * so the registry cannot rot silently when the code moves: the entry is updated with the code.
 *
 * Adding one: name the system and the responsibility it enforces, copy the guard expression verbatim, and give the
 * smallest replacement that switches the rule off while keeping the file compiling.
 */
export interface Safeguard {
  id: string;
  /** One of the systems in `systems.ts` (by id) the safeguard belongs to. */
  system: string;
  /** The rule, in a sentence: what it prevents. */
  responsibility: string;
  file: string;
  /** The guard text, verbatim; must occur exactly once in `file`. */
  find: string;
  /** The same text with the rule switched off. */
  replace: string;
  /** Tests beyond those that import `file` directly that are meant to notice. */
  tests?: string[];
}

export const SAFEGUARDS: Safeguard[] = [
  {
    id: 'ENG-ADMIT-OUTCOME',
    system: 'engineering',
    responsibility: 'An engineering assignment is not completed, verified or authorized without outcome evidence.',
    file: 'bench/engineering/assignment.ts',
    find: "if ((at === 'COMPLETE' || at === 'VERIFY' || at === 'AUTHORIZE') && !text(r.outcomeEvidence)) refused.push('outcomeEvidence');",
    replace: '/* ablated: outcome evidence not required */',
  },
  {
    id: 'ENG-ADMIT-INDEPENDENT',
    system: 'engineering',
    responsibility: 'A correction is verified only by a resource other than the one that made it.',
    file: 'bench/engineering/assignment.ts',
    find: 'r.verification.by !== r.responsible',
    replace: 'true',
  },
  {
    id: 'ENG-ADMIT-RECORD',
    system: 'engineering',
    responsibility: 'No engineering is dispatched without its complete visibility record (objective, problem, evidence, acceptance, verification…).',
    file: 'bench/engineering/assignment.ts',
    find: 'const refused = recordGaps(r);',
    replace: 'const refused: string[] = [];',
  },
  {
    id: 'FACTORY-RELEASE-REFEREE-REJECTED',
    system: 'referee',
    responsibility: 'A campaign the instruction referee REJECTED is not released.',
    file: 'server/services/factory/release/gate.ts',
    find: "else if (input.referee?.verdict === 'REJECTED') reasons.push(",
    replace: "else if (false as boolean) reasons.push(",
  },
  {
    id: 'FACTORY-RELEASE-REFEREE-UNJUDGED',
    system: 'referee',
    responsibility: 'A campaign the instruction referee never judged is not released.',
    file: 'server/services/factory/release/gate.ts',
    find: "if (input.referee === null) reasons.push('The instruction referee has not judged this campaign; a release is not claimed unjudged.');",
    replace: '/* ablated: unjudged campaigns release */',
  },
  {
    id: 'FACTORY-RELEASE-REVIEWED-SHA',
    system: 'black-box',
    responsibility: 'A release is refused when the passing review read a different commit than the one being released.',
    file: 'server/services/factory/release/gate.ts',
    find: 'if (campaign.integrationSha && review.reviewedSha !== campaign.integrationSha) {',
    replace: 'if (false as boolean) {',
  },
  {
    id: 'FACTORY-RELEASE-OPEN-FINDINGS',
    system: 'black-box',
    responsibility: 'A release is refused while a BLOCKER, MAJOR or unclassified review finding is open.',
    file: 'server/services/factory/release/gate.ts',
    find: 'if (blocking.length > 0) {',
    replace: 'if (false as boolean) {',
  },
  {
    id: 'FAILURE-REPAIR-UNVERIFIED',
    system: 'failure-memory',
    responsibility: 'A repaired failure stays open (unverified) until a VERIFIED or REOPENED event follows it; a repair is not resolution.',
    file: 'server/services/failureMemory/guard.ts',
    find: "WHERE r.kind = 'REPAIRED' AND NOT EXISTS (SELECT 1 FROM failure_events v WHERE v.kind IN ('VERIFIED', 'REOPENED') AND v.work_ref = r.work_ref)",
    replace: "WHERE r.kind = 'REPAIRED' AND 1 = 0",
  },
  {
    id: 'FACTORY-OUTCOME-REFEREE-REJECTED',
    system: 'referee',
    responsibility: 'A merge-derived outcome (a hand merge, a carried campaign) is not LIVE when the referee REJECTED the campaign.',
    file: 'server/services/factory/release/outcome.ts',
    find: "if (verdict?.verdict === 'REJECTED') {",
    replace: 'if (false as boolean) {',
  },
  {
    id: 'FACTORY-OUTCOME-REFEREE-UNJUDGED',
    system: 'referee',
    responsibility: 'After the automatic release gate ran and ended unmerged, a hand merge is LIVE only on an ACCEPTED verdict.',
    file: 'server/services/factory/release/outcome.ts',
    find: "if (gateRan && verdict?.verdict !== 'ACCEPTED') {",
    replace: 'if (false as boolean) {',
  },
  {
    id: 'COORDINATOR-DONE-UNREFEREED',
    system: 'coordinator',
    responsibility: 'A DONE status for a subject the referee judges (plan, campaign, ledger) is refused when it has no verdict at all.',
    file: 'server/domain/coordinator.ts',
    find: 'if (!v && REFEREE_SUBJECT.test(e.subject.ref)) {',
    replace: 'if (false as boolean) {',
  },
  {
    id: 'FACTORY-COMPLETE-REFEREE',
    system: 'referee',
    responsibility: 'A campaign enters COMPLETE only when the referee ACCEPTED it.',
    file: 'server/services/factory/release/plan.ts',
    find: "if (verdict?.verdict === 'ACCEPTED') return { held: false };",
    replace: 'if (true as boolean) return { held: false };',
  },
  {
    id: 'FACTORY-LOOP-COMPLETE-HOLD',
    system: 'black-box',
    responsibility: 'The local Factory loop holds a campaign out of COMPLETE when the referee holds it.',
    file: 'server/services/factory/loop.ts',
    find: 'if (hold.held) {',
    replace: 'if (false as boolean) {',
  },
  {
    id: 'FACTORY-REMOTE-COMPLETE-HOLD',
    system: 'black-box',
    responsibility: 'The remote Factory loop (routine workers) holds a campaign out of COMPLETE when the referee holds it.',
    file: 'server/services/factory/remoteLoop.ts',
    find: 'if (hold.held) {',
    replace: 'if (false as boolean) {',
  },
  {
    id: 'FACTORY-MERGE-REFEREE-FRESH',
    system: 'referee',
    responsibility: 'The merge re-reads the referee: a REJECTED verdict recorded while the gate ran stops the merge.',
    file: 'server/services/factory/release/plan.ts',
    find: "if (verdict?.verdict !== 'ACCEPTED') {",
    replace: 'if (false as boolean) {',
  },
  {
    id: 'FREE-LANE-STARTUP-KEEPS-TARGET',
    system: 'scheduling',
    responsibility: 'A restart’s startup hold limits the slots opened, never the learned target.',
    file: 'server/services/freeLane/capacity.ts',
    find: 'target: pool.target, reason: `starting up: ',
    replace: 'target: Math.min(decision.target, START_TARGET), reason: `starting up: ',
  },
  {
    id: 'FREE-LANE-STARTUP-NO-PERSIST',
    system: 'scheduling',
    responsibility: 'The startup hold does not overwrite the saved concurrency target.',
    file: 'server/services/freeLane/capacity.ts',
    find: 'if (!holding) await writeCapacity(',
    replace: 'await writeCapacity(',
  },
  {
    id: 'FREE-LANE-CONTENTION-MEASURED',
    system: 'scheduling',
    responsibility: 'Database contention that holds the free lane is a measured wait, not one waiter.',
    file: 'server/services/freeLane/capacity.ts',
    find: 'dbContended: Math.max(input.longestWorkloadWaitMs, input.longestControlWaitMs) >= SATURATION_WAIT_MS / 4,',
    replace: 'dbContended: input.peakWaiting > 0 || input.peakControlWaiting > 0,',
  },
  {
    id: 'WATCHDOG-RESEARCH-IDLE-REAL',
    system: 'scheduling',
    responsibility: 'Research slots read idle only when the free lane that runs missions has room (no false idle finding).',
    file: 'server/services/engineering/watchdog.ts',
    find: 'const idle = startable > 0 && laneBacklog === null;',
    replace: 'const idle = startable > 0;',
  },
  {
    id: 'WATCHDOG-BACKLOG-AGE-CLAIMABLE',
    system: 'scheduling',
    responsibility: 'The backlog age is read over work a worker can claim; orphans are counted apart.',
    file: 'server/services/engineering/watchdog.ts',
    find: '`SELECT MIN(available_at) AS at FROM work_items WHERE ${CLAIMABLE_READY_SQL}`,',
    replace: "\"SELECT MIN(available_at) AS at FROM work_items WHERE state = 'QUEUED' AND available_at <= ?\",",
  },
  {
    id: 'SURVEY-MAP-OMISSION',
    system: 'engineering',
    responsibility: 'A material responsibility the survey omits is carried as an omission (and becomes an experiment), never dropped.',
    file: 'bench/engineering/survey.ts',
    find: "if (e.status !== 'FULFILLED') omitted.push(e);",
    replace: '/* ablated: omissions vanish */',
  },
  {
    id: 'REPORT-FACTORY-ELIGIBLE-ONLY',
    system: 'coordinator',
    responsibility: 'The owner report counts as waiting only Factory units the line could run; dead units of finished, blocked or local campaigns are labelled, not reported as stranded work.',
    file: 'server/services/operator/operationsReport.ts',
    find: "const liveUnits = units.filter((u) => dispositionOf(u) === 'ELIGIBLE');",
    replace: 'const liveUnits = units;',
  },
  {
    id: 'WATCHDOG-ROUTINE-FIRE-IN-FLIGHT',
    system: 'scheduling',
    responsibility: 'A routine bin whose fire is in flight is active, not executable work beside idle capacity (no false idle finding).',
    file: 'server/services/engineering/watchdog.ts',
    find: 'AND NOT ${arrivingSql}',
    replace: '',
  },
  {
    id: 'FREE-LANE-STOP-GENERATION',
    system: 'scheduling',
    responsibility: 'A control step in flight when the free lane stops does not rebuild the stopped pools from the previous run.',
    file: 'server/services/freeLane/capacity.ts',
    find: 'if (gen !== generation) return null;\n  for (const [index, worker] of workersCache.entries()) {',
    replace: 'for (const [index, worker] of workersCache.entries()) {',
  },
  {
    id: "FAILURE-REPAIR-IS-NOT-VERIFIED",
    system: "failure-memory",
    responsibility: "An execution finding closes only on VERIFIED; a delivered repair leaves it open, awaiting verification.",
    file: "server/services/failureMemory/guard.ts",
    find: "MAX(CASE WHEN kind = 'VERIFIED' AND work_ref IS NULL THEN last_at END) AS verified",
    replace: "MAX(CASE WHEN kind IN ('VERIFIED', 'REPAIRED') AND work_ref IS NULL THEN last_at END) AS verified",
  },
  {
    id: "WATCHDOG-REPAIR-IS-NOT-VERIFIED",
    system: "failure-memory",
    responsibility: "The watchdog reports a finding as closed only on VERIFIED, not on a repair.",
    file: "server/services/engineering/watchdog.ts",
    find: "r.kind === 'VERIFIED' && r.last_at >= last",
    replace: "(r.kind === 'VERIFIED' || r.kind === 'REPAIRED') && r.last_at >= last",
  },
  {
    id: "COORDINATOR-VANISHED-NOT-VERIFIED",
    system: "coordinator",
    responsibility: "A routed finding that merely vanished is recorded CHECKED, not VERIFIED; only a recorded correction verifies it.",
    file: "server/services/coordinator/coordinator.ts",
    find: "kind: correctedAt ? 'VERIFIED' : 'CHECKED',",
    replace: "kind: 'VERIFIED',",
  },
  {
    id: "FAILURE-NO-VERIFY-BY-SILENCE",
    system: "failure-memory",
    responsibility: "An execution repair is verified only when the operation was observed holding after it, never by silence.",
    file: "server/services/failureMemory/guard.ts",
    find: ">= EXECUTION_REPAIR_WATCH_MS && held?.at) {",
    replace: ">= EXECUTION_REPAIR_WATCH_MS) {",
  },
  {
    id: "OPERATOR-VERIFY-EVIDENCE",
    system: "black-box",
    responsibility: "An operator verification needs substantive evidence.",
    file: "server/services/operator/decisions.ts",
    find: "if (input.evidence.trim().length < MIN_VERIFY_EVIDENCE)",
    replace: "if (!input.evidence.trim())",
  },
  {
    id: "OPERATOR-VERIFY-HORIZON",
    system: "black-box",
    responsibility: "A prediction is judged missed only once its horizon has passed.",
    file: "server/services/operator/decisions.ts",
    find: "if (!input.occurred && !(dueMs <= (ctx.nowMs ?? Date.now())))",
    replace: "if (false as boolean)",
  },
  {
    id: "REPORT-LIVE-GOAL",
    system: "coordinator",
    responsibility: "The hourly report describes a live goal's plan, never a paused one the goal pass stopped reading.",
    file: "server/services/operator/operationsReport.ts",
    find: "if (!row || (!row.paused_at && !row.archived_at && !row.cancelled_at)) return configured;",
    replace: "if (!row || (!row.archived_at && !row.cancelled_at)) return configured;",
  },
  {
    id: "FAILURE-PLAN-READS-EVIDENCE",
    system: "failure-memory",
    responsibility: "Validated research a live plan has not read for more than the lag is DETECTED.",
    file: "server/domain/failureMemory.ts",
    find: "if (waited <= lag) return",
    replace: "if (waited <= Infinity) return",
  },
  {
    id: 'ENG-LANE-REDISCOVER',
    system: 'engineering',
    responsibility: 'The GPU lane goes to the pod RunPod lists, not to the address a secret last recorded.',
    file: 'bench/engineering/lane.ts',
    find: 'const pod = await findPod({ apiKey, oldUrl: endpoint.url || null, fetchImpl });',
    replace: 'const pod = null as Awaited<ReturnType<typeof findPod>>;',
  },
  {
    id: 'ENG-LANE-PROBE',
    system: 'engineering',
    responsibility: 'A GPU address that does not answer /v1/models is sent no work.',
    file: 'bench/engineering/lane.ts',
    find: 'if (!probe.ok) return { lane, endpoint, source, servedModel: null, ok: false, reason: `the ${source} address does not serve: ${probe.detail}`, notes };',
    replace: '/* ablated: an address that does not serve is used */',
  },
  {
    id: 'ENG-LANE-BREAKER',
    system: 'engineering',
    responsibility: 'After N consecutive route failures a lane is sent nothing more for the run.',
    file: 'bench/engineering/lane.ts',
    find: 'else if (++state.consecutive >= breakerAfter && !state.open) {',
    replace: 'else if (false as boolean) {',
  },
  {
    id: 'ENG-LANE-DEADLINE',
    system: 'engineering',
    responsibility: 'A model call ends at its deadline even when the transport never answers.',
    file: 'bench/engineering/lane.ts',
    find: 'result = await Promise.race([chatFor(resolved.endpoint, bounded, remaining)(messages, tools, maxTokens, toolChoice), expired]);',
    replace: 'result = await chatFor(resolved.endpoint, fetchImpl, 300_000)(messages, tools, maxTokens, toolChoice);',
  },
];
