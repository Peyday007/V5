/**
 * The planning-system assignment's requirements ledger (owner's assignment, 2026-11-30).
 *
 * Reads the verbatim source (`objectives/programs/planning-system/release-01.md`) with Factory's own extractor
 * (`program/spec.ts`, §96), assigns every source item to exactly one requirement with a stable key, and records for
 * each: the existing owner, whether that owner was SUFFICIENT, EXTENDED here, PREPARED (deployment made ready, a live
 * run needs authority this assignment does not grant), or a PROCESS obligation on the session; the evidence; and
 * whether that evidence is implemented-and-tested code, a document, or a demonstrated production run. The map is then
 * judged by `validateRequirementMap` — the same gate that refuses an omitted normative item — so an omission fails the
 * generator and `tests/planningSystemLedger.test.ts`, never a reading by eye.
 *
 * Usage: npx tsx scripts/program-map-planning-system.ts [--write]
 *   prints the validation; --write regenerates release-01.map.json and LEDGER.md beside the source.
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractSourceItems, sha256, uncoveredLines } from '../server/services/factory/program/spec.ts';
import { validateRequirementMap } from '../server/services/factory/program/map.ts';
import type { ProgramRequirement, RequirementMap, SourceItem } from '../server/domain/factoryProgram.ts';

export const DIR = 'objectives/programs/planning-system';
export const SOURCE = `${DIR}/release-01.md`;

export type Assessment = 'SUFFICIENT' | 'EXTENDED' | 'PREPARED' | 'PROCESS';
/** Implemented functionality, a documented intention, or behavior an actual run demonstrated (assignment item 8). */
export type EvidenceKind = 'IMPLEMENTED_TESTED' | 'DOCUMENTED' | 'DEMONSTRATED_RUN' | 'NOT_DEMONSTRATED';

interface Entry {
  key: string;
  items: string[];
  title: string;
  assessment: Assessment;
  evidenceKind: EvidenceKind;
  owner: string[];
  /** A runnable check (a test selection) or a document path; never a claim. */
  evidence: string;
  note: string;
}

const CYCLE = 'tests/planningSystemCycle.test.ts';
const PATH_T = 'tests/sessionPlanningPath.test.ts';
const CONT_T = 'tests/planningContinuation.test.ts';
const LEDGER_T = 'tests/planningSystemLedger.test.ts';
const SP = 'server/services/planning/sessionPlanning.ts';
const SPD = 'server/domain/sessionPlanning.ts';
const PC = 'server/domain/planningCycle.ts';
const PM = 'server/services/planning/planningMeter.ts';
const RP = 'server/services/cheap/runpodRestore.ts';
const POD = 'server/services/cheap/runpodPod.ts';
const WR = `${DIR}/WORK-RECORD.md`;
const vt = (file: string, name?: string) => `npx vitest run ${file}${name ? ` -t "${name}"` : ''}`;

const s = (...n: number[]) => n.map((x) => `S-${String(x).padStart(4, '0')}`);
const range = (a: number, b: number) => s(...Array.from({ length: b - a + 1 }, (_, i) => a + i));

