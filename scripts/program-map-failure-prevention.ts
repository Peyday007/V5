/**
 * The failure-prevention assignment's requirements ledger (owner's assignment, 2026-12-01: "Implement one shared,
 * permanent failure-prevention and recovery mechanism in Peyday007/V5, integrated into BOTH the planning cycle and the
 * research cycle"). Same shape and gate as the planning- and research-system ledgers.
 *
 * Reads the verbatim source (`objectives/programs/failure-prevention/release-01.md`) with Factory's own extractor
 * (`program/spec.ts`, §96), assigns every source item to exactly one requirement with a stable key, and records for
 * each: the existing owner, whether that owner was SUFFICIENT, EXTENDED here, PREPARED, or a PROCESS obligation; the
 * evidence; and whether it is implemented-and-tested code, a document, or a demonstrated production run. The map is
 * judged by `validateRequirementMap`, so an omission fails the generator and `tests/failurePreventionLedger.test.ts`.
 *
 * Usage: npx tsx scripts/program-map-failure-prevention.ts [--write]
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractSourceItems, sha256, uncoveredLines } from '../server/services/factory/program/spec.ts';
import { validateRequirementMap } from '../server/services/factory/program/map.ts';
import type { ProgramRequirement, RequirementMap, SourceItem } from '../server/domain/factoryProgram.ts';

export const DIR = 'objectives/programs/failure-prevention';
export const SOURCE = `${DIR}/release-01.md`;

export type Assessment = 'SUFFICIENT' | 'EXTENDED' | 'PREPARED' | 'PROCESS';
export type EvidenceKind = 'IMPLEMENTED_TESTED' | 'DOCUMENTED' | 'DEMONSTRATED_RUN' | 'NOT_DEMONSTRATED';

interface Entry {
  key: string;
  items: string[];
  title: string;
  assessment: Assessment;
  evidenceKind: EvidenceKind;
  owner: string[];
  evidence: string;
  note: string;
}

const UNIT = 'tests/failureMemory.test.ts';
const JOURNEY = 'tests/failureMemoryJourney.test.ts';
const LEDGER_T = 'tests/failurePreventionLedger.test.ts';
const FM = 'server/domain/failureMemory.ts';
const REPO = 'server/repos/failureMemory.ts';
const GUARD = 'server/services/failureMemory/guard.ts';
const CYC = 'server/services/failureMemory/cycles.ts';
const MIG = 'server/db/migrations/166_failure_memory.sql';
const ENG = 'server/domain/engineering.ts';
const ENGT = 'server/mcp/engineeringTools.ts';
const PLAN = 'server/services/planning/sessionPlanning.ts';
const METER = 'server/services/planning/planningMeter.ts';
const OPS = 'server/services/research/researchOperation.ts';
const ANS = 'server/services/cash/answers.ts';
const LOOP = 'server/services/improvement/loop.ts';
const IMP = 'server/domain/improvement.ts';
const TICK = 'server/services/goals/plan.ts';
const WR = `${DIR}/WORK-RECORD.md`;
const vt = (file: string, name?: string) => `npx vitest run ${file}${name ? ` -t "${name}"` : ''}`;

const s = (...n: number[]) => n.map((x) => `S-${String(x).padStart(4, '0')}`);
const range = (a: number, b: number) => s(...Array.from({ length: b - a + 1 }, (_, i) => a + i));

const IMPL = 'IMPLEMENTED_TESTED' as const;
const E = (key: string, items: string[], title: string, assessment: Assessment, evidenceKind: EvidenceKind, owner: string[], evidence: string, note = ''): Entry => ({ key, items, title, assessment, evidenceKind, owner, evidence, note });

export const ENTRIES: Entry[] = [
  // ------------------------------------------------------------------ outcome
  E('FP-SCOPE-01', s(1, 4), 'One shared, permanent failure-prevention and recovery mechanism, integrated into both the planning and the research cycle in this assignment — no standalone module', 'EXTENDED', IMPL, [FM, GUARD, CYC, PLAN, OPS], vt(JOURNEY), 'One catalog + one table + one guard; called from the planning and research entry points listed in cycles.ts.'),
  E('FP-OUT-01', s(2), 'Prevent established mechanisms where detectable; detect emerging failures; investigate, repair, verify, resume and retain the lesson', 'EXTENDED', IMPL, [FM, GUARD, LOOP], vt(JOURNEY, 'the repair is delivered, the goal resumes')),
  E('FP-OUT-02', s(3), 'The owner does not notice faults, write repair prompts, advance stages or shuttle information', 'EXTENDED', IMPL, [GUARD, LOOP, TICK], vt(JOURNEY, 'an unseen producer/consumer break'), 'Detection → investigation → improvement candidate → resume, with no person in the path.'),
  // ------------------------------------------------------------------ preserve and ground
  E('FP-PRES-01', s(5), 'Read the instructions and policies; preserve the assignment in the objective/work-record structure with coverage, references, unresolved items and evidence', 'PROCESS', IMPL, [SOURCE, `${DIR}/LEDGER.md`, WR], vt(LEDGER_T)),
  E('FP-PRES-02', s(6), 'Inspect canonical code and actual callers; historical incidents are seed evidence; reuse verified repairs and tests', 'PROCESS', IMPL, [FM, WR], vt(UNIT, 'keeps observation, hypothesis'), 'Each mechanism links its existing repair revision and regression tests; every linked test file is checked to exist.'),
  E('FP-PRES-03', s(7), 'Concise root instructions; detailed records outside; resume from the preserved assignment', 'PROCESS', IMPL, ['CLAUDE.md', WR, '.claude/hooks/restore-objective.mjs'], vt('tests/claudeMdBudget.test.ts'), 'One pointer added to CLAUDE.md item 11.'),
  E('FP-PRES-04', s(8), 'No new revenue target, deadline, budget or financial threshold; goal constraints and permissions kept separate', 'PROCESS', IMPL, [FM], vt(UNIT, 'carries no goal'), 'The catalog holds no goal field; goal scope exists only on run-time rows.'),
  // ------------------------------------------------------------------ reuse existing owners
  E('FP-REUSE-01', s(9, 10, 11, 12), 'Inspect and extend incidents.ts, repos/engineering.ts, domain/engineering.ts and its preflight/evidence tools', 'EXTENDED', IMPL, [ENG, ENGT, 'scripts/engineering.ts', 'server/services/infra/incidents.ts'], vt(UNIT, 'shows the mechanisms a change touches'), 'Preflight, MCP preflight and the Factory envelope carry knownFailures; the CLI gains `failures`. incidents.ts stays the infra-outage owner (M-DB-CONTENTION links it); engineering_evidence stays per-property proof — neither holds a failure mechanism, so failure_events was added (see decisions).'),
  E('FP-REUSE-02', s(13), 'Inspect server/services/memory/*', 'PROCESS', 'DOCUMENTED', [WR], WR, 'Assessed: the owner’s conversation-history memory (§historical memory), scoped to one person, not a technical failure record; not reused, not duplicated.'),
  E('FP-REUSE-03', s(14, 15, 16), 'Extend improvement.ts, loop.ts, scoreboard.ts and planningCycle.ts', 'EXTENDED', IMPL, [LOOP, IMP, FM], vt(UNIT, 'a confirmed broken-software blocker'), 'failureMemoryWeaknesses beside the statistical detectors; planningCycle routing unchanged (its BRAIN_DEFECT path is kept).'),
  E('FP-REUSE-04', s(17), 'Planning/research continuation, evidence acceptance and completion paths', 'EXTENDED', IMPL, [PLAN, OPS, ANS, METER], vt(JOURNEY)),
  E('FP-REUSE-05', s(18), 'Existing queue, leases, engineering workers, regression benches and release controls', 'SUFFICIENT', IMPL, [LOOP, 'server/repos/workQueue.ts', 'scripts/release-wait.ts'], vt(JOURNEY, 'the repair is delivered, the goal resumes'), 'Repairs go through the improvement loop → Factory; no new queue or worker.'),
  E('FP-SHARED-01', s(19), 'One shared failure memory with goal-scoped application; a general lesson protects both cycles; one goal’s terms never another’s', 'EXTENDED', IMPL, [FM, CYC], vt(JOURNEY, 'the same lesson protects the research cycle')),
  E('FP-SHARED-02', s(20), 'No duplicate database, scheduler, coordinator or observability platform; add only missing structure', 'PROCESS', IMPL, [MIG, WR], vt(UNIT, 'each run-time check is called'), 'One table in the existing database; no scheduler (checks run inside existing ticks and calls).'),
  // ------------------------------------------------------------------ external repositories, constraints
  E('FP-REPO-01', range(21, 25), 'Assess temporal/dbos, inspect_ai, Prefect, promptfoo, SigNoz against an actual unmet requirement; use the cheapest adequate existing component', 'PROCESS', 'DOCUMENTED', [WR], WR, 'None adopted: no durable-execution gap was demonstrated (leases, continuation and append-only rows already resume), and the existing benches/tests cover evaluation.'),
  E('FP-CON-01', s(26), 'Preserve subscription Claude access and RunPod paths; no paid model API; lookup and checks need no model call or GPU', 'SUFFICIENT', IMPL, [FM], vt(UNIT, 'similar words with nothing structural'), 'Matching and checks are deterministic code; no model call in the module.'),
  E('FP-CON-02', s(27), 'No new purchases, accounts, customer contact or compute spending; apply existing authority', 'PROCESS', 'DOCUMENTED', [WR], WR, 'None performed.'),
  // ------------------------------------------------------------------ permanent record
  E('FP-REC-01', s(28, 29), 'Durable records in existing storage: stable mechanism IDs and individual observations', 'EXTENDED', IMPL, [FM, REPO, MIG], vt(UNIT, 'keeps all thirty observations')),
  E('FP-REC-02', s(30, 31), 'Boundary, capability, operation, signatures; original evidence and provenance', 'EXTENDED', IMPL, [FM], vt(UNIT, 'keeps all thirty observations')),
  E('FP-REC-03', s(32, 33), 'Confirmed/suspected/unknown cause; applicable code, configuration, environment and goal scope', 'EXTENDED', IMPL, [FM, REPO], vt(UNIT, 'keeps observation, hypothesis')),
  E('FP-REC-04', s(34, 35), 'Invariant; prevention/detection check and responsible component', 'EXTENDED', IMPL, [FM], vt(UNIT, 'each run-time check is called')),
  E('FP-REC-05', s(36, 37), 'Reproduction, regression and changed-context tests; repair revision and verification evidence', 'EXTENDED', IMPL, [FM, GUARD], vt(UNIT, 'keeps observation, hypothesis')),
  E('FP-REC-06', s(38, 39), 'Recurrence history, status, owner intervention; conditions for invalidation, reconsideration or reopening', 'EXTENDED', IMPL, [FM, GUARD, REPO], vt(JOURNEY, 'the repair is delivered, the goal resumes'), 'REPAIRED/VERIFIED/REOPENED rows; every mechanism names reopenWhen.'),
  E('FP-REC-07', s(40), 'Observations, hypotheses, confirmed causes, repairs and demonstrated prevention distinct; contradictory evidence kept', 'EXTENDED', IMPL, [FM, MIG], vt(UNIT, 'keeps observation, hypothesis'), 'Append-only rows (invariant 17).'),
  E('FP-MATCH-01', s(41), 'Matching by operation, resource, configuration, failure code, lineage and evidence — not text similarity', 'EXTENDED', IMPL, [FM], vt(UNIT, 'similar words with nothing structural')),
  E('FP-MATCH-02', s(42), 'Model-assisted matching only as a suggestion; never certifies a cause', 'EXTENDED', IMPL, [FM], vt(UNIT, 'similar words with nothing structural'), 'certified only when code and operation both match a CONFIRMED mechanism; no model call used.'),
  E('FP-MATCH-03', s(43), 'Retrieve applicable lessons at the relevant decision; never load all history or run every regression', 'EXTENDED', IMPL, [FM, GUARD], vt(UNIT, 'retrieves the lessons for one decision')),
  // ------------------------------------------------------------------ proactive prevention
  E('FP-PREV-01', s(44, 45), 'Engineering preflight: related incidents, existing fixes, affected paths, relevant regression evidence', 'EXTENDED', IMPL, [ENG, ENGT, GUARD], vt(UNIT, 'shows the mechanisms a change touches')),
  E('FP-PREV-02', s(46), 'Assignment/preparation: capabilities, permissions, environment, compatible configuration, dependencies', 'EXTENDED', IMPL, [CYC, PLAN, OPS], vt(JOURNEY, 'sets up a goal through the planning path'), 'CONTRACT_TERMS_SOURCED in both cycles; authority at preflight; recipe/hardware and pod identity stay test guards (TEST_GUARDED).'),
  E('FP-PREV-03', s(47), 'Result acceptance: what evidence establishes, source applicability, uncertain effects', 'EXTENDED', IMPL, [CYC, ANS, PLAN], vt(JOURNEY, 'a valid answer is allowed')),
  E('FP-PREV-04', s(48), 'Progress monitoring: accepted output, unresolved decisive requirements, unavailable workers, ineffective repeated approaches', 'EXTENDED', IMPL, [CYC, PLAN, OPS, METER], vt(UNIT, 'terms, routes, dependencies')),
  E('FP-PREV-05', s(49), 'Completion/release: original outcome, actual evidence consumption, integrated verification', 'EXTENDED', IMPL, [CYC, PLAN, OPS], vt(JOURNEY, 'a restart preserves the goal')),
  E('FP-PREV-06', s(50), 'Deterministic invariants enforced in code; judgment grounded and independently checked; no memo-only lessons', 'EXTENDED', IMPL, [FM, CYC], vt(UNIT, 'each run-time check is called')),
  E('FP-PREV-07', s(51), 'Detect before owner-facing: incompatible configuration, stale identity, lost handoffs, unsourced constraints, impossible transitions, stalled work, misleading readiness', 'EXTENDED', IMPL, [CYC, FM], vt(UNIT, 'terms, routes, dependencies')),
  // ------------------------------------------------------------------ reactive recovery
  E('FP-REACT-01', s(52), 'An unfamiliar failure initiates investigation with no historical match', 'EXTENDED', IMPL, [GUARD, OPS, TICK], vt(JOURNEY, 'an unfamiliar failure in a research pass')),
  E('FP-REACT-02', range(53, 59), 'Preserve the goal and useful work; distinguish transient, capability/configuration, broken software/handoff, invalid evidence, negative findings, missing information/owner authority', 'EXTENDED', IMPL, [FM, GUARD], vt(UNIT, 'classifies the six kinds')),
  E('FP-REACT-03', s(60), 'Research missing diagnostics; trace the first blocked transition; smallest defensible repair, reroute or redesign', 'EXTENDED', IMPL, [FM, GUARD], vt(UNIT, 'classifies the six kinds'), 'firstBlockedTransition and a route per class.'),
  E('FP-REACT-04', s(61), 'Existing engineering workers repair; verify the failed journey and regressions; resume the goal; unaffected work continues', 'EXTENDED', IMPL, [LOOP, GUARD], vt(JOURNEY, 'the repair is delivered, the goal resumes')),
  E('FP-REACT-05', s(62), 'No unchanged retries, masked outages, fabricated evidence, suppressed findings or loosened criteria', 'EXTENDED', IMPL, [FM, GUARD], vt(UNIT, 'never repeats an unchanged input')),
  E('FP-REACT-06', s(63), 'Unanswered research is not a defect; MISSING/ADVERSE_EVIDENCE never conceals a broken connection', 'EXTENDED', IMPL, [FM, CYC, PLAN], vt(JOURNEY, 'unanswerable research remains honestly unresolved')),
  E('FP-REACT-07', s(64), 'A confirmed current-goal blocker is actionable without recurrence on three goals; thresholds kept for prioritization', 'EXTENDED', IMPL, [FM, LOOP, IMP], vt(UNIT, 'a confirmed broken-software blocker')),
  E('FP-REACT-08', s(65), 'A repair strategy without progress is reassessed; no unbounded retry or self-editing loop', 'EXTENDED', IMPL, [FM, LOOP], vt(UNIT, 'never repeats an unchanged input'), 'MAX_SAME_INPUT_ATTEMPTS → REASSESS_STRATEGY; the loop’s MAX_ATTEMPTS and method-inadequacy judgment bound repairs.'),
  E('FP-REACT-09', s(66), 'Surface a genuine owner-only blocker only after authorized remedies; name it exactly; continue independent work', 'EXTENDED', IMPL, [FM], vt(UNIT, 'classifies the six kinds')),
  // ------------------------------------------------------------------ learn and generalise
  E('FP-LEARN-01', s(67), 'After a repair, link it to mechanism, check, test and affected paths', 'EXTENDED', IMPL, [GUARD, FM], vt(JOURNEY, 'the repair is delivered, the goal resumes')),
  E('FP-LEARN-02', s(68), 'Verify a changed-context case and a valid case that must not be blocked; reuse evidence; retain across sessions and goals', 'EXTENDED', IMPL, [FM], vt(JOURNEY, 'a valid answer is allowed')),
  E('FP-LEARN-03', s(69), 'No permanent blacklist after one failure; scoped lessons with reopening conditions', 'EXTENDED', IMPL, [FM], vt(UNIT, 'keeps observation, hypothesis')),
  E('FP-LEARN-04', s(70), 'Track whether a check is invoked and a repair reaches its consumer; a rule with no reader is a defect', 'EXTENDED', IMPL, [FM, REPO], vt(UNIT, 'each run-time check is called'), 'Integration audit test + neverInvoked in the report.'),
  // ------------------------------------------------------------------ seed catalog and evidence
  E('FP-SEED-01', s(71, 72, 73), 'Seed eight families and thirty observations at their evidence level; cascades not counted as independent', 'EXTENDED', IMPL, [FM], vt(UNIT, 'keeps all thirty observations')),
  E('FP-SEED-02', range(74, 81), 'Primary sources: incident documents, both work records, PR #1424/#1432, planningCycle.ts history', 'PROCESS', IMPL, [FM, WR], vt(UNIT, 'keeps all thirty observations'), 'Each observation cites its source; the three incident documents are checked to exist.'),
  E('FP-SEED-03', s(82), 'Reconcile the 5db905c snapshot against current code', 'PROCESS', 'DOCUMENTED', [WR], WR, 'Branch based on ed0557f (canonical, after 5db905c); reconciliation in the work record.'),
  E('FP-SEED-04', s(83), 'R18–R21 are owner reports, R29 needs diagnosis; historical documents are not live state', 'EXTENDED', IMPL, [FM], vt(UNIT, 'keeps all thirty observations')),
  E('FP-SEED-05', s(84), 'The planningDefectWeaknesses limitation: inspect other detectors, choose the smallest extension', 'EXTENDED', IMPL, [IMP, FM, LOOP], vt(UNIT, 'a confirmed broken-software blocker'), 'originate.ts GOAL_CONSTRAINT needs 5 days; the smallest extension is a second intake for confirmed current-goal blockers.'),
  E('FP-SEED-06', s(85), 'A recent window never erases permanent lessons; prevalence separate from retained knowledge', 'EXTENDED', IMPL, [FM], vt(UNIT, 'counts consulted lessons')),
  // ------------------------------------------------------------------ verify both glass balls
  E('FP-VER-01', s(86, 87), 'Through the actual entry points: a relevant historical lesson retrieved and its check executed', 'EXTENDED', IMPL, [PLAN, OPS, CYC], vt(JOURNEY, 'sets up a goal through the planning path')),
  E('FP-VER-02', s(88), 'A known bad condition prevented', 'EXTENDED', IMPL, [ANS, CYC], vt(JOURNEY, 'a valid answer is allowed')),
  E('FP-VER-03', s(89), 'A valid condition allowed', 'EXTENDED', IMPL, [ANS, CYC], vt(JOURNEY, 'a valid answer is allowed')),
  E('FP-VER-04', s(90), 'A previously unseen variant detected and handled', 'EXTENDED', IMPL, [PLAN, OPS, GUARD], vt(JOURNEY, 'an unseen producer/consumer break')),
  E('FP-VER-05', s(91), 'A corrected result actually consumed downstream', 'EXTENDED', IMPL, [PLAN, ANS], vt(JOURNEY, 'the repair is delivered, the goal resumes')),
  E('FP-VER-06', s(92), 'Restart/resume preserves the goal and the lesson', 'EXTENDED', IMPL, [REPO, FM], vt(JOURNEY, 'a restart preserves the goal')),
  E('FP-VER-07', s(93), 'The same lesson protects both cycles without leaking task-specific requirements', 'EXTENDED', IMPL, [CYC], vt(JOURNEY, 'the same lesson protects the research cycle')),
  E('FP-VER-08', s(94), 'A serious one-goal blocker reaches corrective work', 'EXTENDED', IMPL, [LOOP, FM], vt(JOURNEY, 'the repair is delivered, the goal resumes')),
  E('FP-VER-09', s(95), 'Unanswerable research remains honestly unresolved', 'EXTENDED', IMPL, [PLAN, CYC], vt(JOURNEY, 'unanswerable research remains honestly unresolved')),
  E('FP-VER-10', s(96), 'Existing tests and real evidence first; synthetic injection isolated and labelled; no destructive faults or new costs', 'PROCESS', IMPL, [JOURNEY], vt(JOURNEY), 'Faults only in the test’s throwaway database, each labelled SYNTHETIC.'),
  // ------------------------------------------------------------------ visibility
  E('FP-VIS-01', s(97, 98), 'Extend existing reports: lessons consulted and checks executed', 'EXTENDED', IMPL, [METER, OPS, 'scripts/engineering.ts'], vt(JOURNEY, 'a restart preserves the goal'), 'brain_planning_report, brain_research_report and `npm run engineering -- report|failures`.'),
  E('FP-VIS-02', s(99), 'Prevented, detected, repaired, recurring and unresolved failures', 'EXTENDED', IMPL, [FM], vt(UNIT, 'counts consulted lessons')),
  E('FP-VIS-03', s(100), 'Evidence of resumed useful work', 'EXTENDED', IMPL, [FM, GUARD], vt(JOURNEY, 'a restart preserves the goal')),
  E('FP-VIS-04', s(101), 'Owner intervention', 'EXTENDED', IMPL, [FM], vt(UNIT, 'counts consulted lessons')),
  E('FP-VIS-05', s(102), 'Lookup, checking and repair overhead', 'EXTENDED', IMPL, [FM, REPO], vt(UNIT, 'counts consulted lessons')),
  E('FP-VIS-06', s(103), 'False positives and invalidated lessons', 'EXTENDED', IMPL, [FM], vt(UNIT, 'counts consulted lessons'), 'FALSE_POSITIVE / INVALIDATED / REOPENED kinds counted; none recorded yet.'),
  E('FP-VIS-07', s(104), 'Measure outcome improvement, not incident volume or quiet logs', 'PROCESS', 'DOCUMENTED', [WR], WR, 'The report states that counts are not outcome; the planning/research reports’ own outcome measures (readiness, satisfied requirements, answer rate) are the measure.'),
  E('FP-VIS-08', s(105), 'An early grounded estimate from the map and measured durations', 'PROCESS', 'DOCUMENTED', [WR], WR),
  E('FP-VIS-09', s(106), 'Prioritize the shared path, both integrations and consequential families; keep the full scope visible', 'PROCESS', 'DOCUMENTED', [`${DIR}/LEDGER.md`, WR], WR),
  // ------------------------------------------------------------------ finish
  E('FP-FIN-01', s(107), 'Follow engineering and release policies; preserve other sessions’ work; keep both cycles moving', 'PROCESS', 'DOCUMENTED', [WR], WR),
  E('FP-FIN-02', s(108), 'Complete, connect both cycles, verify the released behavior, update the records', 'PROCESS', 'DOCUMENTED', [WR], WR, 'Release and production verification recorded in the work record.'),
  E('FP-FIN-03', range(109, 116), 'The final report: implemented/reused, where both integrations run, protections demonstrated, unfamiliar-failure handling observed, unresolved, revision/evidence/time/cost, owner-only action', 'PROCESS', 'DOCUMENTED', [WR], WR),
  E('FP-FIN-04', s(117), 'Completion means connected and demonstrated at the operating boundaries — not a document, module or self-reported DONE', 'PROCESS', IMPL, [CYC, LEDGER_T], vt(UNIT, 'each run-time check is called')),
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
        constraints: ['Extend the existing owner; no duplicate database, scheduler, coordinator or observability platform (assignment, REUSE EXISTING OWNERS).'],
        dependsOn: [],
        interactsWith: [],
        existing: { paths: e.owner, evidence: `${e.assessment} (${e.evidenceKind}): ${e.evidence}${e.note ? ` — ${e.note}` : ''}` },
        missingWork: '',
        paths: [],
        verification: [{ kind: 'PROBE' as const, probe: `fp.${e.key.toLowerCase()}`, statement: e.evidence }],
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
    '# Failure-prevention assignment — requirements ledger',
    '',
    `Generated by \`npx tsx scripts/program-map-failure-prevention.ts --write\` from \`release-01.md\` (sha256 \`${sha256(source)}\`). Do not edit by hand: change the generator's table and regenerate; \`tests/failurePreventionLedger.test.ts\` refuses drift and any source item no requirement cites.`,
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
