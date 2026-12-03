/**
 * The in-process orchestrator decides a packet's terminal state with
 * `outcomeFor`, the single owner of what a judge's verdict means for a packet.
 *
 * Reproduces OPERATOR:CAPABILITY_BELOW_TARGET:87dfb2f3321c90fe — research
 * rounds closed ABANDONED with no readable report — at its in-process source:
 * `synthesizeAndAudit` filed a report, took the judge's verdict, and then wrote
 * `AWAITING_REPAIR` for every verdict other than PASS / READY_FOR_SYNTHESIS /
 * READY_TO_FREEZE with an inline rule of its own. So a KEEP verdict (which
 * `outcomeFor` counts as advancing) and a non-advancing verdict on a packet
 * authorized to RECORD_GAPS with nothing left to repair (which `outcomeFor`
 * files as COMPLETE_WITH_GAPS) both ended parked, non-terminal, on an empty
 * queue — the state the packet runner's empty-queue guard then turns into
 * NEEDS_HUMAN, which discovery closes as ABANDONED.
 *
 * The scripted worker below is the harness from tests/research.test.ts, cut to
 * what a small packet whose every fragment is accepted needs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown, type TestProject } from './helpers.ts';
import type {
  AIProvider,
  AuditRequest,
  AuditResponse,
  ChatResponse,
  ProviderStatus,
  ResearchRequest,
  ResearchResponse,
} from '../server/providers/types.ts';
import { getOrchestration, updateOrchestration } from '../server/repos/research.ts';
import { startResearch, runOrchestration } from '../server/services/research/orchestrator.ts';
import { whenExtractionIdle } from '../server/services/documents/queue.ts';

let fixture: TestProject;

beforeEach(async () => {
  fixture = await freshProject();
});
afterEach(async () => {
  await teardown();
});

function fence(value: unknown): string {
  return `Here is the result.\n\n\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``;
}

interface PlannedFragmentInput {
  key: string;
  question?: string;
  requiredEvidence?: string[];
  minIndependentSources?: number;
  dependsOn?: string[];
}

/**
 * The plan pass now returns the boundary and the requirement graph; fragments
 * are derived from the gaps. In these tests the project starts empty, so every
 * requirement is a gap and each one becomes exactly one fragment — which keeps
 * the fragment keys predictable while exercising the real derivation path.
 */
function plan(fragments: PlannedFragmentInput[] | number = 5): unknown {
  const list: PlannedFragmentInput[] =
    typeof fragments === 'number'
      ? Array.from({ length: fragments }, (_v, index) => ({ key: `fragment-${index + 1}` }))
      : fragments;
  return {
    boundary: {
      primaryQuestion: 'How is custody transfer recognised across distressed asset classes?',
      decisionSupported: 'Whether routing can rely on a single recognition point.',
      audience: 'The World Model layer',
      includedSubjects: ['custody transfer', 'control'],
      excludedSubjects: ['tax treatment'],
      geography: 'United States',
      timeframe: '2023',
      population: 'B2B firms with a sales team',
      definitions: [
        { term: 'Outsourced SDR', definition: 'An external firm booking qualified meetings.' },
      ],
      requiredComparisons: [],
      requiredCalculations: [],
      expectedOutput: 'A layer report with the recognised moment for each regime.',
      requiredConfidence: 'Sourced to primary law.',
      acceptableUncertainty: 'Regimes with no published rule may be reported as unknown.',
      prohibitedAssumptions: ['That control and ownership pass together.'],
      sourceConstraints: [],
      completionStandard: 'Every regime surveyed has a sourced recognition point or a stated gap.',
      ambiguities: [],
    },
    requirements: list.map((fragment) => ({
      key: fragment.key,
      statement: fragment.question ?? `What does the record show about ${fragment.key}?`,
      necessity: 'MANDATORY',
      kind: 'RESEARCH',
      rationale: 'The layer cannot represent custody transfer without it.',
      requiredEvidence: fragment.requiredEvidence ?? ['official statistics'],
      completionCriteria: ['a figure with its definition', 'the measurement date'],
      dependsOn: fragment.dependsOn ?? [],
      owningLayer: '',
    })),
  };
}

interface ClaimInput {
  claim: string;
  url?: string | null;
  excerpt?: string | null;
  lane?: string;
  derived?: boolean;
  derivedFrom?: string[];
  /**
   * What kind of thing the claim asserts, which is what decides how much
   * corroboration it needs (§14). `SOURCED_FACT` — one authoritative primary
   * source is enough — is the default and the common case; `SELF_REPORT` is an
   * organisation describing itself, which establishes what it says and not
   * whether it is true, so it needs a source independent of that organisation.
   */
  type?: 'SOURCED_FACT' | 'SELF_REPORT' | 'QUOTATION' | 'FORECAST';
}

