/**
 * The instruction-fidelity assignment's requirements ledger (owner's root assignment, 2026-12-01: "PERMANENT
 * INSTRUCTION-FIDELITY CONTROL PLANE"). Same shape and gate as the failure-prevention, planning- and research-system
 * ledgers, plus the column this assignment asks for: every requirement mapped to its OWNER, its ENFORCEMENT POINT and
 * its COMPLETION EVIDENCE ("Map every requirement to its owner, enforcement point and completion evidence.").
 *
 * Usage: npx tsx scripts/program-map-instruction-fidelity.ts [--write]
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractSourceItems, sha256, uncoveredLines } from '../server/services/factory/program/spec.ts';
import { validateRequirementMap } from '../server/services/factory/program/map.ts';
import type { ProgramRequirement, RequirementMap, SourceItem } from '../server/domain/factoryProgram.ts';

export const DIR = 'objectives/programs/instruction-fidelity';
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
  enforcement: string;
  evidence: string;
  note: string;
}

const DOM = 'server/domain/instructionFidelity.ts';
const CORPUS = 'server/domain/instructionFidelityCorpus.ts';
const GATE = 'server/services/intent/gate.ts';
const REG = 'server/services/intent/registry.ts';
const PREAD = 'server/services/intent/planning.ts';
const REPO = 'server/repos/intents.ts';
const MIG = 'server/db/migrations/167_owner_intents.sql';
const SNAP = 'objectives/intents/registry.json';
const CLI = 'scripts/intent.ts';
const PLAN = 'server/services/planning/sessionPlanning.ts';
const METER = 'server/services/planning/planningMeter.ts';
const CYCLE = 'server/domain/planningCycle.ts';
const OPS = 'server/services/research/researchOperation.ts';
const FM = 'server/domain/failureMemory.ts';
const SUITES = 'server/domain/evolutionSuites.ts';
const FINISH = '.claude/hooks/finish-job.mjs';
const MCP = 'server/mcp/intentTools.ts';
const ADMIN = 'scripts/admin.ts';
const SPEC = 'docs/COMPLETION-SPEC.md';
const REC = 'docs/ARCHITECTURE-RECORD.md';
const WR = `${DIR}/WORK-RECORD.md`;
const UNIT = 'tests/instructionFidelity.test.ts';
const JOURNEY = 'tests/instructionFidelityJourney.test.ts';
const LEDGER_T = 'tests/instructionFidelityLedger.test.ts';
const READY_T = 'tests/planReadiness.test.ts';
const vt = (file: string, name?: string) => `npx vitest run ${file}${name ? ` -t "${name}"` : ''}`;
/** Live production evidence: the admin `intent demonstrate` run recorded in the work record. */
const LIVE = `${WR} § Evidence (admin intent demonstrate on production)`;

const s = (...n: number[]) => n.map((x) => `S-${String(x).padStart(4, '0')}`);
const range = (a: number, b: number) => s(...Array.from({ length: b - a + 1 }, (_, i) => a + i));
const IMPL = 'IMPLEMENTED_TESTED' as const;
const RUN = 'DEMONSTRATED_RUN' as const;
const E = (key: string, items: string[], title: string, assessment: Assessment, evidenceKind: EvidenceKind, owner: string[], enforcement: string, evidence: string, note = ''): Entry => ({ key, items, title, assessment, evidenceKind, owner, enforcement, evidence, note });