export const ENTRIES: Entry[] = [
  // ------------------------------------------------------------------ RUNPOD DEPLOYMENT AND WORKLOAD ROUTING
  { key: 'PS-RUNPOD-01', items: s(1), title: 'RunPod is the execution environment of the self-hosted model and its workers', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [RP, POD, 'server/services/cheap/runpod.ts'], evidence: vt(CYCLE, 'the RunPod planning pool'), note: 'GPU slot of the free lane (§86, §121); planning-pool recipes added. No pod is running: not demonstrated live (PS-RUNPOD-08).' },
  { key: 'PS-RUNPOD-02', items: s(2), title: 'Inspect existing RunPod resources and Brain connections first; reuse; extend coordination', assessment: 'SUFFICIENT', evidenceKind: 'DOCUMENTED', owner: [RP, POD, 'docs/RUNPOD.md', 'docs/RUNPOD-SMALL-WORKER-PREP-2026-11-30.md'], evidence: WR, note: 'Inspected: recipes, supervisor, survey (balance $172.90, A100 pod y7us619p8bi0to EXITED, $0/h, 2026-11-30 05:06Z). Records stay in Brain’s database.' },
  { key: 'PS-RUNPOD-03', items: s(3), title: 'Reproducible deployment: container config, persistent storage, authenticated connection, health, telemetry, checkpoint, restart recovery', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [RP, POD, 'server/services/cheap/gpuStatus.ts', '.github/workflows/cheap-lane.yml'], evidence: vt(CYCLE, 'persists weights and checkpoints'), note: 'Recipe = container config (stock vLLM image + start command); --api-key auth and probe; vllmReady health; RUNPOD_POD samples; recreate-from-recipe recovery (§121). Added: owner-configured network volume for weights/checkpoints (podVolume).' },
  { key: 'PS-RUNPOD-04', items: s(4), title: 'One shared GPU pool across compatible workloads; no GPU per reviewer or role', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [POD, 'server/services/freeLane/capacity.ts'], evidence: vt(CYCLE, 'one shared 48 GB card'), note: 'One GPU slot in the lane controller; every recipe is one card; roles share sequences.' },
  { key: 'PS-RUNPOD-05', items: s(5), title: 'Provisional A40 48 GB near $0.59/h; compare L40 near $0.82/h if measured to pay', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [RP], evidence: vt(CYCLE, 'one shared 48 GB card'), note: 'Recipes qwen3-32b-awq-a40 and qwen3-32b-awq-l40, benched side by side by `cheap-lane.yml runpod-bench`. Preference only: no price assumed, no spend authorized.' },
  { key: 'PS-RUNPOD-06', items: s(6), title: 'Select model, context and concurrency by representative quality/throughput measurement; record accepted work, repair overhead, latency, memory, cost', assessment: 'PREPARED', evidenceKind: 'NOT_DEMONSTRATED', owner: ['server/services/cheap/modelBench.ts', 'scripts/runpod-bench.ts', 'server/services/cheap/gpuCapacity.ts'], evidence: vt('tests/gpuCapacity.test.ts'), note: 'The bench (seven Brain tasks) and accepted-per-dollar reading exist; the A40/L40 measurement itself needs a paid bench pod — not authorized by this assignment.' },
  { key: 'PS-RUNPOD-07', items: s(7), title: 'Route routine inference to RunPod, deterministic work to CPU, difficult/consequential reasoning to subscription Opus; adjust by measurement', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/services/cheap/runpod.ts', 'server/services/bins/routing.ts', PC], evidence: vt(CYCLE, 'keeps dependencies'), note: 'Research/verification on the GPU slot with free-model fallback; plan reviews and continuation on Claude sessions (PLAN_* bins); calculations in code. ACTION_WORK names each kind’s resource; the §86 controller adjusts concurrency by measured latency.' },
  { key: 'PS-RUNPOD-08', items: s(8), title: 'Utilization, queueing, costs and useful throughput feed the compute meter and completion forecast', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PM, PC, 'server/services/cheap/gpuStatus.ts'], evidence: vt(CYCLE, 'names spend by its window'), note: 'brain_planning_report reads gpuStatus (rate, spend) into compute and the forecast’s added-cost.' },
  { key: 'PS-RUNPOD-09', items: s(9), title: 'Checkpointing and idle shutdown without losing work; coordination and records available with GPU stopped; retained storage reported apart', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [POD, RP, PM], evidence: `${vt('tests/runpodPod.test.ts')} && ${vt(CYCLE, 'persists weights and checkpoints')}`, note: 'Idle stop after 30 min; a paused GPU slot routes to the free model (no work lost); queue leases return unfinished work; records in Brain’s DB. Retained volume cost (published $0.07/GB-month) reported apart.' },
  { key: 'PS-RUNPOD-10', items: s(10), title: 'Deployment preparation only; paid provisioning needs existing owner authorization', assessment: 'PREPARED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [POD, RP], evidence: vt('tests/runpodContinuous.test.ts'), note: 'Nothing was provisioned. rateRefusal binds the authorized $/h; a network volume is only attached when the owner configured one.' },
  { key: 'PS-SCOPE-01', items: s(11, 12), title: 'Implement the planning, improvement, measurement and visibility cycle in Peyday007/V5; not a business-plan document', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, PC, PM], evidence: vt(CYCLE), note: 'Code and tests on the canonical branch; no plan document substituted.' },
  // ------------------------------------------------------------------ OUTCOME
  { key: 'PS-OUT-01', items: s(13), title: 'Objective through discovery, evidence, candidates, calculation, execution verification, independent review, improvement, repair, recheck', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, SPD, 'server/services/planning/revisionForecast.ts', 'server/services/goals/committee.ts'], evidence: vt(PATH_T, 'forecasts, independently reviews and publishes'), note: 'brain_planning_* session path.' },
  { key: 'PS-OUT-02', items: s(14), title: 'Continue useful authorized work until a supported executable plan or an evidenced blocker', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, 'server/services/goals/plan.ts'], evidence: vt(CONT_T), note: 'continuePlanning on a 5-minute tick; stop only after an independent challenge.' },
  { key: 'PS-OUT-03', items: s(15), title: 'The owner does not identify defects, translate findings, advance stages or repeat lessons', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, PC, 'server/services/improvement/loop.ts'], evidence: vt(CYCLE, 'return paths'), note: 'Findings routed by code; recurring Brain defects reach the improvement loop.' },
  { key: 'PS-OUT-04', items: s(16), title: 'Inspectable progress, timing, resources, costs, bottlenecks, forecasts and improvement history', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PM, PC, 'server/mcp/planningTools.ts'], evidence: vt(CYCLE, 'the completion forecast'), note: 'brain_planning_report.' },
  // ------------------------------------------------------------------ PRESERVE
  { key: 'PS-PRES-01', items: s(17), title: 'Read the repository’s instructions and engineering policies', assessment: 'PROCESS', evidenceKind: 'DOCUMENTED', owner: ['CLAUDE.md', 'server/domain/engineering.ts'], evidence: WR, note: 'Read CLAUDE.md, the finish-the-job skill, §96/§97/§113/§117/§121; preflight and duplicate checks run.' },
  { key: 'PS-PRES-02', items: s(18), title: 'The assignment verbatim in a version-controlled document', assessment: 'PROCESS', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SOURCE], evidence: vt(LEDGER_T, 'verbatim'), note: 'Copied from the transcript, SHA-256 pinned in the map.' },
  { key: 'PS-PRES-03', items: s(19), title: 'A requirements ledger with stable ids linked to source passages', assessment: 'PROCESS', evidenceKind: 'IMPLEMENTED_TESTED', owner: [`${DIR}/release-01.map.json`, `${DIR}/LEDGER.md`, 'scripts/program-map-planning-system.ts'], evidence: vt(LEDGER_T), note: 'Keys PS-*; each cites S-items with line ranges linking into the source.' },
  { key: 'PS-PRES-04', items: s(20), title: 'A resumable work record: revision, decisions, completed, unresolved, evidence, next actions', assessment: 'PROCESS', evidenceKind: 'DOCUMENTED', owner: [WR], evidence: vt(LEDGER_T, 'work record'), note: '' },
  { key: 'PS-PRES-05', items: s(21), title: 'Compare the ledger against the assignment to detect omissions before implementing', assessment: 'PROCESS', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/services/factory/program/map.ts'], evidence: vt(LEDGER_T, 'omits nothing'), note: 'validateRequirementMap refuses an uncited normative item (OMITTED_REQUIREMENT).' },
  { key: 'PS-PRES-06', items: s(22), title: 'Root instructions concise, with pointers', assessment: 'PROCESS', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['CLAUDE.md'], evidence: vt('tests/claudeMdBudget.test.ts'), note: 'One pointer line added.' },
  { key: 'PS-PRES-07', items: s(23), title: 'Reload the assignment and reconcile the work record after compaction, interruption or a new session', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['.claude/hooks/restore-objective.mjs', 'CLAUDE.md'], evidence: vt('tests/restoreObjective.test.ts'), note: 'The hook re-injects the owner’s words after compact/resume; CLAUDE.md points a new session at the source and work record.' },
  { key: 'PS-PRES-08', items: s(24, 25), title: 'Keep implemented / documented / demonstrated distinct; demonstrate coverage through implementation and evidence', assessment: 'PROCESS', evidenceKind: 'IMPLEMENTED_TESTED', owner: [`${DIR}/LEDGER.md`], evidence: vt(LEDGER_T, 'evidence kind'), note: 'Every requirement carries assessment and evidenceKind.' },
  // ------------------------------------------------------------------ OWNER CONSTRAINTS
  { key: 'PS-CON-01', items: s(26), title: 'Use the existing Claude subscription path; no paid model API requirement', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/services/bins/routing.ts', 'server/mcp/planningTools.ts'], evidence: vt(CYCLE, 'names spend by its window'), note: 'Planning reasoning runs in subscription-authenticated sessions through MCP; nothing here calls a paid API.' },
  { key: 'PS-CON-02', items: s(27), title: 'Opus for consequential reasoning; minimize subscription use where tools, calculations or a verified self-hosted worker suffice', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/services/planning/revisionForecast.ts', 'server/services/cheap/runpod.ts', PC], evidence: vt(CYCLE, 'keeps dependencies'), note: 'Calculations deterministic; research on the lane; reviews/revisions on Opus sessions (ACTION_WORK).' },
  { key: 'PS-CON-03', items: s(28), title: 'Do not assume a self-hosted worker or pod is operational', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/services/cheap/runpod.ts', POD], evidence: vt('tests/runpodLane.test.ts'), note: 'A slot is used only after the probe passes; the meter reports NOT_CONFIGURED otherwise.' },
  { key: 'PS-CON-04', items: s(29), title: 'No purchases, outreach, charging, accounts or paid provisioning', assessment: 'PROCESS', evidenceKind: 'DOCUMENTED', owner: [WR], evidence: WR, note: 'None performed.' },
  { key: 'PS-CON-05', items: s(30), title: 'Do not invent a spending allowance, target, deadline, quota, iteration count or threshold', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD, PC], evidence: vt(CYCLE, 'a starter plan'), note: 'An unstated target is refused; an unmeasured duration is UNKNOWN, not a default; no deadline invented.' },
  { key: 'PS-CON-06', items: s(31), title: 'A starter-plan request with no new target is supported directly; no $1 placeholder; no imported budgets', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD, SP, 'server/services/planning/revisionForecast.ts'], evidence: vt(CYCLE, 'starter'), note: 'ContractTerms.targetCents is null for a starter plan; qualification judges evidence and execution only.' },
  { key: 'PS-CON-07', items: s(32), title: 'The original $10,000 goal is kept separate; not this assignment’s target', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD], evidence: vt(CYCLE, 'starter'), note: 'Goal contracts are per goal; a $10,000 figure on a starter contract is refused.' },
  { key: 'PS-CON-08', items: s(33), title: 'Follow repository authorization and release policies; no unnecessary owner approvals', assessment: 'PROCESS', evidenceKind: 'DOCUMENTED', owner: ['CLAUDE.md', '.github/CANONICAL_BRANCH'], evidence: WR, note: 'Merged and released by the session (§28).' },
  // ------------------------------------------------------------------ MAP AND REUSE
  { key: 'PS-MAP-01', items: s(34, 35), title: 'Owner of objectives, constraints and permissions', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD, 'server/services/cash/authority.ts', 'server/services/goals/decide.ts'], evidence: vt(PATH_T, 'creates the goal from the raw objective'), note: 'GoalContract (verbatim words + source + terms), commercial authority rows.' },
  { key: 'PS-MAP-02', items: s(36), title: 'Owner of queues, leases, dependencies, continuation and recovery', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/repos/workQueue.ts', SP], evidence: vt('tests/workQueue.test.ts'), note: 'work_items with fenced leases (§19); continuation with dependencies.' },
  { key: 'PS-MAP-03', items: s(37), title: 'Owner of discovery, research and evidence storage', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/services/research/', 'server/repos/research.ts', 'server/repos/cashCardFacts.ts'], evidence: vt(PATH_T, 'raises the planner’s questions'), note: 'Evidence gate, research_claims, card facts.' },
  { key: 'PS-MAP-04', items: s(38), title: 'Owner of planning, quantitative inference and calculations', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/services/quant/', 'server/services/planning/revisionForecast.ts'], evidence: vt('tests/revisionForecast.test.ts'), note: '' },
  { key: 'PS-MAP-05', items: s(39), title: 'Owner of reviews, audits, improvement and repair', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, 'server/services/goals/committee.ts', 'server/services/improvement/loop.ts'], evidence: vt(CYCLE, 'independent review'), note: 'Blind review window and planning-defect detector added.' },
  { key: 'PS-MAP-06', items: s(40), title: 'Owner of evaluation, regression tests and completion checks', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['bench/planningReliability/', 'docs/COMPLETION-SPEC.md', '.claude/hooks/finish-job.mjs'], evidence: vt('tests/planningReliabilitySuite.test.ts'), note: '' },
  { key: 'PS-MAP-07', items: s(41), title: 'Owner of telemetry, reporting and resource management', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PM, 'server/domain/deadlinePlan.ts', 'server/services/cheap/gpuStatus.ts', 'server/services/operator/resources.ts'], evidence: vt(CYCLE, 'the completion forecast'), note: 'No planning-session meter existed; built on deadlinePlan and gpuStatus.' },
  { key: 'PS-MAP-08', items: s(42), title: 'Owner of the repository-capable Claude connection', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/mcp/', 'server/services/factory/'], evidence: vt('tests/engineeringPolicy.test.ts'), note: 'MCP connector + Factory (§27).' },
  { key: 'PS-MAP-09', items: s(43), title: 'Inspect preflight, duplicate-mechanism, objective restoration and completion controls before replacing them', assessment: 'PROCESS', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/domain/engineering.ts', '.claude/hooks/'], evidence: vt('tests/finishJob.test.ts'), note: 'Used, not replaced.' },
  { key: 'PS-MAP-10', items: s(44), title: 'Record per requirement: sufficient, needs extension, broken, or absent', assessment: 'PROCESS', evidenceKind: 'IMPLEMENTED_TESTED', owner: [`${DIR}/LEDGER.md`], evidence: vt(LEDGER_T, 'assessment'), note: '' },
  { key: 'PS-MAP-11', items: s(45), title: 'Smallest defensible changes; no parallel scheduler, database, evaluator or coordinator', assessment: 'PROCESS', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC, PM], evidence: vt(CYCLE), note: 'No table, migration, scheduler or queue added; the meter is a read over existing rows plus one event kind.' },
  // ------------------------------------------------------------------ REUSABLE COMPONENTS
  { key: 'PS-REUSE-01', items: s(46, 47), title: 'Prefect against actual gaps', assessment: 'SUFFICIENT', evidenceKind: 'DOCUMENTED', owner: ['server/repos/workQueue.ts', SP], evidence: WR, note: 'Not installed: the queue, leases, dependencies, retries and continuation already exist; a second scheduler is refused by rule 6.' },
  { key: 'PS-REUSE-02', items: s(48), title: 'promptfoo against actual gaps', assessment: 'SUFFICIENT', evidenceKind: 'DOCUMENTED', owner: ['bench/planningReliability/', 'server/services/cheap/modelBench.ts'], evidence: WR, note: 'Not installed: the reliability bench, hidden cases and the model bench are the evaluation and regression path.' },
  { key: 'PS-REUSE-03', items: s(49), title: 'SigNoz against actual gaps', assessment: 'SUFFICIENT', evidenceKind: 'DOCUMENTED', owner: [PM, 'server/services/cheap/gpuStatus.ts'], evidence: WR, note: 'Not installed: the gap was a planning meter over Brain’s own rows, not infrastructure tracing; a collector would add a service with no consumer.' },
  { key: 'PS-REUSE-04', items: s(50, 51), title: 'Candidates, not mandatory; reuse equivalents; no bespoke observability platform', assessment: 'PROCESS', evidenceKind: 'DOCUMENTED', owner: [WR], evidence: WR, note: '' },
  // ------------------------------------------------------------------ ONE AUTHORITATIVE PROJECT STATE
  { key: 'PS-STATE-01', items: s(52, 53, 54, 55, 56), title: 'Existing storage; preserve the request, sourced requirements, completion requirements', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, 'server/repos/register.ts'], evidence: vt(PATH_T, 'creates the goal from the raw objective'), note: 'PLANNING_CONTRACT keeps the words verbatim with their source.' },
  { key: 'PS-STATE-02', items: s(57, 58, 59, 60), title: 'Preserve evidence, calculations, assumptions, candidates, revisions, findings, repairs, tasks and history', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, 'server/repos/workQueue.ts'], evidence: vt(PATH_T, 'control 9'), note: 'Append-only planning events; queue rows.' },
  { key: 'PS-STATE-03', items: s(61), title: 'Every governing requirement traceable; model and reviewer suggestions never silently owner requirements', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD], evidence: vt(PATH_T, 'a reviewer’s condition is refused without its record'), note: 'Review conditions need a record or a missing prerequisite; contract terms need the owner’s words or an explanation.' },
  { key: 'PS-STATE-04', items: s(62), title: 'Assignments and results identify objective, task, plan and revision', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP], evidence: vt(PATH_T, 'dealt for review through the work queue'), note: 'Payloads carry goalId, revisionId, revisionDigest.' },
  { key: 'PS-STATE-05', items: s(63), title: 'Results apply to the revision examined; changes invalidate affected checks', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP], evidence: vt(PATH_T, 'a new quote before publication invalidates'), note: 'Reviews bind revision digests; finalize re-reads the evidence basis.' },
  // ------------------------------------------------------------------ COORDINATOR AND WORKFLOW
  { key: 'PS-COORD-01', items: s(64, 65, 66, 67, 68), title: 'Preserve the objective, prioritize consequential requirements, assign to existing workers, manage dependencies and concurrency', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD, SP, 'server/services/bins/'], evidence: vt(CONT_T), note: 'planningContinuationOf + bins; independent work proceeds beside a waiting review.' },
  { key: 'PS-COORD-02', items: s(69), title: 'Route findings into research, calculation, verification, redesign or engineering repair', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC, 'server/services/improvement/loop.ts'], evidence: vt(CYCLE, 'return paths'), note: '' },
  { key: 'PS-COORD-03', items: s(70, 71), title: 'Reconcile conflicting findings; reopen selection on a better arrangement or contradicting evidence', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP], evidence: vt(PATH_T, 'one reviewer cannot erase another'), note: 'Stale-on-changed-evidence and EVALUATE_ALTERNATIVE reopen selection.' },
  { key: 'PS-COORD-04', items: s(72), title: 'Detect stalled work, repeated ineffective repairs and idle capacity', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC, 'server/services/selfmodel/originate.ts'], evidence: vt(CYCLE, 'ineffective repair'), note: 'Ineffective repairs per mechanism added; idle capacity is §98’s detector.' },
  { key: 'PS-COORD-05', items: s(73), title: 'Resume interrupted work without losing history', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP], evidence: vt(PATH_T, 'control 9'), note: '' },
  { key: 'PS-COORD-06', items: s(74), title: 'Distinguish completed tasks from the requested outcome', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, PC], evidence: vt(CYCLE, 'completed tasks with an unresolved delivery dependency'), note: '' },
  { key: 'PS-COORD-07', items: s(75, 76), title: 'Continuation operational in the workflow; every unresolved item has a next action, a blocker or a reason', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, 'server/services/goals/plan.ts'], evidence: vt(CONT_T), note: '' },
  // ------------------------------------------------------------------ PLANNING AND RESEARCH
  { key: 'PS-PLAN-01', items: s(77, 78), title: 'Brain and Opus plan together through the workflow; no plan written from general knowledge', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP], evidence: vt(PATH_T, 'admits the session route'), note: 'Routes through Brain’s parser, Brain’s planner run, checks against records.' },
  { key: 'PS-PLAN-02', items: s(79, 80, 81, 82), title: 'Materially different candidates; causal route buyer → offer → acquisition → payment → fulfillment → retained money; complete costs and obligations', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD, 'server/services/goals/pathways.ts'], evidence: vt('tests/sessionPlanningChecks.test.ts'), note: 'CHAIN_LINKS and cashTrace.' },
  { key: 'PS-PLAN-03', items: s(83, 84, 85, 86, 87, 88), title: 'Preserve sources; distinguish facts, calculations, estimates, assumptions and unknowns', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD], evidence: vt(PATH_T, 'control 2'), note: 'Quantity status EVIDENCED/ESTIMATE/ASSUMED/UNKNOWN.' },
  { key: 'PS-PLAN-04', items: s(89, 90), title: 'Evidence must fit offer, audience, channel and conditions; research consequential gaps; reuse settled evidence', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD, 'server/services/goals/committee.ts'], evidence: vt(PATH_T, 'control 3'), note: '' },
  { key: 'PS-PLAN-05', items: s(91), title: 'Unknown inputs never become favorable assumptions', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD], evidence: vt(PATH_T, 'control 2'), note: 'Invariant 39.' },
  // ------------------------------------------------------------------ REVIEWERS, IMPROVERS, VERIFICATION
  { key: 'PS-REV-01', items: s(92, 93, 95), title: 'Independent reviewers and verification tools with distinct responsibilities', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, 'server/services/goals/committee.ts', 'server/services/planning/revisionForecast.ts'], evidence: vt('tests/investmentCommittee.test.ts'), note: 'PLAN_REVIEW, six committee roles, deterministic recomputation.' },
  { key: 'PS-REV-02', items: s(94), title: 'Improvers seek better arrangements, economics, lower effort, combinations, reusable assets', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD, 'server/services/goals/portfolio.ts'], evidence: vt(CONT_T, 'unevaluated promising opening'), note: 'EVALUATE_OPENING / EVALUATE_ALTERNATIVE and the portfolio combiner.' },
  { key: 'PS-REV-03', items: s(96), title: 'Reviewers produce initial findings independently before seeing each other’s', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/domain/planReady.ts', SP, 'server/mcp/planningTools.ts'], evidence: vt(CYCLE, 'second reviewer holding the review'), note: 'Blind window: reviewsVisibleTo + blindReviewOf on state and context reads.' },
  { key: 'PS-REV-04', items: s(97, 98), title: 'Material objections cite claim, evidence and resolution; unsupported demands never bind', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD], evidence: vt(PATH_T, 'a reviewer’s condition is refused without its record'), note: 'conditionProblems.' },
  { key: 'PS-REV-05', items: s(99), title: 'Improvement proposals carry evidence, added costs and obligations, and consequences', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD], evidence: vt('tests/sessionPlanningChecks.test.ts'), note: 'An alternative enters only as a revision that passes every check.' },
  { key: 'PS-REV-06', items: s(100), title: 'Review during selection and model construction as well as final verification', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, 'server/services/goals/committee.ts'], evidence: vt('tests/investmentCommittee.test.ts'), note: 'Checks at every submit; committee on every reading.' },
  // ------------------------------------------------------------------ REPAIR AND REPLANNING
  { key: 'PS-REP-01', items: s(101, 102, 103, 104, 105, 106), title: 'Explicit return paths for evidence, calculation, candidate, delivery and plan defects', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC], evidence: vt(CYCLE, 'routes the six paths'), note: '' },
  { key: 'PS-REP-02', items: s(107, 108), title: 'Recurring Brain defect → engineering repair and regression; arrangement work apart from system repair', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['server/domain/improvement.ts', 'server/services/improvement/scoreboard.ts', 'server/services/improvement/loop.ts'], evidence: vt(CYCLE, 'hands a Brain defect'), note: 'planningDefectWeaknesses + PLANNING_BRAIN_DEFECT_RATE measured before and after by §87.' },
  { key: 'PS-REP-03', items: s(109, 110), title: 'Preserve valid work, recheck locally; track ineffective strategies; a retry is not a repair', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC, SPD], evidence: vt(CYCLE, 'ineffective repair'), note: 'EXHAUSTED on unchanged inputs (continuation) + ineffectiveRepairs per mechanism.' },
  { key: 'PS-REP-04', items: s(111), title: 'No manufactured certainty; a bounded experiment where validation is missing', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD], evidence: vt(PATH_T, 'owner requirement 2026-11-28'), note: 'CONDITIONAL with a decisive validation; experiments published as not qualifying.' },
  // ------------------------------------------------------------------ LEARNING
  { key: 'PS-LEARN-01', items: s(112, 113, 114), title: 'Capture each plan’s production history; examine the whole process per run', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, PM], evidence: vt(CYCLE, 'findings are routed and reported'), note: 'Planning events + the report’s findings over every revision.' },
  { key: 'PS-LEARN-02', items: s(115), title: 'Controlled variations, labelled synthetic, never market evidence', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['bench/planningReliability/', 'tests/fixtures/rehearsal.ts'], evidence: vt('tests/planMetamorphic.test.ts'), note: '§125 rehearsal world is synthetic and labelled.' },
  { key: 'PS-LEARN-03', items: s(116), title: 'Group failures by mechanism and repair shared causes', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC, 'server/services/improvement/scoreboard.ts'], evidence: vt(CYCLE, 'groups failures by mechanism'), note: '' },
  { key: 'PS-LEARN-04', items: s(117, 118), title: 'Retain reproducing cases; test transfer to unfamiliar requests with held-out cases; measure transferable improvement', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['bench/planningReliability/', 'server/services/evolution/experiments.ts'], evidence: vt('tests/planTransfer.test.ts'), note: 'Hidden cases (brain_operator_add_hidden_case) graded by verdict only.' },
  { key: 'PS-LEARN-05', items: s(119, 120, 121, 122, 123), title: 'Lifecycle coverage near, next, farther; mechanisms that change with scale', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD, 'server/services/goals/committee.ts'], evidence: vt('tests/sessionPlanningChecks.test.ts'), note: 'Chain links (immediate); recurring obligations, cash timing, capacity (next) in cashTrace and execution capacity. Farther-out scale mechanisms are covered only where a plan names them.' },
  // ------------------------------------------------------------------ METERS
  { key: 'PS-METER-01', items: s(124, 125, 126, 127, 128, 129), title: 'Instrument stages: active, queue/external wait, retries/repair, loop', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC, PM], evidence: vt(CYCLE, 'timing, attempts and spend windows'), note: '' },
  { key: 'PS-METER-02', items: s(130, 131, 132, 133), title: 'Progress: satisfied with evidence, remaining with dependencies, blockers and discovered work', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC], evidence: vt(CYCLE, 'timing, attempts and spend windows'), note: '' },
  { key: 'PS-METER-03', items: s(134), title: 'Current-plan readiness apart from general planning reliability', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC], evidence: vt(CYCLE, 'three separate states'), note: '' },
  { key: 'PS-METER-04', items: s(135, 136, 137, 138, 139, 140), title: 'Resources, limits, actual charges, subscription, estimated usage apart; no double count', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC, PM], evidence: vt(CYCLE, 'names spend by its window'), note: '' },
  // ------------------------------------------------------------------ FORECAST
  { key: 'PS-FC-01', items: s(141, 142, 143), title: 'Forecast from dependencies, remaining work, durations, rework, limits; deadline apart; basis, uncertainty, bottleneck; learn from actuals', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC, PM, 'server/domain/deadlinePlan.ts'], evidence: vt(CYCLE, 'keeps dependencies'), note: 'Recorded PLANNING_FORECAST events; bias corrected from ≥3 finished goals.' },
  { key: 'PS-FC-02', items: s(144, 145, 146), title: 'Resource-change report; compute-accelerated vs subscription, external, sequential', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC], evidence: vt(CYCLE, 'keeps dependencies'), note: '' },
  { key: 'PS-FC-03', items: s(147), title: 'No invented scaling factor; name the smallest calibration', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC], evidence: vt(CYCLE, 'missing performance data'), note: '' },
  { key: 'PS-FC-04', items: s(148), title: 'No paid resource change outside owner authority', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [POD], evidence: vt('tests/runpodContinuous.test.ts'), note: 'The meter only reports; rateRefusal binds the pod.' },
  // ------------------------------------------------------------------ VISIBILITY
  { key: 'PS-VIS-01', items: s(149, 150, 151), title: 'Records connected objective → task → evidence → decision → revision → finding → repair → outcome; directly queryable', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PM, 'server/mcp/planningTools.ts'], evidence: vt(CYCLE, 'findings are routed and reported'), note: 'brain_planning_report keyed by goal; findings by revision.' },
  { key: 'PS-VIS-02', items: s(152, 153, 154, 155, 156, 157, 158, 159, 160), title: 'Reports: running/waiting/blocked/complete; causes; remaining; repairs; recurring; time and money; finish basis; compute what-if', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC, PM], evidence: vt(CYCLE, 'the completion forecast'), note: '' },
  { key: 'PS-VIS-03', items: s(161, 162), title: 'Every figure sourced and labelled; structured history, not prose', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC], evidence: vt(CYCLE, 'timing, attempts and spend windows'), note: '' },
  // ------------------------------------------------------------------ ACCEPTANCE
  { key: 'PS-ACC-01', items: s(163, 164), title: 'Connect the workflow before expanding tests; focused checks per engineering policy', assessment: 'PROCESS', evidenceKind: 'DOCUMENTED', owner: [WR], evidence: WR, note: 'typecheck + test:impacted; the full gate once in CI on the merged SHA.' },
  { key: 'PS-ACC-02', items: s(165, 166, 167, 168), title: 'Demonstrate: request preserved, candidates compared, evidence and calculations in decisions', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP], evidence: vt(PATH_T, 'control 1'), note: '' },
  { key: 'PS-ACC-03', items: s(169, 170), title: 'Demonstrate: independent review and improvement; a consequential finding routed into corrective work', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, PC], evidence: vt(CYCLE, 'second reviewer holding the review'), note: '' },
  { key: 'PS-ACC-04', items: s(171, 172), title: 'Demonstrate: revision invalidates affected checks; recheck and justified readiness', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP], evidence: vt(PATH_T, 'control 7'), note: '' },
  { key: 'PS-ACC-05', items: s(173), title: 'Demonstrate: interruption recovery', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP], evidence: vt(PATH_T, 'control 9'), note: '' },
  { key: 'PS-ACC-06', items: s(174), title: 'Demonstrate: traceable timing, progress, resource and outcome reports', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PM], evidence: vt(CYCLE, 'findings are routed and reported'), note: '' },
  { key: 'PS-ACC-07', items: s(175), title: 'Demonstrate: a repair retained and transferred to an unfamiliar request', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: ['bench/planningReliability/'], evidence: vt('tests/planTransfer.test.ts'), note: '' },
  { key: 'PS-ACC-08', items: s(176, 177, 178), title: 'Handles: no numerical target; historical constraints that do not govern', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD, SP], evidence: vt(CYCLE, 'starter'), note: '' },
  { key: 'PS-ACC-09', items: s(179), title: 'Handles: unsupported reviewer requirements', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SPD], evidence: vt(PATH_T, 'a reviewer’s condition is refused without its record'), note: '' },
  { key: 'PS-ACC-10', items: s(180), title: 'Handles: completed tasks with an unresolved delivery dependency', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC], evidence: vt(CYCLE, 'completed tasks with an unresolved delivery dependency'), note: '' },
  { key: 'PS-ACC-11', items: s(181), title: 'Handles: evidence that overturns the preferred candidate', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP], evidence: vt(PATH_T, 'goes stale when the owner’s objective or a weighed opening’s record changes'), note: '' },
  { key: 'PS-ACC-12', items: s(182), title: 'Handles: unavailable workers and stalled work', assessment: 'SUFFICIENT', evidenceKind: 'IMPLEMENTED_TESTED', owner: [SP, 'server/repos/workQueue.ts'], evidence: vt(PATH_T, 'a reviewer that dies loses its review'), note: '' },
  { key: 'PS-ACC-13', items: s(183), title: 'Handles: missing performance data for an ETA or compute comparison', assessment: 'EXTENDED', evidenceKind: 'IMPLEMENTED_TESTED', owner: [PC], evidence: vt(CYCLE, 'missing performance data'), note: '' },
  { key: 'PS-ACC-14', items: s(184, 185), title: 'No completion on installs, instructions, registered tests or a review pass alone; a requirement-by-requirement completion record', assessment: 'PROCESS', evidenceKind: 'IMPLEMENTED_TESTED', owner: [`${DIR}/LEDGER.md`, '.claude/hooks/finish-job.mjs'], evidence: vt(LEDGER_T), note: '' },
  { key: 'PS-ACC-15', items: s(186, 187, 188), title: 'Continue all authorized work; ask only for owner-only needs; final report contents; begin by preserving and mapping', assessment: 'PROCESS', evidenceKind: 'DOCUMENTED', owner: [WR], evidence: WR, note: '' },
];