function claims(list: ClaimInput[]): unknown {
  return {
    searchQueries: ['site:bls.gov telemarketers employment'],
    claims: list.map((entry) => ({
      claim: entry.claim,
      claimType: entry.type ?? 'SOURCED_FACT',
      // The lane **id**, which is what coverage counts by. The declared lane's
      // description is prose; its id is the key, and a claim names the key.
      evidenceLane: entry.lane ?? 'official_statistics',
      sourceUrl: entry.url === undefined ? 'https://www.bls.gov/oes/current/oes419041.htm' : entry.url,
      sourceTitle: 'Occupational Employment and Wage Statistics',
      sourcePublisher: 'Bureau of Labor Statistics',
      sourceDate: '2024-04-03',
      evidenceExcerpt: entry.excerpt === undefined ? 'Employment: 81,580' : entry.excerpt,
      evidenceLocator: 'National estimates table, row 1',
      retrievedAt: '2025-01-05',
      confidence: 0.8,
      derived: entry.derived ?? false,
      derivedFrom: entry.derivedFrom ?? [],
    })),
    unresolved: [],
    notes: '',
  };
}

interface VerdictInput {
  supports?: boolean;
  scope?: Partial<Record<'geography' | 'timeframe' | 'population' | 'definitions', string>>;
  contradiction?: string;
  note?: string;
}

function verification(count: number, overrides: Record<number, VerdictInput> = {}, sufficiency = 'SUFFICIENT'): unknown {
  return {
    claimVerdicts: Array.from({ length: count }, (_v, index) => {
      const override = overrides[index] ?? {};
      return {
        claimIndex: index,
        supportsClaim: override.supports ?? true,
        scopeMatch: {
          geography: override.scope?.geography ?? 'MATCH',
          timeframe: override.scope?.timeframe ?? 'MATCH',
          population: override.scope?.population ?? 'MATCH',
          definitions: override.scope?.definitions ?? 'MATCH',
        },
        // Every dimension the fragment declares needs the value it was judged
        // against. The submission is refused without it, which is the whole
        // point: a blank used to be storable and it destroyed good claims.
        scopeBasis: {
          geography: 'Judged against the geography this fragment declares.',
          timeframe: 'Judged against the timeframe this fragment declares.',
          population: 'Judged against the population this fragment declares.',
          definitions: 'Judged against the definitions this fragment declares.',
        },
        contradictionState: override.contradiction ?? 'UNCHALLENGED',
        note: override.note ?? 'The table states this directly.',
      };
    }),
    sufficiency,
    missingLanes: [],
    unresolvedGaps: [],
    reasoning: 'Every lane has two independent publishers.',
  };
}

const REPORT = [
  '# Layer report',
  '',
  'The record establishes the following, each traceable to its source in the ledger below.',
  'Where the evidence does not exist, this report says so rather than estimating around it.',
  '',
  'Employment in the occupation is measured annually by the statistical agency, and the figure',
  'is published with its definition and its measurement date. The definition is broader than the',
  'population this layer cares about, which is stated plainly rather than adjusted away.',
  '',
  'Nothing here rests on an unsourced calculation.',
].join('\n');

function synthesis(): unknown {
  return {
    report: REPORT,
    citedClaimIds: [],
    unresolvedGaps: ['The B2B share of the occupation is not separately published.'],
  };
}

// The audit engine's own contract, unchanged by this checkpoint: snake_case
// keys, exact enums, and every field required.
const AUDIT_JUDGE = {
  verdict: 'PASS',
  summary: 'The report is sourced throughout and states its gaps.',
  confidence: 0.8,
  gap_classifications: [],
  foundational_gap_count: 0,
  targeted_research_runs_required: 0,
  blocking_dependencies: [],
  required_patches: [],
  other_layer_handoffs: [],
  synthesis_ready: false,
  freeze_ready: false,
  next_action: 'Review the report and decide whether to expand the layer.',
};

const AUDIT_PRIMARY = {
  assignment_satisfied: 'YES',
  requirement_findings: [],
  structural_findings: [],
  boundary_findings: [],
  consistency_findings: [],
  candidate_gaps: [],
  notes: '',
};

const AUDIT_ADVERSARIAL = { attacks: [], strongest_reason_not_to_advance: '' };

/**
 * A worker that answers every pass of a one-fragment packet, and whose judge
 * returns the verdict under test.
 */
class ScriptedWorker implements AIProvider {
  readonly name = 'mock';
  constructor(private readonly judgeVerdict: string) {}