export const ENTRIES: Entry[] = [
  // ------------------------------------------------------------------ the failure and the examples
  E('IF-ROOT-01', s(1, 2, 3, 12), 'One shared enforcement mechanism for the failure class (owner text → proxy objective) across planning, research and engineering, on the canonical production branch — not eight separate fixes', 'EXTENDED', IMPL, [DOM, GATE], 'judgeClaim / validateRequirement, called at every integration point (IF-INT-*)', vt(UNIT, 'every cycle calls the same gate')),
  E('IF-EX-01', s(4), 'No numerical target became a $1 placeholder — refused', 'EXTENDED', IMPL, [DOM, CORPUS], 'validateRequirement: PLACEHOLDER_AS_REQUIREMENT, UNSOURCED_VALUE', vt(UNIT, 'MUT-01')),
  E('IF-EX-02', s(5), 'No current budget became an inherited $2,000 budget — refused', 'EXTENDED', IMPL, [DOM, CORPUS], 'validateRequirement: INHERITED_FROM_OTHER_GOAL', vt(UNIT, 'MUT-02')),
  E('IF-EX-03', s(6), '"Brain constructs the plan" became an assistant plan Brain approved — refused', 'EXTENDED', IMPL, [DOM, PREAD, PLAN], 'P09 ASSISTANT_PLAN_AS_BRAIN at finalizePlan; final.producer recorded', vt(UNIT, 'MUT-05')),
  E('IF-EX-04', s(7), 'Structural planning readiness became a 90% benchmark — removed and refused', 'EXTENDED', IMPL, [CYCLE, SUITES, DOM], 'planReadiness PLANNER_STRUCTURAL; suite target null; P05/P06 on requirements', vt(UNIT, 'structural readiness has no numerical planner threshold')),
  E('IF-EX-05', s(8), 'Time until good planning became a deployment or queue-clearance time — refused', 'EXTENDED', IMPL, [DOM, CYCLE], 'P01/P02 dateKind; structuralReadiness forecast "not a software ETA"', vt(UNIT, 'MUT-04')),
  E('IF-EX-06', s(9), 'Plan construction blocked by Stripe or buyer-contact authority — refused', 'EXTENDED', IMPL, [DOM, PREAD], 'P10 EXECUTION_AUTH_FOR_PLANNING on requirements and plan readings', vt(UNIT, 'MUT-06')),
  E('IF-EX-07', s(10), 'Conditional experiments and completed research counted as planning outcomes — refused', 'EXTENDED', IMPL, [DOM, OPS, PLAN], 'P03 RESEARCH_AS_PLAN, P12 CONDITIONAL_AS_PROVEN', vt(UNIT, 'MUT-08')),
  E('IF-EX-08', s(11), 'A model-written completion specification labelled authoritative over the owner — superseded and refused', 'EXTENDED', IMPL, [REG, SPEC, SNAP], 'chainsFromRegistry: only an owner release file is a source; COMPLETION-SPEC v1 marked superseded', vt(UNIT, 'a model-written document cannot be an intent source')),
  // ------------------------------------------------------------------ the owner correction
  E('IF-INT-01', s(13, 14, 15, 16, 17), 'Preserve the owner correction verbatim as the governing intent; it supersedes the 0.90 record; the 90% is a money goal\'s own; the postcard plan, Stripe and contact authority are not the objective', 'EXTENDED', IMPL, [SNAP, MIG, GATE], 'INT-PLANNER-READINESS v2 governs (owner_intents); a money goal\'s 90% only via its own goal-scoped intent (CTRL-03)', vt(UNIT, 'the registry verifies'), 'The owner\'s prior 90% is INT-FINANCIAL-90 (goal-scoped by its own words); the 0.90 reading is the refused interpretation HIST-PLANNER-RELIABILITY-090.'),
  // ------------------------------------------------------------------ structural soundness
  E('IF-SS-01', s(18, 19, 20), 'A sound plan preserves the owner\'s objective, constraints, exclusions and authority, and answers it rather than a proxy', 'EXTENDED', IMPL, [DOM, PREAD], 'structuralDefects rule 1 (constraints, construction authorization); judgeClaim proxies', vt(UNIT, 'MUT-11')),
  E('IF-SS-02', s(21), 'The complete causal and transaction chain (payer … termination where applicable)', 'EXTENDED', IMPL, [DOM, PREAD], 'structuralDefects rule 3: CORE_LINKS, NOT_APPLICABLE needs a reason', vt(UNIT, 'MUT-10')),
  E('IF-SS-03', s(22, 23), 'Distinguish facts, calculations, estimates, assumptions, scenarios, unknowns; never count an assumption, placeholder, posted price, model probability or inference as evidence', 'EXTENDED', IMPL, [DOM], 'establishes(): only OUTCOME/SOURCED/CALCULATION/STRUCTURAL/PRODUCTION evidence establishes; P07/P11', vt(UNIT, 'MUT-09')),
  E('IF-SS-04', s(24, 25), 'Reconciled economics; every step assigned with performer, capability, cost, schedule, dependency, basis', 'EXTENDED', IMPL, [DOM, PREAD], 'structuralDefects rules 6 and 7', vt(UNIT, 'MUT-12')),
  E('IF-SS-05', s(26, 27), 'Alternatives compared; unknowns carried into tests, contingencies, stop rules or blockers', 'EXTENDED', IMPL, [DOM], 'structuralDefects rules 8 and 9', vt(UNIT, 'CTRL-04')),
  E('IF-SS-06', s(28, 29), 'Independent adversarial review without approval substituting for evidence; refuse finalization while a critical defect remains', 'EXTENDED', IMPL, [PLAN, DOM], 'recordReview: approvalCountsAsEvidence false (P04); finalizePlan blockers from intentGate', vt(UNIT, 'a missing chain link blocks finalization')),
  E('IF-SS-07', s(30, 31), 'Honest uncertainty is allowed; a justified no-plan names the decisive blocker, the alternatives and the smallest changing evidence', 'EXTENDED', IMPL, [DOM], 'structuralDefects NO_PLAN_*; TESTED_UNKNOWN is not a defect', vt(UNIT, 'CTRL-05')),
  // ------------------------------------------------------------------ root cause
  E('IF-RC-01', range(32, 45), 'Inspect the authority path: COMPLETION-SPEC, the architecture record, programs, planning cycle, session planning, planning services, research meter and services, failure memory, preflight/Factory/loop/finish, both reports, planningReliability and hidden cases', 'PROCESS', 'DOCUMENTED', [WR, REC], 'WORK-RECORD § Root cause names each file and what it trusted', WR),
  E('IF-RC-02', s(46, 47), 'Confirm how a model interpretation became an owner requirement, why ledgers and failure memory did not reject it, which paths trusted it — and do not stop at diagnosis', 'PROCESS', 'DOCUMENTED', [WR, REC, FM], '§128 "The confirmed root cause"; M-INSTRUCTION-DRIFT cause', WR),
  // ------------------------------------------------------------------ shared control plane
  E('IF-CP-01', s(48, 50), 'One shared instruction-fidelity owner inside V5, no copies for planning and research', 'EXTENDED', IMPL, [DOM, GATE], 'one gate module; every integration imports it', vt(UNIT, 'every cycle calls the same gate')),
  E('IF-CP-02', s(49), 'Spec Kit workflow and OPA/Conftest compared against required behavior; the smallest existing owner extended', 'PROCESS', 'DOCUMENTED', [REC, WR], '§128 "Tools compared and not installed"', REC, 'Spec Kit\'s analyze step = auditIntent; policies are data evaluated deterministically in-process (Conftest\'s property), no second policy language.'),
  // ------------------------------------------------------------------ A. immutable owner intent
  E('IF-A-01', s(51, 52), 'A durable, append-only, versioned record — not a mutable Markdown file', 'EXTENDED', IMPL, [MIG, REPO, DOM], 'owner_intents (insert-only repo); hash chain verified on every read', vt(JOURNEY, 'edited outside the repository')),
  E('IF-A-02', range(53, 61), 'Each version: id and version, verbatim words, source locator, time and actor, digest, scope, superseded version, observable outcome', 'EXTENDED', IMPL, [MIG, DOM], 'OwnerIntent fields; intentDigest covers all of them', vt(JOURNEY, 'boot seeds every registry version')),
  E('IF-A-03', s(62), 'Only an owner instruction creates or supersedes an OWNER record; models may not label their text OWNER', 'EXTENDED', IMPL, [DOM, REG, MCP], 'nextIntentVersion NOT_OWNER; seeding only from pinned owner release files; no MCP tool creates an intent; OWNER requirement is a textual test', vt(UNIT, 'OWNER is the owner')),
  E('IF-A-04', s(63), 'A repository snapshot for CI whose relationship to the authoritative record is explicit and verifiable', 'EXTENDED', IMPL, [SNAP, CLI, GATE], 'registry digests = stored digests (seedOwnerIntents compares; npm run intent -- verify)', vt(JOURNEY, 'the stored digests are the registry')),
  // ------------------------------------------------------------------ B. provenance
  E('IF-B-01', range(64, 74), 'Every requirement: id, intent and version, class, owner quotation, derivation, acceptance evidence, forbidden substitutes, affected components, validity and supersession', 'EXTENDED', IMPL, [DOM, MIG, REPO], 'RequirementProposal fields; intent_requirements; fidelityStatus validity', vt(JOURNEY, 'a refused requirement is kept')),
  E('IF-B-02', s(75, 76), 'No valid source → governs nothing; historical constraints, examples, previous goals and reviewer preferences never silently become current', 'EXTENDED', IMPL, [DOM], 'validateRequirement NO_SOURCE/STALE; HISTORICAL/EXAMPLE governs=false; INHERITED_FROM_OTHER_GOAL', vt(UNIT, 'historical constraints and examples are recorded but never govern')),
  // ------------------------------------------------------------------ C. precedence
  E('IF-C-01', range(77, 85), 'A newer owner correction supersedes; dependents identified, marked stale, kept from governing, only affected requirements re-derived, original work resumed, history kept with why', 'EXTENDED', IMPL, [DOM, GATE, MIG], 'intent_bindings + bindingStates; recordInvalidations (INVALIDATED events, once); requirements re-validated per version', vt(JOURNEY, 'the supersession invalidated')),
  // ------------------------------------------------------------------ D. proxy policies
  E('IF-D-01', range(86, 99), 'The twelve forbidden proxy substitutions represented and enforced', 'EXTENDED', IMPL, [DOM], 'PROXY_POLICIES P01–P12 (owner text verbatim), judgeClaim / validateRequirement', vt(UNIT, 'the historical regression corpus')),
  E('IF-D-02', s(100), 'They fail deterministically before dispatch, finalization, completion reporting and release', 'EXTENDED', IMPL, [GATE, PLAN, OPS, FINISH, 'server/services/factory/delivery.ts'], 'intentGate at DISPATCH (funnel, revision), PLAN_FINAL (finalizePlan), COMPLETION (reports, finish INTENT row), RELEASE (Factory delivery)', vt(JOURNEY, 'the gate refuses a stale and a proxy claim')),
  // ------------------------------------------------------------------ E. audit
  E('IF-E-01', range(101, 116), 'An independent audit reads the original intent first, then requirements, implementation and completion evidence; reports omissions, additions, proxies, conflicts, weakening, unsupported completion; routes back to the defective interpretation\'s owner', 'EXTENDED', IMPL, [DOM, GATE, PLAN, MCP, CLI], 'auditIntent (no summary input), run by auditAndRoute on every finalization and routed through the improvement loop; brain_intent_audit; npm run intent -- audit; an independent agent audited this delivery (WORK-RECORD § Independent audit)', vt(UNIT, 'reads the owner')),
  // ------------------------------------------------------------------ F. integration
  E('IF-F-PLAN', range(117, 129), 'Planning: contract, context, candidate comparison, research requests, revision, checks, review, finalization, continuation, brain_planning_report', 'EXTENDED', IMPL, [PLAN, METER], 'establishContract, planningContext, admitRoutes/runBrain, answerResearch, submitRevision, recordReview, finalizePlan, continuePlanning, planningReport', vt(UNIT, 'every cycle calls the same gate')),
  E('IF-F-RES', range(130, 137), 'Research: objective and allocation, funnel passes, evidence acceptance, opportunity creation, plan handoff, completion, brain_research_report', 'EXTENDED', IMPL, [OPS, 'server/services/research/submission.ts', 'server/repos/cashPortfolio.ts', 'server/services/research/packetRunner.ts'], 'runResearchFunnel (research_funnel, plan_handoff), gateFragment, createOpportunity, packet completion, researchReport', vt(UNIT, 'every cycle calls the same gate')),
  E('IF-F-ENG', range(138, 144), 'Engineering: preflight, Factory envelope, plan/task generation, code review, finish checker, merge/deploy completion', 'EXTENDED', IMPL, ['server/mcp/engineeringTools.ts', 'scripts/engineering.ts', 'server/services/factory/remote.ts', 'server/services/factory/prompts.ts', FINISH, 'server/services/factory/delivery.ts'], 'intentGate at PREFLIGHT; envelopeIntent in every bin; intentSection in plan and review prompts; INTENT row; factory_objective_finished', vt(UNIT, 'every cycle calls the same gate')),
  E('IF-F-FM', range(145, 151), 'Failure prevention: drift is a first-class mechanism, first blocked transition investigated, repair created, goal resumed, path re-verified, repair reopened on recurrence', 'EXTENDED', IMPL, [FM, GATE, 'server/services/failureMemory/guard.ts', 'server/services/improvement/loop.ts'], 'M-INSTRUCTION-DRIFT: PREVENTED rows with firstBlockedTransition; DETECTED → reportFailure → improvement loop → afterRepairDelivered → verifyRepairs/REOPENED', vt('tests/failureMemory.test.ts', 'each run-time check is called')),
  E('IF-F-HDR', s(152), 'Every report shows the governing intent id, version and digest', 'EXTENDED', IMPL, [METER, OPS, 'server/mcp/engineeringTools.ts', GATE], 'reportIntentBlock in planningReport, researchReport, preflight; envelopeIntent in bins', vt(UNIT, 'every cycle calls the same gate'), 'Production: see the work record Evidence.'),
  // ------------------------------------------------------------------ G. readiness
  E('IF-G-01', s(153, 154, 155), 'Remove the universal planner requirement accuracy ≥ 0.90; keep benchmark results as evidence; no numerical planner threshold without an owner sentence', 'EXTENDED', IMPL, [CYCLE, SUITES, 'server/domain/evolution.ts', SPEC], 'planReadiness PLANNER_STRUCTURAL; planningReliability target null; targetValue(null) = no deficiency', vt(READY_T, 'applies no numerical threshold')),
  E('IF-G-02', range(156, 165), 'Readiness reports known structural failures, mechanisms, rubric run, unfamiliar and hidden cases, critical defects, repairs, measured repair cycles and a date range — or the missing measurement and its smallest calibration', 'EXTENDED', IMPL, [CYCLE, METER, DOM], 'planningCycle.structuralReadiness (planning-system release 02, #1447) governs brain_planning_report.structural; per-goal planReadiness adds failure-memory mechanisms and measured repair cycles', vt(READY_T, 'forecasts clearing the known structural failures')),
  // ------------------------------------------------------------------ corpus
  E('IF-H-01', range(166, 183), 'Executable regression cases from recorded failures: the fifteen mutations refused, and valid controls accepted', 'EXTENDED', IMPL, [CORPUS, CLI, ADMIN], 'CORPUS / runCorpus, run in tests, on the CLI and on production', vt(UNIT, 'the historical regression corpus')),
  // ------------------------------------------------------------------ live verification
  E('IF-L-01', range(184, 187), 'Released through the normal gate and served by production', 'PROCESS', RUN, ['.github/workflows/postgres-suite.yml', '.github/workflows/deploy.yml'], 'merge into production → Postgres suite → Deploy', LIVE),
  E('IF-L-02', s(188, 189), 'One live planning goal and one live research goal read, with the same intent version and digest', 'PROCESS', RUN, [ADMIN, METER, OPS], 'admin intent demonstrate', LIVE),
  E('IF-L-03', s(190, 191), 'An unauthorized derived requirement refused on production; a valid one accepted', 'PROCESS', RUN, [ADMIN, GATE], 'admin intent demonstrate (DEMO-UNAUTH-*, DEMO-VALID-*)', LIVE),
  E('IF-L-04', s(192, 193), 'A superseded intent invalidates its dependent completion claim; both reports show the conflict and governing source', 'PROCESS', RUN, [ADMIN, GATE], 'admin intent demonstrate', LIVE),
  E('IF-L-05', s(194), 'The finish checker refuses a stale or proxy-based DONE claim', 'EXTENDED', IMPL, [FINISH, CLI], 'finish-job INTENT row → scripts/intent.ts finish-gate', vt(UNIT, 'the finish gate refuses')),
  E('IF-L-06', s(195), 'Both glass balls (planning and research) resume their useful work under the corrected objective', 'PROCESS', RUN, [ADMIN, PLAN, OPS], 'continuePlanning + runResearchFunnel under the governing intent', LIVE),
  E('IF-L-07', s(196), 'No outside contact, messaging, spending, accounts or paid services', 'PROCESS', 'DOCUMENTED', [WR], 'none performed', WR),
  // ------------------------------------------------------------------ completion rule and report
  E('IF-DONE-01', range(197, 203), 'DONE is never claimed because files exist, a ledger is complete, tests pass, a PR merged, a deploy succeeded or a report was produced', 'EXTENDED', IMPL, [CLI, FINISH, DOM], 'finishGate: a live/production requirement closed only by proxy evidence is refused (P01)', vt(UNIT, 'the finish gate refuses')),
  E('IF-DONE-02', range(204, 213), 'DONE requires: authoritative immutable intent, enforceable provenance, history cannot govern, proxies rejected, both cycles and engineering on the gate, the audit runs, production demonstrates, 0.90 readiness invalidated, the structural objective resumed', 'PROCESS', RUN, [WR], 'each item cross-referenced to its IF-* row and the production evidence', LIVE),
  E('IF-RET-01', range(214, 224), 'The final report returns intent id/version/digest and text, root cause, owners and integration points, policies and mutations, audit result, tests and live evidence, invalidated artifacts, resumed state, unknowns and the corrected forecast', 'PROCESS', 'DOCUMENTED', [WR], 'WORK-RECORD § Final report', WR),
  E('IF-PRES-01', s(225), 'The assignment preserved verbatim before implementation, every requirement mapped to owner, enforcement point and evidence', 'PROCESS', IMPL, [SOURCE, `${DIR}/LEDGER.md`], 'this ledger; release-01.md committed before any code', vt(LEDGER_T)),
];