export type LedgerRequirement = ProgramRequirement & { assessment: Assessment; evidenceKind: EvidenceKind; evidence: string; note: string; lines: string };
export type LedgerMap = Omit<RequirementMap, 'requirements'> & { requirements: LedgerRequirement[] };

export function buildMap(items: SourceItem[]): LedgerMap {
  const byId = new Map(items.map((i) => [i.id, i]));
  return {
    requirements: ENTRIES.map((e) => {
      const cited = e.items.map((id) => byId.get(id)).filter((x): x is SourceItem => !!x);
      const lines = cited.length ? `L${Math.min(...cited.map((c) => c.lineStart))}-L${Math.max(...cited.map((c) => c.lineEnd))}` : '';
      return {
        key: e.key,
        kind: 'CAPABILITY' as const,
        title: e.title,
        subsystem: e.key.split('-')[1]!.toLowerCase(),
        source: e.items,
        quote: null,
        behavior: e.title,
        inputs: [],
        outputs: [],
        constraints: ['Extend the existing owner; no parallel scheduler, database, evaluator or coordinator (assignment, FIRST: MAP AND REUSE).'],
        dependsOn: [],
        interactsWith: [],
        existing: { paths: e.owner, evidence: `${e.assessment} (${e.evidenceKind}): ${e.evidence}${e.note ? ` — ${e.note}` : ''}` },
        missingWork: '',
        paths: [],
        verification: [{ kind: 'PROBE' as const, probe: `ps.${e.key.toLowerCase()}`, statement: e.evidence }],
        ambiguities: e.items.flatMap((id) => (byId.get(id)?.ambiguityMarkers ?? []).length
          ? [{ item: id, question: `The source says ${byId.get(id)!.ambiguityMarkers.map((m) => `"${m}"`).join(', ')}.`, interpretation: 'Brain judges fitness per case from evidence and records the judgment; no fixed rule is implied, and an example is never a whitelist.' }]
          : []),
        assessment: e.assessment,
        evidenceKind: e.evidenceKind,
        evidence: e.evidence,
        note: e.note,
        lines,
      };
    }),
    context: [],
  };
}

