/**
 * The existing systems the engineering survey is responsible for (release 02, §4), and the measured
 * capability of each engineering route — the basis for every prediction it records (§8).
 *
 * A system is named by where its governing objective is written, the code that implements it, the
 * benchmark suites and workflows that exercise it, and words that tie Brain's own records to it. The
 * survey reads all of them; nothing here states what is wrong with a system.
 */

export interface SystemSpec {
  id: string;
  name: string;
  /** Governing objective documents, most authoritative first (`file#N` is section N of the architecture record). */
  objectives: string[];
  /** Code that implements it. */
  code: string[];
  /** Benchmark suites (scripts/bench.ts) that measure it. */
  suites: string[];
  /** GitHub workflow names that run it. */
  workflows: string[];
  /** Words that tie a Brain record (deficiency, finding, engineering outcome, pool) to this system. */
  keywords: RegExp;
}

export const SYSTEMS: SystemSpec[] = [
  {
    id: 'planning',
    name: 'Planning glass ball',
    objectives: ['objectives/programs/planning-system/release-04.md', 'objectives/programs/planning-system/release-03.md', 'objectives/programs/planning-system/release-01.md'],
    code: ['server/services/planning', 'server/services/goals', 'server/services/planner.ts', 'server/services/scenario'],
    suites: ['planningReliability', 'feasibility', 'planSpeed'],
    workflows: ['Goals', 'Bench'],
    keywords: /\b(plan|planning|goal plan|feasib|planSpeed|reach|pathway|scenario)\b/i,
  },
  {
    id: 'opportunity',
    name: 'Opportunity glass ball',
    objectives: ['docs/OPPORTUNITY-INTELLIGENCE-PLAN.md', 'objectives/programs/planning-system/release-02.md'],
    code: ['server/services/cash', 'server/services/industry', 'server/services/dealflow', 'server/services/russell'],
    suites: [],
    workflows: ['Goals'],
    keywords: /\b(opportunit|opening|discovery|industry|cash|candidate|russell|moot)\b/i,
  },
  {
    id: 'referee',
    name: 'Independent referee',
    objectives: ['objectives/programs/instruction-fidelity/release-02.md', 'objectives/programs/instruction-fidelity/release-03.md'],
    code: ['server/services/intent', 'server/services/audit'],
    suites: [],
    workflows: [],
    keywords: /\b(referee|judge|claim|intent|requirement|verdict)\b/i,
  },
  {
    id: 'instruction-fidelity',
    name: 'Instruction-fidelity system',
    objectives: ['objectives/programs/instruction-fidelity/release-01.md', 'objectives/programs/instruction-fidelity/release-03.md'],
    code: ['server/services/intent', '.claude/hooks', 'scripts/intent.ts'],
    suites: [],
    workflows: [],
    keywords: /\b(intent|owner'?s words|ledger|instruction|fidelity|requirement)\b/i,
  },
  {
    id: 'failure-memory',
    name: 'Failure memory and correction',
    objectives: ['objectives/programs/failure-prevention/release-01.md'],
    code: ['server/services/failureMemory', 'server/services/improvement', 'server/services/operator/director.ts'],
    suites: [],
    workflows: ['Engineering cycle'],
    keywords: /\b(failure memory|recur|KEPT_NO_EFFECT|REVERTED|repair|improvement|lesson)\b/i,
  },
  {
    id: 'scheduling',
    name: 'Scheduling and execution',
    objectives: ['objectives/programs/execution-reliability/release-01.md'],
    code: ['server/services/dispatch', 'server/services/queue', 'server/services/fleet', 'server/services/freeLane', 'server/services/engineering/watchdog.ts', 'server/services/capacity'],
    suites: ['mootRequests'],
    workflows: ['Dispatch diagnose'],
    keywords: /\b(dispatch|queue|routine|surface|pool|capacity|idle|lease|free lane|FREE_LANE|GPU|slot|connection)\b/i,
  },
  {
    id: 'coordinator',
    name: 'Coordinator',
    objectives: ['objectives/programs/coordinator/release-02.md', 'objectives/programs/coordinator/release-01.md'],
    code: ['server/services/coordinator'],
    suites: [],
    workflows: [],
    keywords: /\b(coordinator|handoff|owner report|status event|cadence)\b/i,
  },
  {
    id: 'research',
    name: 'Research toolkit',
    objectives: ['objectives/programs/research-system/release-06.md', 'objectives/programs/research-system/release-05.md', 'objectives/programs/research-system/release-01.md'],
    code: ['server/services/research', 'server/services/sources', 'server/services/knowledge'],
    suites: ['researchToolkit', 'researchReliability'],
    workflows: [],
    keywords: /\b(research|fragment|source|citation|packet|claim|evidence lane)\b/i,
  },
  {
    id: 'black-box',
    name: 'Black-box evaluation',
    objectives: ['docs/ARCHITECTURE-RECORD.md#111', 'docs/ARCHITECTURE-RECORD.md#87', 'docs/evolution/CHECKPOINT-8H-2026-11-16.md'],
    code: ['server/services/evolution', 'bench', 'scripts/bench.ts', 'scripts/evolution.ts'],
    suites: [],
    workflows: ['Evolution eval', 'Bench'],
    keywords: /\b(evolution|benchmark|suite|hidden case|evaluator|baseline|experiment)\b/i,
  },
  {
    id: 'engineering',
    name: 'Engineering infrastructure',
    objectives: ['objectives/programs/autonomous-engineering/release-02.md', 'objectives/programs/autonomous-engineering/release-01.md'],
    code: ['server/services/factory', 'server/services/operator', '.github/workflows', 'scripts/release-wait.ts', 'bench/engineering'],
    suites: [],
    workflows: ['Deploy', 'Postgres suite', 'Factory release', 'Engineering cycle', 'Engineering watch', 'Production guard'],
    keywords: /\b(factory|release|deploy|merge|rollback|campaign|pull request|CI|gate|engineering)\b/i,
  },
  {
    id: 'integrations',
    name: 'Integrations between systems',
    objectives: ['objectives/programs/brain-architecture/release-01.md'],
    code: ['server/services/integrations', 'server/services/bridge', 'server/mcp'],
    suites: [],
    workflows: ['Admin'],
    keywords: /\b(integration|connector|credential|consum|handoff|downstream|bridge)\b/i,
  },
];

/**
 * What each engineering route has measured, with its source — the basis of every prediction. No
 * percentage is stated that a count does not show.
 */
export const ROUTE_CAPABILITY = {
  WATCH: {
    demonstrated: ['diagnose and correct a failing benchmark case on Brain itself (4 of 6 delivered branches passed public acceptance)', 'change approach after a failed attempt (lane/method rotation)'],
    unproven: ['a fix that survives independent checks (0 of 4 delivered fixes survived: tsc, hidden general case, transitive world test)', 'work without a benchmark case to judge it'],
    medianMinutes: 21,
    basis: 'release 01 MEASUREMENTS.md: watch method A 2/3 (gpu, 29.1 min) and 2/3 (free, 13.1 min) on the public acceptance; ACCEPTANCE-CHANGES AC-3..AC-5: none of the delivered fixes survived independent checks',
    expects: 'UNCERTAIN' as const,
  },
  FACTORY: {
    demonstrated: ['commission, build and merge a change from a diagnosis (227 campaigns, 130 merged)'],
    unproven: ['meet its own acceptance before merge (101 of 130 merged with an unmet condition)', 'verify the outcome on production (52 of 227 verified, and only by /healthz)'],
    medianMinutes: 405,
    basis: 'factory-delegation audit 2026-12-02 (235 PRs) and the ENGINEERING_CYCLE reading eev_67e63b70f3a649858bba (cycle median 6.757 h)',
    expects: 'UNCERTAIN' as const,
  },
  EXPERIMENT: {
    demonstrated: [],
    unproven: ['whether the gap is real and what owns it'],
    medianMinutes: 60,
    basis: 'no measured history: an experiment establishes it',
    expects: 'UNCERTAIN' as const,
  },
  OWNER: {
    demonstrated: [],
    unproven: ['nothing the system can do changes it'],
    medianMinutes: 0,
    basis: 'a rule-11 owner-only action',
    expects: 'NO' as const,
  },
};