export type LedgerRequirement = ProgramRequirement & { assessment: Assessment; evidenceKind: EvidenceKind; evidence: string; enforcement: string; note: string; lines: string };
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
        constraints: ['One shared owner; extend the smallest existing owner; no second policy engine (assignment, SHARED CONTROL PLANE).'],
        dependsOn: [],
        interactsWith: [],
        existing: { paths: e.owner, evidence: `${e.assessment} (${e.evidenceKind}): ${e.evidence}${e.note ? ` — ${e.note}` : ''}` },
        missingWork: '',
        paths: [],
        verification: [{ kind: 'PROBE' as const, probe: `if.${e.key.toLowerCase()}`, statement: e.evidence }],
        ambiguities: e.items.flatMap((id) => (byId.get(id)?.ambiguityMarkers ?? []).length
          ? [{ item: id, question: `The source says ${byId.get(id)!.ambiguityMarkers.map((m) => `"${m}"`).join(', ')}.`, interpretation: 'Read as the owner wrote it; where it says "where applicable" or "at least", the gate applies the listed minimum and records anything more as DERIVED with its quotation.' }]
          : []),
        assessment: e.assessment,
        evidenceKind: e.evidenceKind,
        evidence: e.evidence,
        enforcement: e.enforcement,
        note: e.note,
        lines,
      };
    }),
    context: [],
  };
}

