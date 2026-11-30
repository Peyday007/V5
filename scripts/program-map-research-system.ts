/**
 * The research-system assignment's requirements ledger (owner's assignment, 2026-11-30: "BRAIN — GLOBAL RESEARCH,
 * COMMERCIAL DISCOVERY, AND OPPORTUNITY OPTIMIZATION SYSTEM"). Same shape and gate as the planning-system ledger.
 *
 * Reads the verbatim source (`objectives/programs/research-system/release-01.md`) with Factory's own extractor
 * (`program/spec.ts`, §96), assigns every source item to exactly one requirement with a stable key, and records for
 * each: the existing owner, whether that owner was SUFFICIENT, EXTENDED here, PREPARED (deployment made ready, a live
 * run needs authority this assignment does not grant), or a PROCESS obligation on the session; the evidence; and
 * whether that evidence is implemented-and-tested code, a document, or a demonstrated production run. The map is then
 * judged by `validateRequirementMap` — the same gate that refuses an omitted normative item — so an omission fails the
 * generator and `tests/researchSystemLedger.test.ts`, never a reading by eye.
 *
 * Usage: npx tsx scripts/program-map-research-system.ts [--write]
 *   prints the validation; --write regenerates release-01.map.json and LEDGER.md beside the source.
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractSourceItems, sha256, uncoveredLines } from '../server/services/factory/program/spec.ts';
import { validateRequirementMap } from '../server/services/factory/program/map.ts';
import type { ProgramRequirement, RequirementMap, SourceItem } from '../server/domain/factoryProgram.ts';

export const DIR = 'objectives/programs/research-system';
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

const CORE = 'tests/researchSystemCore.test.ts';
const JOURNEY = 'tests/researchSystemJourney.test.ts';
const LEDGER_T = 'tests/researchSystemLedger.test.ts';
const CYCLE = 'tests/planningSystemCycle.test.ts';
const INT = 'server/domain/researchIntegrity.ts';
const FUN = 'server/domain/researchFunnel.ts';
const MET = 'server/domain/researchMeter.ts';
const OPS = 'server/services/research/researchOperation.ts';
const ALLOC = 'server/services/quant/allocation.ts';
const AREAD = 'server/services/goals/allocationReading.ts';
const PNEEDS = 'server/services/goals/portfolioNeeds.ts';
const OMODEL = 'server/domain/opportunityModel.ts';
const BENCH = 'bench/researchReliability/index.ts';
const TOOLS = 'server/mcp/planningTools.ts';
const SRC = 'server/mcp/sourceTools.ts';
const IMP = 'server/domain/improvement.ts';
const SCORE = 'server/services/improvement/scoreboard.ts';
const RP = 'server/services/cheap/runpodRestore.ts';
const POD = 'server/services/cheap/runpodPod.ts';
const WR = `${DIR}/WORK-RECORD.md`;
const vt = (file: string, name?: string) => `npx vitest run ${file}${name ? ` -t "${name}"` : ''}`;

const s = (...n: number[]) => n.map((x) => `S-${String(x).padStart(4, '0')}`);
const range = (a: number, b: number) => s(...Array.from({ length: b - a + 1 }, (_, i) => a + i));

const IMPL = 'IMPLEMENTED_TESTED' as const;
const E = (key: string, items: string[], title: string, assessment: Assessment, evidenceKind: EvidenceKind, owner: string[], evidence: string, note = ''): Entry => ({ key, items, title, assessment, evidenceKind, owner, evidence, note });

export const ENTRIES: Entry[] = [
  // ------------------------------------------------------------------ title, scope
  E('RS-SCOPE-01', s(1, 2, 3), 'Implement the research, discovery and opportunity-optimization system in Peyday007/V5, integrated with the planning system; no report substituted', 'EXTENDED', IMPL, [OPS, ALLOC, AREAD, TOOLS], vt(JOURNEY), 'Code and tests on the canonical branch; the integration runs through the goal plan read and the planning MCP tools.'),
  // ------------------------------------------------------------------ 1. primary objective
  E('RS-OBJ-01', [...s(4, 5, 6, 7, 8)], 'Efficient at discovering, investigating, verifying, quantifying and combining opportunities; maximise actionable value per research time, compute, capital and owner involvement', 'EXTENDED', IMPL, [FUN, ALLOC, MET], vt(CORE), 'Decision value per minute allocates research; allocation maximises pessimistic value per scarce resource; the report measures minutes and cost per useful discovery.'),
  E('RS-OBJ-02', s(9), 'Discover opportunities across industries, countries, markets and monetization mechanisms', 'SUFFICIENT', IMPL, ['server/services/cash/discovery.ts', 'server/domain/opportunityDiscovery.ts', 'server/services/knowledge/discovery.ts'], vt('tests/opportunityDiscovery.test.ts'), '§124 economy-index screening, cash discovery buckets (broad economy, open-world lenses), constructed rounds (§81/§82).'),
  E('RS-OBJ-03', s(10), 'Rapidly identify which discoveries deserve deeper investigation', 'EXTENDED', IMPL, [FUN, OPS], vt(CORE, 'separates low potential from insufficient information')),
  E('RS-OBJ-04', s(11), 'Avoid wasting expensive research on commercially irrelevant information', 'EXTENDED', IMPL, [FUN, 'server/services/cash/worthResearching.ts'], vt(CORE, 'does not let thousands of signals'), 'notWorthResearching (existing) + the funnel: a question no answer can move is not asked.'),
  E('RS-OBJ-05', s(12), 'Avoid systematically overlooking unconventional or uncertain opportunities', 'EXTENDED', IMPL, [FUN], vt(CORE, 'keeps exploration capacity'), 'Exploration reserve sized by measured unfamiliar yield; rejected/deferred openings audited each pass.'),
  E('RS-OBJ-06', s(13), 'Convert promising discoveries into evidence-backed commercial opportunity models', 'EXTENDED', IMPL, [OMODEL, 'server/services/cash/engineCard.ts', OPS], vt(CORE, 'reads the engine card, keeps estimates apart')),
  E('RS-OBJ-07', s(14), 'Combine opportunities into optimized arrangements', 'EXTENDED', IMPL, [ALLOC, 'server/services/quant/portfolio.ts', AREAD], vt(CORE, 'combines opportunities when the combination is stronger')),
  E('RS-OBJ-08', s(15), 'Supply the planning system with existing knowledge and newly requested research', 'EXTENDED', IMPL, [PNEEDS, AREAD, 'server/services/planning/sessionPlanning.ts'], vt(JOURNEY, 'sends the uncovered remainder')),
  E('RS-OBJ-09', s(16), 'Continuously improve research capabilities', 'EXTENDED', IMPL, [IMP, SCORE, 'server/services/improvement/loop.ts'], vt(JOURNEY, 'runs the funnel over a goal'), 'RESEARCH_DEFECT_RATE and researchDefectWeaknesses feed the §87 loop.'),
  E('RS-OBJ-10', s(17), 'Make the entire operation transparent, measurable and inspectable', 'EXTENDED', IMPL, [MET, OPS, TOOLS], vt(JOURNEY, 'runs the funnel over a goal'), 'brain_research_report.'),
  E('RS-OBJ-11', s(18, 19), 'Fast cash, efficient capital, minimal assets, physical involvement and maximal reuse of resources are optimization preferences, not exclusions', 'EXTENDED', IMPL, [ALLOC], vt(CORE, 'prefers a single opportunity'), 'Tie-breaks: fewer owner hours, earlier cash, less peak capital; nothing excluded by them.'),
  E('RS-OBJ-12', s(20), 'Do not restrict discovery to familiar industries, countries, models or prior research', 'EXTENDED', IMPL, [FUN, 'server/services/cash/discovery.ts'], vt(CORE, 'keeps exploration capacity'), 'Invariant 48 (no industry excluded) plus the funnel’s exploration reserve.'),
  E('RS-OBJ-13', s(21), 'Do not invent revenue targets, spending limits or deadlines', 'EXTENDED', IMPL, [ALLOC, AREAD], vt(JOURNEY, 'a goal with no target gets no remainder')),
  // ------------------------------------------------------------------ 2. preserve
  E('RS-PRES-01', s(22, 23, 24, 25), 'The assignment verbatim in a version-controlled document', 'PROCESS', IMPL, [`${DIR}/release-01.md`], vt(LEDGER_T, 'verbatim')),
  E('RS-PRES-02', s(26), 'A requirement-by-requirement implementation ledger', 'PROCESS', IMPL, [`${DIR}/LEDGER.md`, 'scripts/program-map-research-system.ts'], vt(LEDGER_T, 'omits nothing')),
  E('RS-PRES-03', s(27), 'A resumable work record', 'PROCESS', IMPL, [WR], vt(LEDGER_T, 'work record')),
  E('RS-PRES-04', s(28, 29, 30), 'Inspect the planning-system assignment and implementation; identify shared capabilities; preserve its requirements', 'PROCESS', IMPL, ['objectives/programs/planning-system/LEDGER.md', WR], vt('tests/planningSystemLedger.test.ts'), 'Planning ledger untouched and still validated; shared owners listed in the work record.'),
  E('RS-PRES-05', s(31), 'Record implementation evidence against each requirement', 'PROCESS', IMPL, [`${DIR}/LEDGER.md`], vt(LEDGER_T, 'runnable evidence')),
  E('RS-PRES-06', s(32, 33), 'Restore the records after compaction, interruption or a new session; do not rely on conversational memory', 'SUFFICIENT', IMPL, ['.claude/hooks/restore-objective.mjs', 'CLAUDE.md'], vt('tests/restoreObjective.test.ts'), 'CLAUDE.md points at objectives/programs/research-system/.'),
  E('RS-PRES-07', s(34, 35, 36), 'Map existing functionality first; extend owners rather than compete; research and planning interconnected', 'PROCESS', IMPL, [WR, AREAD, PNEEDS], vt(JOURNEY, 'sends the uncovered remainder'), 'No new table, queue, scheduler or report system: rows, the Russell tick, cash_needs, workstream events, planning tools.'),
  E('RS-PRES-08', s(37, 38, 39, 40, 41, 42, 43), 'Use the established engineering foundations (superpowers, context7, crawl4ai, markitdown, the evaluation machinery)', 'PROCESS', 'DOCUMENTED', [WR], WR, 'context7 consulted for OR-Tools and FastEmbed; the bench (§111 machinery) gained researchReliability; crawl4ai/markitdown not needed by these changes (see decisions).'),
  // ------------------------------------------------------------------ 3. external repositories
  E('RS-REPO-01', range(44, 58), 'Evaluate searxng, qdrant, fastembed, networkx, OR-Tools, crawl4ai, markitdown where they fill actual gaps', 'PROCESS', 'DOCUMENTED', [WR], WR, 'Each evaluated against an actual gap; none installed — reasons in the work record.'),
  E('RS-REPO-02', s(59), 'Use crawl4ai/markitdown for collecting and processing supported research materials', 'SUFFICIENT', IMPL, ['server/services/sources/fetchForWorker.ts', 'server/services/sources/snapshots.ts'], vt('tests/sourceSnapshots.test.ts'), 'Brain’s existing fetch + saved-snapshot store (§126) and document extraction already serve; no new collector.'),
  E('RS-REPO-03', range(60, 63), 'Reuse the planning system’s workflow, evaluation and observability infrastructure (Prefect, promptfoo, SigNoz)', 'EXTENDED', IMPL, [BENCH, MET, OPS], vt(CORE, 'passes every case, with no transfer gap'), 'Reused the Russell tick, the bench and the planning meter; none of the three installed (no consumer).'),
  E('RS-REPO-04', s(64, 65), 'Evaluate vLLM against existing model serving and the selected RunPod model', 'SUFFICIENT', IMPL, [RP, POD], vt('tests/runpodPod.test.ts'), 'Every RunPod recipe is already a stock vLLM image.'),
  E('RS-REPO-05', s(66, 67, 68, 69), 'Candidates not mandatory; verify docs/compatibility/licensing/maintenance; install nothing redundant; record what each requirement is satisfied by', 'PROCESS', IMPL, [`${DIR}/LEDGER.md`, WR], vt(LEDGER_T, 'runnable evidence'), 'Each requirement records SUFFICIENT (existing) / EXTENDED (custom) and its owner.'),
  // ------------------------------------------------------------------ 4. economic knowledge
  E('RS-KNOW-01', s(70, 71, 72, 73), 'An interconnected economic knowledge structure; money tree retained as organisation and visualisation', 'SUFFICIENT', IMPL, ['server/services/cash/moneyTree.ts', 'server/services/industry/kernel.ts', 'server/repos/commercialKnowledge.ts'], vt('tests/moneyTree.test.ts')),
  E('RS-KNOW-02', range(74, 88), 'Relationships among industries, markets, buyers, suppliers, products, problems, transaction and monetization mechanisms, channels, capacity, prices, restrictions, Brain capabilities and signals', 'SUFFICIENT', IMPL, ['server/services/industry/kernel.ts', 'server/services/knowledge/pipeline.ts', 'server/services/cash/construct.ts'], vt('tests/industryKernel.test.ts'), 'industry_nodes, knowledge_* tables, opportunity_constraints, capital_structures, construction graph.'),
  E('RS-KNOW-03', s(89, 90, 91, 92), 'Knowledge reused across industries and arrangements; brokerage, referral … distribution and unfamiliar mechanisms', 'EXTENDED', IMPL, ['server/services/cash/construct.ts', 'server/services/quant/mechanism.ts', FUN], vt(CORE, 'asks the question with the most decision value'), 'Arrangements composed by mechanism (§81/§82); the funnel values a question by the discoveries its answer is reused by and keeps every mechanism a duplicate named.'),
  E('RS-KNOW-04', s(93, 94), 'Retain valuable future opportunities without immediate expensive investigation; comprehensive knowledge is not a prerequisite', 'EXTENDED', IMPL, [FUN, OPS], vt(CORE, 'reconsiders deferred discoveries'), 'DEFER carries its reopen condition; the report never expresses coverage as a percentage.'),
  // ------------------------------------------------------------------ 5. discovery
  E('RS-DISC-01', range(95, 110), 'A continuous discovery operation for buyers, purchases, unmet demand, supply, coordination problems, fragmentation, price differences, inefficiencies, time-sensitive needs, combinable assets, established transactions and newly accessible openings', 'SUFFICIENT', IMPL, ['server/services/cash/discovery.ts', 'server/domain/opportunitySignals.ts', 'server/services/cash/triggers.ts'], vt('tests/cashDiscovery.test.ts'), 'Signal vocabulary + buckets + trigger buckets run on the cash tick.'),
  E('RS-DISC-02', s(111, 112, 113, 114), 'Both discovery of existing opportunities and construction of new ones; not restricted to established businesses', 'SUFFICIENT', IMPL, ['server/services/cash/construct.ts', 'server/services/cash/discovery.ts'], vt('tests/constructedHarvest.test.ts')),
  E('RS-DISC-03', s(115, 116), 'Global and cross-border discovery; language, currency, payment, logistics, regulation and access where material', 'SUFFICIENT', IMPL, ['server/services/cash/discovery.ts', 'server/services/industry/kernel.ts'], vt('tests/industryKernel.test.ts'), 'Jurisdiction read from the record (invariant 34); the funnel carries markets per discovery.'),
  E('RS-DISC-04', s(117, 118), 'Track source coverage, retrieval failures and limitations; access to results is not market knowledge', 'EXTENDED', IMPL, [MET, OPS, 'server/repos/commercialKnowledge.ts'], vt(JOURNEY, 'runs the funnel over a goal'), 'Report coverage: failing sources, unretrieved claims by state, and the explicit caveat.'),
  // ------------------------------------------------------------------ 6. funnel
  E('RS-FUN-01', range(119, 124), 'A multi-stage funnel: inexpensive broad screening, effort increasing as potential is supported', 'EXTENDED', IMPL, [FUN, OPS], vt(CORE, 'the research funnel')),
  E('RS-FUN-02', s(125, 126, 127), 'Process large volumes inexpensively; extract commercially relevant signals', 'EXTENDED', IMPL, [FUN, 'server/domain/opportunitySignals.ts'], vt(CORE, 'does not let thousands of signals')),
  E('RS-FUN-03', s(128), 'Recognise potential through multiple monetization mechanisms', 'EXTENDED', IMPL, [FUN, 'server/services/cash/monetization/commission.ts'], vt(CORE, 'deduplicates equivalent discoveries'), 'A discovery carries every mechanism; §49 commissioning keeps the rest.'),
  E('RS-FUN-04', s(129), 'Deduplicate equivalent or overlapping discoveries', 'EXTENDED', IMPL, [FUN, 'server/services/cash/duplicates.ts'], vt(CORE, 'deduplicates equivalent discoveries')),
  E('RS-FUN-05', s(130), 'Rank by current objectives and available resources', 'EXTENDED', IMPL, [FUN], vt(CORE, 'separates low potential'), 'The cut is the planning-slot-th pessimistic value among fitting discoveries.'),
  E('RS-FUN-06', s(131), 'Distinguish low potential from insufficient information', 'EXTENDED', IMPL, [FUN], vt(CORE, 'separates low potential from insufficient information')),
  E('RS-FUN-07', s(132, 133), 'How much research each deserves; questions prioritised by expected decision value', 'EXTENDED', IMPL, [FUN], vt(CORE, 'asks the question with the most decision value')),
  E('RS-FUN-08', s(134, 135), 'Defer what does not justify effort; reconsider deferred when conditions change', 'EXTENDED', IMPL, [FUN, OPS, 'server/repos/cashReconsideration.ts'], vt(CORE, 'reconsiders deferred discoveries'), 'Reopen goes through requestReconsideration (existing owner).'),
  E('RS-FUN-09', s(136), 'Retain exploration capacity for unfamiliar opportunities', 'EXTENDED', IMPL, [FUN], vt(CORE, 'keeps exploration capacity')),
  E('RS-FUN-10', s(137), 'Audit selected rejected or deprioritised opportunities', 'EXTENDED', IMPL, [FUN, OPS], vt(JOURNEY, 'runs the funnel over a goal')),
  E('RS-FUN-11', s(138, 139), 'No fixed percentages, quotas or unsupported thresholds; no elimination for not resembling past winners', 'EXTENDED', IMPL, [FUN], vt(CORE, 'keeps exploration capacity'), 'Cut read from the set; exploration from measured yield; familiarity never rejects.'),
  E('RS-FUN-12', s(140), 'Thousands of superficially promising signals do not consume equal expensive research', 'EXTENDED', IMPL, [FUN], vt(CORE, 'does not let thousands of signals')),
  E('RS-FUN-13', range(141, 149), 'Effort reflects potential, resource fit, importance, cost and time, evidence quality, urgency, reuse and opportunity cost', 'EXTENDED', IMPL, [FUN], vt(CORE, 'the research funnel'), 'regret × (1+reuse) / cost; fit-only questions only when fit is in doubt; earliest deadline first; capacity funds the highest value per minute (opportunity cost).'),
  E('RS-FUN-14', s(150, 151), 'Investigate the question most likely to change the decision; deepen only while information is worth it', 'EXTENDED', IMPL, [FUN], vt(CORE, 'asks the question with the most decision value')),
  E('RS-FUN-15', s(152), 'Use measured screening performance to improve allocation', 'EXTENDED', IMPL, [FUN, OPS], vt(CORE, 'measures screening performance per method')),
  // ------------------------------------------------------------------ 7. integrity
  E('RS-INT-01', range(153, 156), 'An integrity layer between raw information and trusted knowledge; claims qualified individually', 'EXTENDED', IMPL, [INT, 'server/services/research/gate.ts'], vt(CORE, 'research integrity')),
  E('RS-INT-02', range(157, 166), 'Consequential claims retain source, passage, retrieval and publication dates, market and conditions, verification history, contradictions, uncertainty and dependent decisions', 'SUFFICIENT', IMPL, ['server/services/research/gate.ts', 'server/services/research/contradictions.ts'], vt('tests/gateLaneFit.test.ts'), 'research_claims columns (source_url, evidence_excerpt, retrieved_at, source_date, geography/timeframe/population, contradiction_*, valid_until); dependents via conclusionsToReopen.'),
  E('RS-INT-03', range(167, 176), 'Distinguish observations, verified facts, calculations, inferences, estimates, assumptions, unknowns, discredited and outdated', 'EXTENDED', IMPL, [INT], vt(CORE, 'distinguishes observed, verified, calculated')),
  E('RS-INT-04', s(177), 'No unsupported conclusion enters trusted knowledge as fact', 'EXTENDED', IMPL, [INT], vt(CORE, 'scales verification with consequence')),
  E('RS-INT-05', range(178, 183), 'Advertised price ≠ willingness to pay; interest ≠ transaction; statistic ≠ accessible demand; capability ≠ arrangement; model estimate ≠ observed', 'EXTENDED', IMPL, [INT, 'server/domain/opportunitySignals.ts'], vt(CORE, 'refuses the five promotions')),
  E('RS-INT-06', range(184, 188), 'Verification scaled by consequence; independent review for consequential findings', 'EXTENDED', IMPL, [INT], vt(CORE, 'scales verification with consequence')),
  E('RS-INT-07', s(189, 190), 'Identify conflicting, outdated, duplicated information; reopen affected conclusions', 'EXTENDED', IMPL, [INT, 'server/services/research/replan.ts', 'server/services/cash/reconsider.ts'], vt(CORE, 'reopens exactly the conclusions')),
  E('RS-INT-08', s(191, 192), 'Protect against malicious instructions in retrieved material; external content is evidence, not authority', 'EXTENDED', IMPL, [INT, SRC], vt(CORE, 'treats retrieved content as evidence')),
  // ------------------------------------------------------------------ 8. modelling
  E('RS-MOD-01', range(193, 215), 'A structured opportunity model of the nineteen dimensions, to the extent evidence supports', 'EXTENDED', IMPL, [OMODEL, 'server/services/cash/engineCard.ts', OPS], vt(CORE, 'reads the engine card, keeps estimates apart')),
  E('RS-MOD-02', s(216, 217), 'How an opportunity changes with resources: marginal returns, saturation, capacity limits, diminishing returns', 'EXTENDED', IMPL, [ALLOC, AREAD], vt(CORE, 'stops an opportunity where its marginal return turns negative')),
  E('RS-MOD-03', s(218, 219), 'Quality is not binary; attractive at a limited scale ≠ attractive at the whole objective', 'EXTENDED', IMPL, [ALLOC, OMODEL], vt(CORE, 'stops an opportunity where its marginal return turns negative')),
  E('RS-MOD-04', s(220, 221), 'No invented return curves; bounded scenarios and explicit uncertainty', 'EXTENDED', IMPL, [AREAD, ALLOC], vt(JOURNEY, 'reads plan openings as bounded tranches')),
  E('RS-MOD-05', s(222), 'When evidence is insufficient, the most valuable next investigation or authorized test', 'EXTENDED', IMPL, [OMODEL, ALLOC, FUN], vt(CORE, 'reads the engine card, keeps estimates apart')),
  // ------------------------------------------------------------------ 9. portfolio
  E('RS-PORT-01', range(223, 226), 'Portfolio optimization is a general Brain planning capability, not isolated in research', 'EXTENDED', IMPL, [ALLOC, AREAD, 'server/services/goals/portfolio.ts', 'server/services/goals/plan.ts'], vt(JOURNEY, 'marginal allocation inside the goal plan')),
  E('RS-PORT-02', range(227, 232), 'Satisfy an objective through a combination where stronger; no assumption one opportunity must do it all; amounts from evidence', 'EXTENDED', IMPL, [ALLOC], vt(CORE, 'combines opportunities when the combination is stronger')),
  E('RS-PORT-03', s(233), 'Compare single and multi-opportunity arrangements', 'EXTENDED', IMPL, [ALLOC], vt(CORE, 'prefers a single opportunity')),
  E('RS-PORT-04', s(234, 235, 236), 'Attractive extent of each; allocate by marginal benefit; diminishing returns and capacity limits', 'EXTENDED', IMPL, [ALLOC], vt(CORE, 'stops an opportunity where its marginal return turns negative')),
  E('RS-PORT-05', s(237), 'Combine across industries, countries and business models', 'EXTENDED', IMPL, [ALLOC], vt(CORE, 'combines opportunities when the combination is stronger')),
  E('RS-PORT-06', s(238, 239, 240, 241), 'Shared channels, buyers, suppliers, overlapping demand, shared workers/tools/compute/delivery; no double-counting', 'EXTENDED', IMPL, [ALLOC], vt(CORE, 'combines opportunities when the combination is stronger'), 'Buyer pools and shared resources counted once; exclusions for the same deal under two framings.'),
  E('RS-PORT-07', s(242), 'Identify beneficial synergies', 'EXTENDED', IMPL, [ALLOC], vt(CORE, 'credits a shared-channel synergy once')),
  E('RS-PORT-08', s(243, 244), 'Cash timing and reinvestment; dependencies and sequencing', 'EXTENDED', IMPL, [ALLOC], vt(CORE, 'recycles capital')),
  E('RS-PORT-09', s(245, 246), 'Concentration and correlated failure; complete combined economics', 'EXTENDED', IMPL, [ALLOC], vt(CORE, 'credits a shared-channel synergy once')),
  E('RS-PORT-10', s(247, 248), 'Identify the unsatisfied remainder; automatically request research to satisfy it', 'EXTENDED', IMPL, [ALLOC, PNEEDS], vt(JOURNEY, 'sends the uncovered remainder')),
  E('RS-PORT-11', s(249), 'Reallocate when an opportunity becomes less attractive or underperforms', 'EXTENDED', IMPL, [ALLOC], vt(CORE, 'reallocates when an opportunity underperforms'), 'Every plan read re-allocates over the current evidence (planDue on EVIDENCE).'),
  E('RS-PORT-12', s(250, 251, 252), 'No forced diversification; partial opportunities kept; no forcing beyond attractive scale', 'EXTENDED', IMPL, [ALLOC], vt(CORE, 'prefers a single opportunity')),
  E('RS-PORT-13', s(253, 254), 'Mathematical optimization where inputs support it; commercial reasoning owns input validity', 'EXTENDED', IMPL, [ALLOC, AREAD], vt(JOURNEY, 'reads plan openings as bounded tranches'), 'Exact branch and bound (greedy, labelled, beyond EXACT_LIMIT); inputs only from the plan’s evidenced openings; unbounded inputs leave an opening unmodelled.'),
  E('RS-PORT-14', range(255, 257), 'Objectives without a monetary target; no placeholder revenue targets', 'EXTENDED', IMPL, [ALLOC, AREAD], vt(JOURNEY, 'a goal with no target gets no remainder')),
  E('RS-PORT-15', s(258), 'Integrated into the planning workflow, coordinator, candidate comparison, improvement and evaluation', 'EXTENDED', IMPL, ['server/services/goals/portfolio.ts', 'server/services/goals/plan.ts', PNEEDS, BENCH], vt(JOURNEY, 'marginal allocation inside the goal plan'), 'evaluateGoalPortfolio → stored on each plan reading → sendPortfolioNeeds; bench allocation cases.'),
  // ------------------------------------------------------------------ 10. continuous and on-demand
  E('RS-MODE-01', range(259, 269), 'Continuous economical background research: discovers, expands, screens, investigates selectively, maintains, accumulates, reconsiders', 'EXTENDED', IMPL, [OPS, 'server/services/russell/loop.ts', 'server/services/knowledge/pipeline.ts'], vt(JOURNEY, 'runs the funnel over a goal'), 'research-funnel Russell pass (hourly per goal, deferrable under pressure) beside the existing discovery and knowledge passes.'),
  E('RS-MODE-02', range(270, 277), 'On-demand: planning identifies gaps, requests targeted research, retrieves existing research, refreshes, investigates, resolves dependencies, reconsiders arrangements', 'SUFFICIENT', IMPL, ['server/services/planning/sessionPlanning.ts', 'server/mcp/planningTools.ts', PNEEDS], vt('tests/planningContinuation.test.ts'), 'brain_planning_research / continuation; plus the allocation remainder needs.'),
  E('RS-MODE-03', s(278, 279, 280), 'Both modes use the same records; no reconstruction of applicable knowledge; history not permanently current', 'EXTENDED', IMPL, [OPS, INT, 'server/services/research/coverageGate.ts'], vt(CORE, 'distinguishes observed, verified, calculated'), 'Same cash_needs/claims/opportunities; OUTDATED status; coverage gate refuses already-answered research.'),
  E('RS-MODE-04', range(281, 283), 'Prioritise a substantial planning request; resume continuous discovery when capacity frees; share resources', 'SUFFICIENT', IMPL, ['server/services/freeLane/capacity.ts', 'server/services/goals/researchAllocation.ts'], vt('tests/freeLaneCapacity.test.ts'), 'One controller (§86) and purpose shares; the funnel is deferrable optional work.'),
  // ------------------------------------------------------------------ 11. research-to-planning
  E('RS-R2P-01', range(284, 287), 'The connected workflow: discovery → screening → allocation → verification → investigation → models → portfolio → planning → review → improvement → repair → arrangement', 'EXTENDED', IMPL, [OPS, AREAD, PNEEDS, 'server/services/goals/plan.ts'], vt(JOURNEY)),
  E('RS-R2P-02', s(288, 289), 'Planning requests research at any stage; reviewers and improvers route gaps into investigation', 'SUFFICIENT', IMPL, ['server/services/planning/sessionPlanning.ts', 'server/domain/planningCycle.ts'], vt(CYCLE, 'return paths'), 'Planning-system return paths route a research finding to research.'),
  E('RS-R2P-03', s(290, 291, 292, 293), 'Findings update evidence, models and plan conclusions; ranking changes reopen selection; stronger combinations reconsidered; no appended reports', 'SUFFICIENT', IMPL, ['server/services/goals/plan.ts', 'server/services/planning/revisionModel.ts'], vt('tests/sessionPlanningPath.test.ts'), 'planDue(EVIDENCE) re-reads the plan, re-allocating; basisChanges → REPLAN_STALE.'),
  E('RS-R2P-04', s(294, 295), 'The coordinator keeps the original objective; research completion is not proof of executability', 'SUFFICIENT', IMPL, ['server/domain/sessionPlanning.ts'], vt('tests/sessionPlanningPath.test.ts')),
  // ------------------------------------------------------------------ 12. evaluation and improvement
  E('RS-EVAL-01', range(296, 313), 'Reuse the evaluation infrastructure; evaluate claims, qualification, unsupported entries, overlooked information, deprioritised opportunities, stale and contradictory evidence, duplicates, unnecessary investigation, ranking, modelling, portfolio, integration, usefulness', 'EXTENDED', IMPL, [BENCH, MET, SCORE], vt(CORE, 'passes every case, with no transfer gap'), 'researchReliability suite + report integrity figures (unsupported, stale, contested) + RESEARCH_DEFECT_RATE (wasted, missed).'),
  E('RS-EVAL-02', s(314, 315), 'Audit screened-out/deferred; expose weaknesses in discovery, retrieval, classification, monetization recognition or allocation', 'EXTENDED', IMPL, [OPS, SCORE, IMP], vt(JOURNEY, 'runs the funnel over a goal')),
  E('RS-EVAL-03', range(316, 319), 'Learn from each run; the whole process; group failures by mechanism; repair mechanisms not records', 'EXTENDED', IMPL, [SCORE, IMP, 'server/services/improvement/loop.ts'], vt(JOURNEY, 'runs the funnel over a goal'), 'MISSED:<rule> / WASTED:<method> mechanisms become one §87 weakness each.'),
  E('RS-EVAL-04', s(320, 321, 322, 323), 'Regression cases; unfamiliar markets; genuine improvement vs activity; more useful research with less work; corrections preserved', 'EXTENDED', IMPL, [BENCH, 'bench/researchReliability/cases.ts'], vt(CORE, 'passes every case, with no transfer gap'), 'Held-out accuracy and transfer gap are the measure; the READY-deferral defect found in development is a retained regression case.'),
  // ------------------------------------------------------------------ 13. glass ball
  E('RS-GLASS-01', s(324, 325, 326, 327, 328), 'Extend the glass-ball infrastructure; no separate observability system', 'EXTENDED', IMPL, [MET, 'server/domain/planningCycle.ts', TOOLS], vt(JOURNEY, 'exposes the report as an MCP tool'), 'Planning meter Figure kinds and GPU reading reused; a tool beside brain_planning_report.'),
  E('RS-GLASS-02', range(329, 350), 'Record sources, retrieval, coverage, signals, discoveries, screening decisions and reasons, priorities, evidence, contradictions, models, combinations, optimization decisions, requests, results, failures and repairs, time, queueing, utilisation, costs, throughput', 'EXTENDED', IMPL, [MET, OPS], vt(JOURNEY, 'runs the funnel over a goal')),
  E('RS-GLASS-03', s(351, 352), 'Consistent identifiers source → claim → discovery → decision → investigation → opportunity → portfolio → plan → outcome', 'EXTENDED', IMPL, [MET], vt(JOURNEY, 'runs the funnel over a goal')),
  E('RS-GLASS-04', s(353, 354), 'Observed / calculated / inferred / forecast / unknown kept distinct; every number traceable', 'EXTENDED', IMPL, [MET, INT], vt(JOURNEY, 'runs the funnel over a goal')),
  E('RS-GLASS-05', range(355, 372), 'Directly queryable answers to the sixteen questions; no log reading by the owner', 'EXTENDED', IMPL, [MET, OPS, TOOLS], vt(JOURNEY, 'runs the funnel over a goal')),
  // ------------------------------------------------------------------ 14. time, progress, compute
  E('RS-TIME-01', range(373, 388), 'Measure time per useful discovery, cost per qualified opportunity, throughput, verification, screening efficiency, audits, reuse, repair overhead, queueing, utilisation, charges, improvement', 'EXTENDED', IMPL, [MET], vt(JOURNEY, 'runs the funnel over a goal')),
  E('RS-TIME-02', s(389), 'The global economy is not a finite task with a completion percentage', 'EXTENDED', IMPL, [MET], vt(JOURNEY, 'runs the funnel over a goal')),
  E('RS-TIME-03', range(390, 397), 'Progress tracked separately: assignments, qualification, objectives, coverage, reliability, usefulness, implementation', 'EXTENDED', IMPL, [MET, 'server/domain/planningCycle.ts', `${DIR}/LEDGER.md`], vt(JOURNEY, 'runs the funnel over a goal'), 'Objectives: brain_planning_report; implementation: this ledger.'),
  E('RS-TIME-04', range(398, 402), 'Completion forecasts for bounded work from observed performance; compute what-ifs; nothing invented; smallest calibration when unmeasured', 'EXTENDED', IMPL, ['server/domain/planningCycle.ts', MET], vt(CYCLE, 'no performance data'), 'forecastCompletion (planning) covers research work kinds; moreComputeOf is UNKNOWN until three fragments are measured.'),
  // ------------------------------------------------------------------ 15. RunPod
  E('RS-GPU-01', range(403, 406), 'RunPod is the rented environment; inspect existing resources before replacements', 'SUFFICIENT', 'DOCUMENTED', [RP, POD, 'server/services/cheap/gpuStatus.ts'], WR, 'Read through brain_operator_capacity: standing continuous authorization $2.50/h, pod y7us619p8bi0to (A100) not running, GPU out of the lane.'),
  E('RS-GPU-02', range(407, 411), 'Most economical practical configuration; ~$0.50/h preference; dearer only when measured to pay', 'SUFFICIENT', 'DEMONSTRATED_RUN', [RP, 'scripts/runpod-bench.ts'], WR, 'Bench run 46401467902: A40 ($0.59/h) not ready in 30 min, L40 out of stock, $0.28 spent; the authorized A100 recipe stays (the only one measured serving). runpod-diagnose 46409556355 follows.'),
  E('RS-GPU-03', range(412, 421), 'Measure the combined workload, not one task', 'EXTENDED', IMPL, [MET, 'server/services/operator/resources.ts', 'server/services/freeLane/capacity.ts'], vt('tests/gpuCapacity.test.ts'), 'One lane controller across research, verification and planning; the bench runs seven Brain task kinds.'),
  E('RS-GPU-04', range(422, 426), 'CPU/deterministic/lightweight first, capable inference where needed, Opus via subscription, no mandatory paid API, scale up for big objectives', 'SUFFICIENT', IMPL, ['server/services/bins/routing.ts', 'server/services/cheap/runpod.ts'], vt(CYCLE, 'with measured durations'), 'Funnel, integrity and allocation are deterministic code; nothing added calls a model.'),
  E('RS-GPU-05', range(427, 438), 'Shared compute allocation, prioritisation, serving, authenticated connections, storage, checkpointing, recovery, health, telemetry, cost, idle management', 'SUFFICIENT', IMPL, [POD, RP, 'server/services/cheap/gpuStatus.ts'], vt('tests/runpodPod.test.ts')),
  E('RS-GPU-06', s(439, 440, 441), 'No GPU per role; charges kept apart; records and work survive a stopped pod', 'SUFFICIENT', IMPL, [POD, MET], vt(CYCLE, 'keeps actual charges apart')),
  E('RS-GPU-07', s(442, 443, 444), 'No paid provisioning without existing authorization; otherwise present configuration and action; continue independent work', 'PROCESS', 'DOCUMENTED', [WR], WR, 'Only the bench under the standing §121 rate authorization (one temporary card ≤ $0.85/h).'),
  // ------------------------------------------------------------------ 16. custom responsibilities
  E('RS-CUSTOM-01', range(445, 463), 'Custom logic: discovery, signals, monetization, screening, allocation, qualification, integrity, relationships, modelling, portfolio integration, feedback, routing, measurement, evaluation, continuation', 'EXTENDED', IMPL, [FUN, INT, ALLOC, AREAD, OMODEL, MET, OPS, SCORE], vt(JOURNEY)),
  E('RS-CUSTOM-02', range(464, 467), 'Installing repositories supplies none of it; reuse Brain; smallest coherent path; no unnecessary expansion', 'PROCESS', 'DOCUMENTED', [WR], WR, 'No migration, no new service, no new table.'),
  // ------------------------------------------------------------------ 17. acceptance
  E('RS-ACC-01', range(468, 471), 'Demonstrate the integrated workflow with representative assignments', 'EXTENDED', IMPL, [OPS, AREAD], vt(JOURNEY)),
  E('RS-ACC-02', s(472, 473, 474, 475, 476, 477, 478), 'Discover unfamiliar, broad without deep investigation, advance, preserve uncertain, reject unsupported, audit missed, investigate gaps', 'EXTENDED', IMPL, [FUN, INT, OPS], vt(CORE, 'passes every case, with no transfer gap')),
  E('RS-ACC-03', s(479, 480, 481, 482, 483, 484, 485, 486), 'Quantified models, capacity and diminishing returns, combine, single when better, remainder researched automatically, no double-counting, no-target objectives', 'EXTENDED', IMPL, [ALLOC, AREAD, PNEEDS], vt(JOURNEY, 'marginal allocation inside the goal plan')),
  E('RS-ACC-04', s(487, 488, 489, 490), 'Reuse research, obtain new research, send findings into planning, reopen on evidence change', 'EXTENDED', IMPL, [PNEEDS, INT, 'server/services/goals/plan.ts'], vt(JOURNEY, 'sends the uncovered remainder')),
  E('RS-ACC-05', s(491, 492), 'Detect and repair recurring research defects; improvements transfer to unfamiliar requests', 'EXTENDED', IMPL, [SCORE, IMP, BENCH], vt(CORE, 'passes every case, with no transfer gap')),
  E('RS-ACC-06', s(493), 'Recover interrupted work', 'SUFFICIENT', IMPL, ['server/repos/workQueue.ts', OPS], vt('tests/planningContinuation.test.ts'), 'Leases return unfinished work; funnel passes are derived from rows each time, so an interrupted pass is simply run again.'),
  E('RS-ACC-07', s(494, 495, 496), 'Traceable reports; measure time, compute, cost, usefulness; supported forecasts when data suffices', 'EXTENDED', IMPL, [MET, OPS], vt(JOURNEY, 'runs the funnel over a goal')),
  E('RS-ACC-08', s(497, 498, 499), 'Valid and flawed cases; held-out unfamiliar cases; synthetic conditions are not commercial evidence', 'EXTENDED', IMPL, [BENCH, 'bench/researchReliability/cases.ts'], vt(CORE, 'passes every case, with no transfer gap')),
  E('RS-ACC-09', s(500, 501, 502), 'Usefulness of the whole operation measured; completion only on evidence the integrated workflow performs', 'PROCESS', IMPL, [`${DIR}/LEDGER.md`, MET], vt(LEDGER_T), 'Production verification recorded in the work record after release.'),
  // ------------------------------------------------------------------ 18. execution discipline
  E('RS-EXEC-01', range(503, 511), 'Preserve and map first; connect the cycle before volume; measure early; reuse evidence; avoid redundant research and repeated failed strategies', 'PROCESS', 'DOCUMENTED', [WR], WR),
  E('RS-EXEC-02', s(512, 513, 514), 'Do not stop at recommendations; do not wait idle; no new approval requirements', 'PROCESS', 'DOCUMENTED', [WR], WR),
  E('RS-EXEC-03', s(515, 516, 517), 'Research ≠ proposed action ≠ authorized execution; no outreach, commitments, purchases or accounts', 'PROCESS', 'DOCUMENTED', [WR], WR, 'Nothing here sends, buys or commits; audits and reopenings only re-examine records.'),
  E('RS-EXEC-04', range(518, 531), 'Maintain ledger and record; the final report’s contents; one coordinated operation', 'PROCESS', IMPL, [`${DIR}/LEDGER.md`, WR], vt(LEDGER_T, 'work record')),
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
        constraints: ['Extend the existing owner; no parallel scheduler, database, evaluator or coordinator (assignment §2: extend existing owners).'],
        dependsOn: [],
        interactsWith: [],
        existing: { paths: e.owner, evidence: `${e.assessment} (${e.evidenceKind}): ${e.evidence}${e.note ? ` — ${e.note}` : ''}` },
        missingWork: '',
        paths: [],
        verification: [{ kind: 'PROBE' as const, probe: `rs.${e.key.toLowerCase()}`, statement: e.evidence }],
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
    '# Research-system assignment — requirements ledger',
    '',
    `Generated by \`npx tsx scripts/program-map-research-system.ts --write\` from \`release-01.md\` (sha256 \`${sha256(source)}\`). Do not edit by hand: change the generator's table and regenerate; \`tests/researchSystemLedger.test.ts\` refuses drift and any source item no requirement cites.`,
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