  #kind(prompt: string): string {
    if (prompt.startsWith('You are working out what a research assignment')) return 'PLAN';
    if (prompt.startsWith('You are checking')) return 'VERIFICATION';
    if (prompt.startsWith('You are writing the layer report')) return 'SYNTHESIS';
    return 'RESEARCH';
  }

  async runResearch(request: ResearchRequest): Promise<ResearchResponse> {
    const kind = this.#kind(request.prompt);
    const keys = [...request.prompt.matchAll(/^FRAGMENT: (\S+)$/gm)].map((match) => match[1]!);
    const answer = (key: string) =>
      claims([
        { claim: `Fact A for ${key}.` },
        { claim: `Fact B for ${key}.`, url: 'https://www.census.gov/programs-surveys/susb.html' },
      ]);
    if (kind === 'RESEARCH' && keys.length > 1) {
      const fragments = keys.map((key) => ({ fragmentKey: key, ...(answer(key) as Record<string, unknown>) }));
      return { text: fence({ fragments }), externalResponseId: 'job_test', model: null };
    }
    const value =
      kind === 'PLAN'
        ? plan(3)
        : kind === 'SYNTHESIS'
          ? synthesis()
          : kind === 'VERIFICATION'
            ? verification(2)
            : answer(keys[0] ?? 'unknown');
    return { text: fence(value), externalResponseId: 'job_test', model: null };
  }

  async audit(request: AuditRequest): Promise<AuditResponse> {
    const passKey = /^BRAIN AUDIT PASS: (\w+)/m.exec(request.prompt)?.[1] ?? 'JUDGE';
    if (passKey === 'PRIMARY' || passKey === 'EXTRACTION') {
      return { text: fence(AUDIT_PRIMARY), externalResponseId: null };
    }
    if (passKey === 'ADVERSARIAL') return { text: fence(AUDIT_ADVERSARIAL), externalResponseId: null };
    const wantsMore = this.judgeVerdict === 'MORE_RESEARCH';
    return {
      text: fence({
        ...AUDIT_JUDGE,
        verdict: this.judgeVerdict,
        // A judge asking for more must name the question (the audit pipeline
        // refuses one that does not), and this one does.
        ...(wantsMore
          ? {
              gap_classifications: [
                {
                  classification: 'TARGETED_RESEARCH_GAP',
                  title: 'B2B share of the occupation',
                  detail: 'The B2B share of the occupation is not separately published.',
                  justification: 'The layer cannot size the population without it.',
                  research_question: 'What share of the occupation works in B2B sales?',
                },
              ],
              targeted_research_runs_required: 1,
            }
          : {}),
      }),
      externalResponseId: null,
    };
  }

  async chat(): Promise<ChatResponse> {
    throw new Error('not used');
  }

  getStatus(): ProviderStatus {
    return {
      name: this.name,
      available: true,
      reason: 'scripted for tests',
      model: null,
      capabilities: { chat: false, research: true, audit: true },
      placeholder: false,
    };
  }
}

async function run(verdict: string, recordGaps: boolean) {
  const orchestration = await startResearch({
    layerId: (await fixture.layerByName('World Model')).id,
    title: 'How custody transfer is recognised',
    assignment: 'Establish how custody transfer is recognised across distressed asset classes.',
  });
  if (recordGaps) await updateOrchestration(orchestration.id, { unresolvedGapPolicy: 'RECORD_GAPS' });
  const outcome = await runOrchestration(orchestration.id, { provider: new ScriptedWorker(verdict) });
  await whenExtractionIdle();
  return { outcome, after: (await getOrchestration(orchestration.id))! };
}

describe('the in-process orchestrator ends a packet where outcomeFor says it ends', () => {
  it('files a KEEP verdict as COMPLETE, not as a repair nobody will mint', async () => {
    const { outcome, after } = await run('KEEP', false);
    expect(outcome.verdict).toBe('KEEP');
    expect(outcome.documentId).toBeTruthy();
    expect(after.status).toBe('COMPLETE');
  });

  it('files a RECORD_GAPS packet the judge wanted more from, with nothing left to repair, as COMPLETE_WITH_GAPS with its report readable', async () => {
    const { outcome, after } = await run('MORE_RESEARCH', true);
    expect(outcome.verdict).toBe('MORE_RESEARCH');
    expect(after.status).toBe('COMPLETE_WITH_GAPS');
    expect(after.documentId).toBeTruthy();
    expect(outcome.documentId).toBe(after.documentId);
    expect(after.completedAt).toBeTruthy();
  });

  it('still stops an unauthorized packet for a person, with its reason, instead of filing it short', async () => {
    const { outcome, after } = await run('MORE_RESEARCH', false);
    expect(outcome.verdict).toBe('MORE_RESEARCH');
    expect(after.status).toBe('NEEDS_HUMAN');
    expect(after.failureReason).toMatch(/MORE_RESEARCH/);
    expect(after.documentId).toBeTruthy();
  });

  it('leaves a PASS verdict COMPLETE', async () => {
    const { after } = await run('PASS', false);
    expect(after.status).toBe('COMPLETE');
  });
});