export function ledgerMarkdown(source: string, map: ReturnType<typeof buildMap>): string {
  const esc = (x: string) => x.replace(/\|/g, '\\|');
  const rows = map.requirements.map((r) => `| ${r.key} | [${r.source.join(', ')}](release-01.md#${r.lines}) | ${esc(r.title)} | **${r.assessment}** | ${r.evidenceKind} | ${r.existing!.paths.map((p) => `\`${p}\``).join('<br>')} | ${esc(r.enforcement)} | \`${esc(r.evidence)}\` | ${esc(r.note)} |`);
  const count = (a: string) => map.requirements.filter((r) => r.assessment === a).length;
  return [
    '# Instruction-fidelity assignment — requirements ledger',
    '',
    `Generated by \`npx tsx scripts/program-map-instruction-fidelity.ts --write\` from \`release-01.md\` (sha256 \`${sha256(source)}\`). Do not edit by hand: change the generator's table and regenerate; \`tests/instructionFidelityLedger.test.ts\` refuses drift and any source item no requirement cites.`,
    '',
    'Every requirement is mapped to its **owner** (the component that holds it), its **enforcement point** (where the gate acts) and its **completion evidence** (what the checker runs, or the production record).',
    '',
    '**Assessment** — SUFFICIENT: the existing owner already meets it. EXTENDED: this change extended the existing owner. PREPARED: made ready; a live run needs authority this assignment does not grant. PROCESS: an obligation on the session’s own conduct.',
    '',
    '**Evidence kind** — IMPLEMENTED_TESTED: code with a runnable test. DOCUMENTED: a written record only. DEMONSTRATED_RUN: an actual production run showed it. NOT_DEMONSTRATED: implemented or prepared, never run for real.',
    '',
    `Totals: ${map.requirements.length} requirements over ${new Set(map.requirements.flatMap((r) => r.source)).size} source items — SUFFICIENT ${count('SUFFICIENT')}, EXTENDED ${count('EXTENDED')}, PREPARED ${count('PREPARED')}, PROCESS ${count('PROCESS')}.`,
    '',
    '| key | source | requirement | assessment | evidence kind | owner | enforcement point | completion evidence | note |',
    '|---|---|---|---|---|---|---|---|---|',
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