export function ledgerMarkdown(source: string, map: ReturnType<typeof buildMap>): string {
  const rows = map.requirements.map((r) => `| ${r.key} | [${r.source.join(', ')}](release-01.md#${r.lines}) | ${r.title} | **${r.assessment}** | ${r.evidenceKind} | ${r.existing!.paths.map((p) => `\`${p}\``).join('<br>')} | \`${r.evidence.replace(/\|/g, '\\|')}\` | ${r.note.replace(/\|/g, '\\|')} |`);
  const count = (a: string) => map.requirements.filter((r) => r.assessment === a).length;
  return [
    '# Planning-system assignment — requirements ledger',
    '',
    `Generated by \`npx tsx scripts/program-map-planning-system.ts --write\` from \`release-01.md\` (sha256 \`${sha256(source)}\`). Do not edit by hand: change the generator's table and regenerate; \`tests/planningSystemLedger.test.ts\` refuses drift and any source item no requirement cites.`,
    '',
    '**Assessment** — SUFFICIENT: the existing owner already meets it (cited evidence). EXTENDED: this change extended the existing owner. PREPARED: made ready; a live run needs authority this assignment does not grant. PROCESS: an obligation on the session’s own conduct.',
    '',
    '**Evidence kind** — IMPLEMENTED_TESTED: code with a runnable test. DOCUMENTED: a written record only. DEMONSTRATED_RUN: an actual production run showed it. NOT_DEMONSTRATED: implemented or prepared, never run for real.',
    '',
    `Totals: ${map.requirements.length} requirements over ${new Set(map.requirements.flatMap((r) => r.source)).size} source items — SUFFICIENT ${count('SUFFICIENT')}, EXTENDED ${count('EXTENDED')}, PREPARED ${count('PREPARED')}, PROCESS ${count('PROCESS')}.`,
    '',
    '| key | source | requirement | assessment | evidence kind | owner | evidence | note |',
    '|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}

function main(): void {
  const source = fs.readFileSync(SOURCE, 'utf8');
  const items = extractSourceItems(source);
  const uncovered = uncoveredLines(source, items);
  const map = buildMap(items);
  const v = validateRequirementMap(items, map);
  const omitted = items.filter((i) => !map.requirements.some((r) => r.source.includes(i.id))).map((i) => i.id);
  console.log(JSON.stringify({ items: items.length, normative: items.filter((i) => i.normative).length, requirements: map.requirements.length, uncoveredLines: uncovered, omittedItems: omitted, ok: v.ok, errors: v.errors.slice(0, 20) }, null, 2));
  if (process.argv.includes('--write')) {
    fs.writeFileSync(path.join(DIR, 'release-01.map.json'), `${JSON.stringify({ source: { path: SOURCE, sha256: sha256(source) }, ...map }, null, 1)}\n`);
    fs.writeFileSync(path.join(DIR, 'LEDGER.md'), ledgerMarkdown(source, map));
  }
  if (!v.ok || omitted.length || uncovered.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`) main();
