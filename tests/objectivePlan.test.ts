/**
 * G-1: a goal with no cash target is planned — interpreted, given four or more
 * strategies that differ in mechanism, critiqued independently, revised once,
 * and decided by code. The model is a deterministic fake injected per test.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createWorkstream, linkWorkstream, listWorkstreamEvents, supersedeLink } from '../server/repos/register.ts';
import { latestObjectiveReading } from '../server/repos/objectiveReadings.ts';
import { setGoalTerms, startGoalExecution } from '../server/repos/goals.ts';
import {
  advanceObjectivePlans,
  codeFindings,
  critiquePrompt,
  decideObjective,
  generatePrompt,
  interpretObjective,
  OBJECTIVE_REFRESH_MS,
  parseStrategy,
  planObjective,
  revisePrompt,
  type ObjectiveModel,
  type ObjectiveRole,
} from '../server/services/goals/objectivePlan.ts';
import { getCandidate, transitionCandidate } from '../server/repos/russellCandidates.ts';

let projectId = '';
const now = new Date('2026-11-14T12:00:00.000Z');

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
});

async function goal(intent: string, outcome: string | null = null): Promise<string> {
  const g = await createWorkstream({ projectId, title: intent.slice(0, 60), intent, purpose: 'CAPABILITY', createdByUserId: null });
  if (outcome) await getDb().run('UPDATE workstreams SET outcome = ? WHERE id = ?', [outcome, g.id]);
  return g.id;
}

interface Spec {
  name: string;
  mechanism: string;
  cost?: [number, number];
  days?: [number, number];
  brokenDependency?: boolean;
  evidence?: number;
  guesses?: number;
}

function strategy(s: Spec, intentRef: string, key?: string): Record<string, unknown> {
  return {
    ...(key ? { key } : {}),
    name: s.name,
    mechanism: s.mechanism,
    summary: `${s.name}.`,
    steps: [
      { id: '1', action: 'find the first customers', dependsOn: [], days: 3 },
      { id: '2', action: 'deliver the first job', dependsOn: s.brokenDependency ? ['9'] : ['1'], days: 5 },
    ],
    resources: ['owner time'],
    timeDays: { low: s.days?.[0] ?? 20, high: s.days?.[1] ?? 60 },
    costUsd: { low: s.cost?.[0] ?? 500, high: s.cost?.[1] ?? 3000 },
    risks: ['demand is thinner than hoped'],
    assumptions: [
      ...Array.from({ length: s.evidence ?? 2 }, (_, i) => ({ statement: `the owner wants this (${i})`, basis: 'EVIDENCE', source: intentRef })),
      ...Array.from({ length: s.guesses ?? 1 }, (_, i) => ({ statement: `customers will pay a market rate (${i})`, basis: 'ASSUMPTION' })),
      { statement: 'a fabricated survey says so', basis: 'EVIDENCE', source: 'survey:made-up' },
    ],
    wouldChange: ['a quote from three local buyers'],
    killCriteria: ['no paying customer within 30 days'],
  };
}

const FIVE: Spec[] = [
  { name: 'Acquire an existing operator', mechanism: 'buy a small running company with its customer book and staff' },
  { name: 'Subcontract crews', mechanism: 'sell contracts and subcontract every job to independent crews', brokenDependency: true },
  { name: 'Commercial contracts', mechanism: 'win recurring office building contracts through facility managers' },
  { name: 'Franchise', mechanism: 'license an established franchise brand and its booking system' },
  { name: 'Same thing again', mechanism: 'buy a small running company with its customer book and staff' },
];

/** A fake lane: strategist, critic and reviser answer from fixed scripts, and every call is counted. */
function fakeModel(script: { generate: (intentRef: string) => string; critique?: (keys: string[], round: number) => string; revise?: (keys: string[], intentRef: string) => string }) {
  const calls: { role: ObjectiveRole; prompt: string }[] = [];
  let critiques = 0;
  const model: ObjectiveModel = async (role, _system, prompt) => {
    calls.push({ role, prompt });
    // Cite a linked record when the goal has one (real evidence), else the owner's intent (which is not evidence, review F8).
    const intentRef = /(link:PASSAGE:[a-z0-9_]+)/i.exec(prompt)?.[1] ?? /(goal:[a-z0-9_]+:intent)/i.exec(prompt)?.[1] ?? 'none';
    const keys = [...prompt.matchAll(/^- (S\d+) \|/gm)].map((m) => m[1]!);
    if (role === 'STRATEGIST') return script.generate(intentRef);
    if (role === 'CRITIC') return (script.critique ?? (() => '{"findings":[]}'))(keys, ++critiques);
    return (script.revise ?? (() => '{"strategies":[]}'))(keys, intentRef);
  };
  return { model, calls };
}

describe('interpretation', () => {
  it('keeps the stated SaaS bill reduction out of the sales-plan frame', async () => {
    // Production reading gor_74fa1bb849754e81b958 named an industry as context for the bill.
    const owner = 'Within 45 days, cut the monthly cloud bill of a three-person SaaS company from $9,000 to under $5,000 without letting uptime fall below 99.9%.';
    const interp = interpretObjective({ title: owner, intent: owner, outcome: null, dueAt: null }, now);
    const candidate = parseStrategy({
      name: 'Operating cost test',
      mechanism: 'Compare recurring operating costs',
      steps: [{ id: '1', action: 'Measure current operating costs', dependsOn: [], days: 1 }],
      timeDays: { low: 1, high: 1 },
      costUsd: { low: 0, high: 0 },
      assumptions: [{ statement: 'Current operating costs can be measured', basis: 'ASSUMPTION' }],
      killCriteria: ['Stop if cost measurement is unavailable'],
    }, new Set(), 'S1')!;
    expect(interp.industry).toBe('three-person saas');
    expect(interp.commercial).toBe(false);
    expect(interp.target).toBeNull();
    expect(generatePrompt(interp, [], [], 4)).not.toContain('Give each strategy its economics');
    const findings = codeFindings(candidate, interp);
    expect(findings).not.toContainEqual(expect.objectContaining({ kind: 'MISSING_COMMERCIAL_LINK' }));
    expect(findings).not.toContainEqual(expect.objectContaining({ kind: 'INCOMPLETE_ECONOMICS' }));

    const workstream = await createWorkstream({ projectId, title: owner, intent: owner, purpose: 'CAPABILITY', createdByUserId: null });
    const read = await planObjective(workstream.id, { now, model: async () => '{"strategies":[]}' });
    expect(read?.reading.decision.constructionNote).toBeNull();
  });

  it.each([
    'Build a SaaS company',
    'Build a SaaS company. Do not cut the monthly cloud bill.',
    'Sell a SaaS subscription to hospitals and reduce its monthly cloud bill',
    'Win the first paying customer for a SaaS business and cut the monthly cloud bill',
    'Earn $10,000 in monthly revenue from our SaaS company and trim the monthly cloud bill',
  ])('retains the commercial frame for %s', (intent) => {
    expect(interpretObjective({ title: intent, intent, outcome: null, dueAt: null }, now).commercial).toBe(true);
  });

  it('distinguishes granting access from seeking grant funding', () => {
    const objective = { title: 'Archive migration', outcome: null, dueAt: null };
    const migration = interpretObjective({
      ...objective,
      intent: 'Migrate a public lecture archive with 180 captioned videos. Preserve URLs and accessibility. The maintainers cannot grant a vendor access to the source repository.',
    }, now);
    expect(migration.commercial).toBe(false);
    expect(migration.constraints.some((one) => one.statement.includes('grant a vendor access'))).toBe(true);
    expect(interpretObjective({ ...objective, intent: 'Apply for a preservation grant for the archive' }, now).commercial).toBe(true);
  });

  it('reads constraints, the success measure, and says when none is stated', () => {
    const conflicted = interpretObjective({ title: 'Stores', intent: 'Open 50 stores in 2 weeks with $1,000', outcome: null, dueAt: null }, now);
    expect(conflicted.constraints.map((c) => [c.id, c.value])).toEqual([
      ['budget', 1000],
      ['deadline', 14],
      ['quantity', 50],
    ]);
    expect(conflicted.successMeasure?.statement).toMatch(/50 stores/);

    const rate = interpretObjective({ title: 'Rate', intent: "Cut our research rounds' no-report rate below 20%", outcome: null, dueAt: null }, now);
    expect(rate.constraints.find((c) => c.kind === 'RATE')?.value).toBe(20);
    expect(rate.successMeasure).not.toBeNull();

    const cleaning = interpretObjective({ title: 'Cleaning', intent: 'Build or expand a cleaning business in Harrisburg', outcome: null, dueAt: null }, now);
    expect(cleaning.industry).toBe('cleaning');
    expect(cleaning.geography).toBe('Harrisburg');
    expect(cleaning.successMeasure).toBeNull();
    expect(cleaning.questions[0]).toMatch(/success measure|observable result/i);
  });

  it('treats the uptime floor in the live cloud-cost objective as a guardrail', () => {
    const intent = 'Within 45 days, cut the monthly cloud bill of a three-person SaaS company from $9,000 to under $5,000 without letting uptime fall below 99.9%.';
    const reading = interpretObjective({ title: intent, intent, outcome: null, dueAt: null }, now);
    expect(reading.constraints.filter((c) => c.kind === 'RATE')).toEqual([
      expect.objectContaining({ statement: 'uptime at least 99.9%', value: 99.9, unit: '%' }),
    ]);
    expect(reading.successMeasure?.statement ?? '').not.toMatch(/uptime|99\.9%/i);
    expect(reading.constraints.some((c) => c.kind === 'STATED_RULE' && c.statement.includes('without letting uptime fall below 99.9%'))).toBe(true);
  });

  it.each([
    ['Cut the no-report rate below 20% without allowing the timeout rate to rise above 5%.', 'the measured rate is below 20%', 'the timeout rate at most 5%'],
    ['Without letting uptime fall below 99.9%, cut the no-report rate below 20%.', 'the measured rate is below 20%', 'uptime at least 99.9%'],
    ['Raise availability above 99.9%.', 'the measured rate is above 99.9%', null],
  ])('keeps the positive percentage result and its comparator in %s', (intent, statement, guardrail) => {
    const reading = interpretObjective({ title: 'Operational result', intent, outcome: null, dueAt: null }, now);
    expect(reading.successMeasure).toEqual({ statement, from: 'STATED' });
    const rates = reading.constraints.filter((c) => c.kind === 'RATE').map((c) => c.statement);
    expect(rates).toEqual([statement.replace('the measured rate is ', ''), ...(guardrail ? [guardrail] : [])]);
  });

  it.each([
    ['Produce an executable plan for a fictional museum to move its decoder exhibition through an offline validation exercise before the end of slot 6.', 'a fictional museum to move its decoder exhibition through an offline validation exercise before the end of slot 6'],
    ['Produce an executable plan for relocating eight fictional film canisters from a staging area to a sealed cabinet by the end of slot 5.', 'relocating eight fictional film canisters from a staging area to a sealed cabinet by the end of slot 5'],
    ['Prepare a plan to copy the archive into the sealed repository by the end of shift 2.', 'copy the archive into the sealed repository by the end of shift 2'],
  ])('keeps the stated operational result in %s', (intent, statement) => {
    const interpretation = interpretObjective({ title: intent.slice(0, 60), intent, outcome: null, dueAt: null }, now);
    expect(interpretation.successMeasure).toEqual({ statement, from: 'STATED' });
    expect(interpretation.questions).toEqual([]);
  });

  it('does not treat a deadline for writing a plan as a stated operating result', () => {
    const intent = 'Produce an executable plan before the end of slot 6. There is one technician available.';
    const interpretation = interpretObjective({ title: intent.slice(0, 60), intent, outcome: null, dueAt: null }, now);
    expect(interpretation.successMeasure).toBeNull();
    expect(interpretation.questions).toHaveLength(1);
  });

  it('gives the independent critic the summary that conflicts with the repaired steps', () => {
    const intent = 'Move and reconcile the collection within five slots. Both staff are needed for each transfer.';
    const reading = interpretObjective({ title: 'Move the collection', intent, outcome: null, dueAt: null }, now);
    const summary = 'The surface checks and transfers run simultaneously.';
    const candidate = parseStrategy({
      ...strategy({ name: 'Parallel check and transfer', mechanism: 'Check and transfer all canisters' }, ''),
      summary,
      steps: [
        { id: '1', action: 'Both staff check the canisters', dependsOn: [], days: 1 },
        { id: '2', action: 'Both staff transfer the canisters', dependsOn: ['1'], days: 1 },
      ],
    }, new Set(), 'S1')!;
    expect(critiquePrompt(reading, [], [candidate])).toContain(`"summary":${JSON.stringify(summary)}`);
    expect(revisePrompt(reading, [], [{ strategy: candidate, findings: [] }])).toContain('Update any mechanism, summary, resources or assumptions affected by the revised steps.');
  });

  it('shows the independent critic enough to check the film plan’s requested inventory safeguard', () => {
    const objective = interpretObjective({
      title: 'Relocate film canisters',
      intent:
      "Produce an executable plan for relocating eight fictional film canisters from a staging area to a sealed cabinet by the end of slot 5. " +
      "All case facts follow and are authoritative. " +
      "No outside research or actions are permitted. " +
      "Two staff members are available for each of the five slots. " +
      "Four canisters require a one-slot surface check by one person in the staging area, and one person can check two at a time. " +
      "The other four already passed and need no further surface check. " +
      "Each transfer batch handles at most four canisters in one slot and requires both staff at once. " +
      "Transfer can occur only after all canisters in that batch have passed a surface check. " +
      "A single inventory reconciliation takes one staff member one slot after both transfers. " +
      "A single cabinet seal takes both staff one slot after reconciliation. " +
      "Each staff member can do only one task per slot. " +
      "All equipment is pre-approved and on site. " +
      "No waiting or other task is required. " +
      "Work out dependency order, staff use per slot, how to avoid missing or duplicating canisters, and the final completion time from these facts.",
      outcome: null,
      dueAt: null,
    }, now);
    const candidate = parseStrategy({
      ...strategy({ name: 'Film production candidate', mechanism: 'Film production candidate' }, ''),
      name: "Sequential Check‑Transfer‑Reconcile‑Seal",
      mechanism: "All surface checks are completed in slot 1, then two transfer batches occupy slots 2 and 3, followed by reconciliation in slot 4 and cabinet sealing in slot 5, meeting the deadline and all constraints.",
      summary: "The plan uses both staff to perform the four required surface checks in the first slot, then transfers the first four canisters in slot 2 and the remaining four in slot 3. Reconciliation is done by one staff member in slot 4, and both staff seal the cabinet in slot 5. This schedule satisfies the one‑slot surface check, four‑canister transfer limit, requirement that transfers follow checks, one‑slot reconciliation after both transfers, and two‑staff sealing after reconciliation, all within the five‑slot deadline.",
      timeDays: null,
      obligations: ["Each staff member performs only one task per slot as per rule_owner_4; no waiting or other task is required per rule_owner_5"],
      killCriteria: ["Any failed surface check before slot 2"],
      steps: [
        { id: "1", action: "Both staff check canisters 1‑4 in the staging area", dependsOn: [], days: null, startSlot: 1, endSlot: 1 },
        { id: "2", action: "Both staff transfer canisters 1‑4 to the cabinet", dependsOn: ["1"], days: null, startSlot: 2, endSlot: 2 },
        { id: "3", action: "Both staff transfer canisters 5‑8 to the cabinet", dependsOn: ["2"], days: null, startSlot: 3, endSlot: 3 },
        { id: "4", action: "Staff A reconciles inventory", dependsOn: ["3"], days: null, startSlot: 4, endSlot: 4 },
        { id: "5", action: "Both staff seal the cabinet", dependsOn: ["4"], days: null, startSlot: 5, endSlot: 5 },
      ],
    }, new Set(), 'S1', true)!;
    const prompt = critiquePrompt(objective, [], [candidate]);
    expect(prompt).toContain('how to avoid missing or duplicating canisters');
    expect(prompt).toContain('Staff A reconciles inventory');
    expect(prompt).toContain(`"obligations":${JSON.stringify(candidate.obligations)}`);
    expect(prompt).toContain(`"killCriteria":${JSON.stringify(candidate.killCriteria)}`);
    expect(prompt).toContain('Identify the concrete safeguard and what would show that it worked');
    expect(prompt).toContain('A step that only names a check does not explain how it works');
  });

  it('checks the decoder reading’s actual day fields against its stated one-hour slots', () => {
    const title = 'Move the museum decoder exhibition';
    const request = 'Produce an executable plan for a fictional museum to move its decoder exhibition through an offline validation exercise before the end of slot 6.';
    const intent = `${request} Each slot is one hour and neither resource can perform two simultaneous jobs.`;
    const reading = interpretObjective({ title, intent, outcome: null, dueAt: null }, now);
    expect(reading.constraints).toContainEqual(expect.objectContaining({ kind: 'DEADLINE', value: 6 / 24, unit: 'days' }));

    // The chosen S2's step order and numeric fields from production evaluation 47969165289.
    const raw = {
      ...strategy({ name: 'Batch-First Calibration', mechanism: 'Calibrate and export each batch separately, then validate and package' }, ''),
      steps: [
        { id: '1', action: 'Calibrate M1–M3 using bench and technician', dependsOn: [], days: 1 },
        { id: '2', action: 'Export batch 1 (M1–M3) using technician only', dependsOn: ['1'], days: 1 },
        { id: '3', action: 'Calibrate M4–M6 using bench and technician', dependsOn: ['2'], days: 1 },
        { id: '4', action: 'Export batch 2 (M4–M6) using technician only', dependsOn: ['3'], days: 1 },
        { id: '5', action: 'Validate all modules using bench and technician', dependsOn: ['4'], days: 1 },
        { id: '6', action: 'Package all modules using technician only', dependsOn: ['5'], days: 1 },
      ],
      timeDays: { low: 6, high: 6 },
    };
    const original = parseStrategy(raw, new Set(), 'S2')!;
    expect(codeFindings(original, reading)).toContainEqual(expect.objectContaining({ kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', by: 'CODE' }));
    const fullSlots = parseStrategy({
      ...raw,
      steps: raw.steps.map((step) => ({ ...step, days: 1 / 24 })),
      timeDays: { low: 6 / 24, high: 6 / 24 },
    }, new Set(), 'S2')!;
    expect(codeFindings(fullSlots, reading)).toContainEqual(expect.objectContaining({ kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', by: 'CODE' }));
    const fractionalDays = parseStrategy({
      ...raw,
      steps: raw.steps.map((step) => ({ ...step, days: 59 / 1440 })),
      timeDays: { low: 6 * 59 / 1440, high: 6 * 59 / 1440 },
    }, new Set(), 'S2')!;
    expect(codeFindings(fractionalDays, reading)).not.toContainEqual(expect.objectContaining({ kind: 'INFEASIBLE_TIMING' }));
    expect(generatePrompt(reading, [], [], 4)).toContain('1 hour is 1/24 day');
    expect(revisePrompt(reading, [], [{ strategy: original, findings: [] }])).toContain('1 hour is 1/24 day');

    for (const extra of [
      '',
      ' Each slot is at least one hour.',
      ' Each slot is one hour. Each slot is 30 minutes.',
      ' Each slot is one hour and the final slot is 30 minutes.',
    ]) {
      const reading = interpretObjective({ title, intent: request + extra, outcome: null, dueAt: null }, now);
      // Only the explicitly tested ordinal constraint is new. Keep checking that no other deadline was inferred.
      const unknown = { constraints: reading.constraints.filter((constraint) => constraint.id !== 'deadline_ordinal_slots') };
      expect(unknown.constraints).not.toContainEqual(expect.objectContaining({ kind: 'DEADLINE' }));
      expect(reading.constraints.filter((constraint) => constraint.id === 'deadline_ordinal_slots')).toEqual([
        expect.objectContaining({ kind: 'DEADLINE', unit: 'slots', value: 6 }),
      ]);
    }
  });
});

describe('planObjective', () => {
  it('asks the independent critic and reviser to account for the decoder objective’s explicitly requested deliverables', async () => {
    const request = 'Give a dependency-ordered revised schedule with timing and resource totals and check all required conditions.';
    const intent =
      "Produce an executable plan for a fictional museum to move its decoder exhibition through an offline validation exercise before the end of slot 6. " +
      "The supplied facts are the complete authoritative operating record. " +
      "No outside research, contacts, purchases, or additional data are needed. " +
      "At the start of slot 1 the museum has six modules M1 through M6, one technician, and one calibration bench. " +
      "Each slot is one hour and neither resource can perform two simultaneous jobs. " +
      "Calibration uses both resources for a full slot and handles up to three modules in the same slot. " +
      "Each module must be calibrated exactly once. " +
      "For each batch, export uses the technician and no bench for one full slot after that batch is calibrated. " +
      "A final validation uses both resources for one full slot after both exports and covers all six modules. " +
      "Packaging uses the technician for one full slot after validation. " +
      "No tasks other than these are required. " +
      "The candidate to critique and repair says calibrate M1 to M3 and M4 to M6 simultaneously in slot 1, export the first and second batch together in slot 2, package in slot 3, and validate in slot 4. " +
      "Regard that as the initial candidate, not as factual evidence. " +
      request;
    const id = await goal(intent);
    const found = `The owner asked to "${request}", but resources list names only and no condition check is reported.`;
    // Structural fields carried by the actual selected S4 in reading gor_5f02c49961e34c0b8207.
    const storedCandidate = {
      name: "Parallel Calibration, Staggered Export",
      mechanism: "Calibrate all modules in two slots, then export each batch in separate slots while the other batch is still pending, followed by validation and packaging.",
      summary: "By calibrating all modules first, we free the technician for export tasks in subsequent slots. This approach keeps the schedule tight and respects the one‑hour per task rule.",
      steps: [
        { id: "1", action: "Calibrate M1–M3 using technician and bench", dependsOn: [], days: 0.0416666667 },
        { id: "2", action: "Calibrate M4–M6 using technician and bench", dependsOn: ["1"], days: 0.0416666667 },
        { id: "3", action: "Export batch 1 (M1–M3) using technician only", dependsOn: ["2"], days: 0.0416666667 },
        { id: "4", action: "Export batch 2 (M4–M6) using technician only", dependsOn: ["3"], days: 0.0416666667 },
        { id: "5", action: "Validate all six modules using technician and bench", dependsOn: ["4"], days: 0.0416666667 },
        { id: "6", action: "Package all modules using technician only", dependsOn: ["5"], days: 0.0416666667 },
      ],
      resources: ["technician", "bench"],
      timeDays: { low: 0.25, high: 0.25 },
      assumptions: [
        { statement: "Calibration of each batch takes exactly one hour", basis: "ASSUMPTION", source: null },
        { statement: "Export of each batch takes exactly one hour", basis: "ASSUMPTION", source: null },
      ],
    };
    const { model, calls } = fakeModel({
      generate: (ref) => JSON.stringify({ strategies: [
        { ...strategy({ name: 'Decoder fixture', mechanism: 'Decoder fixture' }, ref), ...storedCandidate },
        ...FIVE.slice(0, 3).map((s) => strategy(s, ref)),
      ] }),
      critique: (_keys, round) => JSON.stringify({ findings: round === 1
        ? [{ strategy: 'S1', kind: 'OTHER', severity: 'CRITICAL', detail: found, constraint: '' }]
        : [] }),
      // Exercise prompt delivery only, without inventing the repair.
      revise: () => '{"strategies":[]}',
    });

    const result = await planObjective(id, { now, model, construction: false });
    expect(result?.created).toBe(true);
    const critique = calls.find((call) => call.role === 'CRITIC')?.prompt;
    expect(critique).toContain(request);
    expect(critique).toContain('"resources":["technician","bench"]');
    expect(critique).toContain('Check that the returned strategy contains each deliverable the owner explicitly requested');
    expect(critique).toContain('Quote the request and identify the missing output or unverified condition');
    const revision = calls.find((call) => call.role === 'REVISER')?.prompt;
    expect(revision).toContain(found);
    expect(revision).toContain('Put the missing deliverable in the returned strategy');
    expect(revision).toContain('Do not infer a different deadline or claim a check passed without support');
  });

  it('plans a business objective: four distinct strategies, critique, one revision, a code verdict', async () => {
    const id = await goal('Build or expand a cleaning business in Harrisburg');
    const { model, calls } = fakeModel({
      generate: (ref) => JSON.stringify({ strategies: FIVE.map((s) => strategy(s, ref)) }),
      critique: (keys, round) =>
        JSON.stringify({
          findings:
            round === 1
              ? [
                  { strategy: 'S3', kind: 'UNSUPPORTED_ASSUMPTION', severity: 'CRITICAL', detail: 'no facility manager has been asked', constraint: '' },
                  { strategy: 'S1', kind: 'OTHER', severity: 'MAJOR', detail: 'financing is not arranged', constraint: '' },
                  { strategy: 'S99', kind: 'OTHER', severity: 'CRITICAL', detail: 'about a strategy that does not exist', constraint: '' },
                ]
              : keys.map((k) => ({ strategy: k, kind: 'OTHER', severity: 'MINOR', detail: 'still thin', constraint: '' })),
        }),
      revise: (keys, ref) => JSON.stringify({ strategies: keys.map((k) => strategy({ ...FIVE[Number(k.slice(1)) - 1]!, brokenDependency: false }, ref, k)) }),
    });

    const result = await planObjective(id, { now, model });
    expect(result?.created).toBe(true);
    const reading = result!.reading;
    // No success measure was stated: never PLAN_READY on an unknown (invariant 39).
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
    const judged = reading.strategies as { strategy: { key: string; mechanism: string; assumptions: { basis: string; source: string | null }[] }; original: unknown; status: string }[];
    expect(judged.length).toBe(4); // the fifth repeated the first's mechanism
    expect(new Set(judged.map((j) => j.strategy.mechanism)).size).toBe(4);
    // A fabricated source is relabelled an assumption; a given one is kept.
    // Citing the owner's own words is not evidence (review F8): with no recorded evidence linked, nothing reads EVIDENCE.
    expect(judged[0]!.strategy.assumptions.filter((a) => a.basis === 'EVIDENCE')).toHaveLength(0);
    expect(judged[0]!.strategy.assumptions.some((a) => a.basis === 'ASSUMPTION' && /fabricated/.test(JSON.stringify(a)))).toBe(true);
    // S2 (broken dependency, found by code) and S3 (critic) were revised once and survived the re-critique.
    expect(judged.filter((j) => j.original).map((j) => j.strategy.key).sort()).toEqual(['S2', 'S3']);
    expect(judged.every((j) => j.status === 'SURVIVED')).toBe(true);
    expect(reading.critique).toHaveLength(2);
    expect(calls.map((c) => c.role)).toEqual(['STRATEGIST', 'CRITIC', 'REVISER', 'CRITIC']);
    const decision = reading.decision as { questions: string[]; chosen: string; constructionNote: string | null };
    expect(decision.questions.join(' ')).toMatch(/observable result/);
    expect(decision.chosen).toBe('S2'); // no major finding and the lowest cost tie broken by key
    expect(decision.constructionNote).not.toBeNull(); // §92 construction was read for "cleaning"
    expect((reading.calls as { refused: number }).refused).toBeGreaterThan(0); // the finding about S99

    const events = await listWorkstreamEvents(id);
    expect(events.some((e) => e.kind === 'OBJECTIVE_PLAN_READ')).toBe(true);
    const projectEvents = await getDb().all<{ n: number }>(`SELECT COUNT(*) AS n FROM project_events WHERE event_type = 'GOAL_OBJECTIVE_PLAN_READ' AND entity_id = ?`, [id]);
    expect(Number(projectEvents[0]!.n)).toBe(1);
  });

  it('is PLAN_READY only when a strategy survives on recorded evidence (a linked passage) and a success measure is stated', async () => {
    const id = await goal('Build or expand a cleaning business in Harrisburg', 'Ten recurring commercial clients under contract');
    await linkWorkstream({ workstreamId: id, kind: 'PASSAGE', ref: 'psg_facility_rates', relation: 'EVIDENCE', label: 'facility managers quote recurring cleaning rates', recordedBy: 'BRAIN' });
    const { model } = fakeModel({ generate: (ref) => JSON.stringify({ strategies: FIVE.slice(0, 4).map((s) => strategy(s, ref)) }) });
    const reading = (await planObjective(id, { now, model, construction: false }))!.reading;
    expect(reading.verdict).toBe('PLAN_READY');
    expect(reading.chosenStrategy).toMatch(/^S\d$/);
  });

  it('is NEEDS_EVIDENCE when the survivors rest mainly on assumptions, and lists what would decide it', async () => {
    const id = await goal('Launch a product with three dependent workstreams', 'The product is live with its three workstreams delivered');
    const { model } = fakeModel({ generate: (ref) => JSON.stringify({ strategies: FIVE.slice(0, 4).map((s) => strategy({ ...s, brokenDependency: false, evidence: 0, guesses: 3 }, ref)) }) });
    const reading = (await planObjective(id, { now, model, construction: false }))!.reading;
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
    const questions = (reading.decision as { questions: string[] }).questions;
    expect(questions.some((q) => /^Is it true that customers will pay/.test(q))).toBe(true);
    expect(questions).toContain('a quote from three local buyers');
  });

  it('is NOT_SUPPORTED, naming the constraint, when every strategy fails one ("50 stores in 2 weeks with $1,000")', async () => {
    const id = await goal('Open 50 stores in 2 weeks with $1,000');
    const costly = FIVE.slice(0, 4).map((s) => ({ ...s, brokenDependency: false, cost: [250_000, 2_000_000] as [number, number], days: [10, 90] as [number, number] }));
    const { model } = fakeModel({
      generate: (ref) => JSON.stringify({ strategies: costly.map((s) => strategy(s, ref)) }),
      critique: (keys) => JSON.stringify({ findings: keys.map((k) => ({ strategy: k, kind: 'CONSTRAINT_CONFLICT', severity: 'CRITICAL', detail: '50 stores cannot open in 14 days', constraint: 'quantity' })) }),
      revise: (keys, ref) => JSON.stringify({ strategies: keys.map((k) => strategy(costly[Number(k.slice(1)) - 1]!, ref, k)) }),
    });
    const reading = (await planObjective(id, { now, model, construction: false }))!.reading;
    expect(reading.verdict).toBe('NOT_SUPPORTED');
    const decision = reading.decision as { failedConstraint: { id: string; statement: string; strategiesFailing: number } };
    expect(decision.failedConstraint.id).toBe('budget');
    expect(decision.failedConstraint.statement).toMatch(/\$1,000/);
    expect(decision.failedConstraint.strategiesFailing).toBe(4);
    expect((reading.strategies as { status: string }[]).every((j) => j.status === 'REJECTED')).toBe(true);
  });

  it.each([true, false])('prioritizes research only around a code-confirmed budget breach: %s', async (hardBreach) => {
    const id = await goal('Migrate seven archival manuscripts to a searchable repository with a budget of $1,000', 'The seven manuscripts are searchable');
    const blockedByEvidence = 'An independent conservator is available before migration';
    const vendorQuestions = [
      'The scanning vendor supports color profiles',
      'The rented scanner supports handwritten marginalia',
      'Transport insurance covers the original manuscripts',
    ];
    const findings = (strategy: string, detail: string) => ({ strategy, kind: 'UNSUPPORTED_ASSUMPTION', severity: 'CRITICAL', detail, constraint: '' });
    const vendorCost: [number, number] = hardBreach ? [1200, 1500] : [800, 1500];
    const answer = {
      claim: { id: 'clm_color_profile', claim: 'The scanning vendor accepts the archive’s ICC color profile', sourceUrl: 'https://example.org/scanning-spec' },
      idea: { candidateId: 'rc_color_profile', title: `Causal unknown: whether ${vendorQuestions[0]}`, statement: `For causal graph goal:${id}:objective, establish from sourced evidence: …` },
    };
    let vendorAnswered = false;
    const claimsAnsweringScope = async () => (vendorAnswered ? [answer] : []) as never;
    const { model, calls } = fakeModel({
      generate: (ref) => JSON.stringify({
        strategies: ['Vendor scanning', 'Library scanner', 'Digital photography', 'Borrowed scanner'].map((name, i) => ({
          ...strategy({ name, mechanism: name, cost: i === 0 ? vendorCost : [200, 300] }, ref),
          steps: [
            { id: '1', action: 'scan the seven archival manuscripts', dependsOn: [], days: 3 },
            { id: '2', action: 'index the seven scans in the repository', dependsOn: ['1'], days: 5 },
          ],
        })),
      }),
      critique: () => JSON.stringify({
        findings: [
          ...(vendorAnswered ? vendorQuestions.slice(1) : vendorQuestions).map((detail) => findings('S1', detail)),
          findings('S2', blockedByEvidence),
          { strategy: 'S3', kind: 'OTHER', severity: 'CRITICAL', detail: 'The plan uses an exposure that damages the originals', constraint: '' },
          { strategy: 'S4', kind: 'OTHER', severity: 'CRITICAL', detail: 'The proposed workflow discards page order', constraint: '' },
        ],
      }),
    });

    const { reading } = (await planObjective(id, { now, model, construction: false, claimsAnsweringScope }))!;
    expect(reading).toMatchObject({ verdict: 'NEEDS_EVIDENCE', chosenStrategy: null });
    const judged = reading.strategies as { status: string; findings: { constraint: string | null; by: string; severity: string }[] }[];
    expect(judged[0]?.findings).toEqual(expect.arrayContaining([expect.objectContaining({ constraint: 'budget', by: 'CODE', severity: hardBreach ? 'CRITICAL' : 'MAJOR' })]));
    expect(judged.every((one) => one.status === 'REJECTED')).toBe(true);
    expect(judged.some((one) => one.findings.some((f) => f.constraint !== null && f.by === 'CODE' && f.severity === 'CRITICAL'))).toBe(hardBreach);
    expect(judged[1]?.findings.filter((f) => f.severity === 'CRITICAL')).toEqual([
      expect.objectContaining({ constraint: null, by: 'MODEL' }),
    ]);
    const opened = async () => (await getDb().all<{ title: string }>(
      'SELECT title FROM russell_candidates WHERE project_id = ? ORDER BY title', [projectId],
    )).map((row) => row.title);
    const titles = (questions: string[]) => questions.map((question) => `Causal unknown: whether ${question}`).sort();
    const initialQuestions = hardBreach ? [blockedByEvidence, ...vendorQuestions.slice(0, 2)] : vendorQuestions;
    expect(await opened()).toEqual(titles(initialQuestions));

    vendorAnswered = true;
    expect(await planObjective(id, { now, model, construction: false, claimsAnsweringScope })).toMatchObject({ created: true, reading: { verdict: 'NEEDS_EVIDENCE' } });
    expect(calls.filter((call) => call.role === 'CRITIC').at(-1)?.prompt).toContain('claim:clm_color_profile');
    expect(await opened()).toEqual(titles([blockedByEvidence, ...vendorQuestions]));
  });

  it('refuses a malformed answer: the reading is DEGRADED, not a crash and not a plan', async () => {
    const id = await goal('Cut our research rounds no-report rate below 20%');
    const { model } = fakeModel({ generate: () => 'Sure! Here are some ideas: work harder, hire more.' });
    const result = await planObjective(id, { now, model, construction: false });
    expect(result!.reading.verdict).toBe('DEGRADED');
    expect(result!.reading.error).toMatch(/0 valid, distinct strategies/);

    // An off-shape critique degrades too: no plan is judged uncritiqued.
    const other = await goal('Launch a newsletter for our customers', 'Five hundred subscribers');
    const second = fakeModel({ generate: (ref) => JSON.stringify({ strategies: FIVE.slice(0, 4).map((s) => strategy({ ...s, brokenDependency: false }, ref)) }), critique: () => 'looks great' });
    const degraded = (await planObjective(other, { now, model: second.model, construction: false }))!.reading;
    expect(degraded.verdict).toBe('DEGRADED');
    expect(degraded.error).toMatch(/critique was refused/);

    // A model that throws is recorded, not raised.
    const third = await goal('Write the operations handbook', 'A handbook the team uses');
    const failing: ObjectiveModel = async () => {
      throw new Error('connection reset');
    };
    const thrown = (await planObjective(third, { now, model: failing, construction: false }))!.reading;
    expect(thrown.verdict).toBe('DEGRADED');
    expect(thrown.error).toMatch(/0 valid/);
    expect(JSON.stringify(thrown.calls)).toMatch(/connection reset/);
  });

  it('leaves a targeted goal to plan.ts', async () => {
    const id = await goal('Raise cash');
    await getDb().run(`UPDATE workstreams SET target_metric = 'SETTLED_CASH', target_amount_cents = 100, target_currency = 'USD', target_project_id = ?, target_set_at = ? WHERE id = ?`, [projectId, now.toISOString(), id]);
    const { model, calls } = fakeModel({ generate: () => '{}' });
    expect(await planObjective(id, { now, model })).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe('a NEEDS_EVIDENCE reading researches its unknowns (independent evaluation 2026-12-05: GB1 0/7, every free-form plan 100% unsupported)', () => {
  it('sends the leading strategy\'s unsupported assumptions to research, and the next reading cites the answers', async () => {
    const id = await goal('Launch a product with three dependent workstreams', 'The product is live with its three workstreams delivered');
    const sent: { graphScope: string; subjects: string[] }[] = [];
    const sendNeeds = async (input: { graphScope: string; needs: readonly { subject: string }[] }) => {
      sent.push({ graphScope: input.graphScope, subjects: input.needs.map((n) => n.subject) });
      return input.needs.map((n, i) => ({ subject: n.subject, sent: true as const, to: 'RESEARCH_CANDIDATE' as const, ref: `rc_${i}`, created: true }));
    };
    let answers: Array<{ claim: { id: string; claim: string; sourceUrl: string }; idea: { candidateId: string; title: string; statement: string } }> = [];
    const claimsAnsweringScope = async () => answers as never;
    // The strategist cites an answer when one is given to it, as a real model would.
    const generate = (ref: string, prompt?: string) => {
      const answer = /(claim:[a-z0-9_]+)/i.exec(prompt ?? '')?.[1];
      return JSON.stringify({ strategies: FIVE.slice(0, 4).map((s) => strategy({ ...s, brokenDependency: false, evidence: answer ? 2 : 0, guesses: answer ? 0 : 3 }, answer ?? ref)) });
    };
    const calls: string[] = [];
    const model: ObjectiveModel = async (role, _system, prompt) => {
      calls.push(role);
      if (role === 'STRATEGIST') return generate('none', prompt);
      if (role === 'CRITIC') return '{"findings":[]}';
      return '{"strategies":[]}';
    };

    const first = (await planObjective(id, { now, model, construction: false, sendNeeds: sendNeeds as never, claimsAnsweringScope: claimsAnsweringScope as never }))!.reading;
    expect(first.verdict).toBe('NEEDS_EVIDENCE');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.graphScope).toBe(`goal:${id}:objective`);
    expect(sent[0]!.subjects.length).toBeGreaterThan(0);
    expect(sent[0]!.subjects.length).toBeLessThanOrEqual(3);
    expect(sent[0]!.subjects[0]).toMatch(/^whether customers will pay a market rate/);
    expect((first.decision as { research: { asked: number } }).research.asked).toBe(sent[0]!.subjects.length);

    // Unchanged inputs: the same window's key is held, nothing is re-read or re-asked.
    expect(await planObjective(id, { now, model, construction: false, sendNeeds: sendNeeds as never, claimsAnsweringScope: claimsAnsweringScope as never })).toMatchObject({ created: false });
    expect(sent).toHaveLength(1);

    // An answer arrives: the key moves inside the same window, and the reading rests on it.
    answers = [{ claim: { id: 'clm_rate', claim: 'Three Harrisburg buyers publish a rate of $40/hour', sourceUrl: 'https://example.org/rates' }, idea: { candidateId: 'rc_0', title: 'Causal unknown: whether customers will pay a market rate (0)', statement: `For causal graph goal:${id}:objective, establish from sourced evidence: …` } }];
    const second = await planObjective(id, { now, model, construction: false, sendNeeds: sendNeeds as never, claimsAnsweringScope: claimsAnsweringScope as never });
    expect(second).toMatchObject({ created: true });
    expect(second!.reading.verdict).toBe('PLAN_READY');
    expect(sent).toHaveLength(1);
  });
});

it.each([false, true])('opens deferred objective questions with subject collisions: %s', async (collision) => {
  const id = await goal('Launch a product with three dependent workstreams', 'The product is live with its three workstreams delivered');
  const questions = [
    'customers will pay a market rate',
    'two suppliers have capacity',
    'the integration is available',
    'the operating license permits deployment',
    'a validator can sign off before launch',
  ];
  const shared = 'The equipment named by the supplier meets all documented capacity and integration requirements for production and remains eligible under the installation criteria of the product launch plan';
  if (collision) questions[0] = `${shared} in the northern district`;
  const proposed = collision ? [questions[0]!, `${shared} in the southern district`, ...questions.slice(1)] : questions;
  const { model } = fakeModel({
    generate: (ref) => JSON.stringify({
      strategies: FIVE.slice(0, 4).map((spec) => ({
        ...strategy({ ...spec, brokenDependency: false }, ref),
        assumptions: proposed.map((statement) => ({ statement, basis: 'ASSUMPTION' })),
      })),
    }),
  });
  const opts = { model, construction: false, claimsAnsweringScope: async () => [] };
  const opened = async () => (await getDb().all<{ title: string }>(
    'SELECT title FROM russell_candidates WHERE project_id = ? ORDER BY title',
    [projectId],
  )).map((row) => row.title);
  const titleOf = (question: string) => `Causal unknown: ${`whether ${question}`.slice(0, 180)}`;
  const titles = (count: number) => questions.slice(0, count).map(titleOf).sort();
  const candidateFor = (question: string) => getDb().get<{ id: string; statement: string }>(
    'SELECT id, statement FROM russell_candidates WHERE project_id = ? AND title = ?', [projectId, titleOf(question)],
  );

  const first = await planObjective(id, { ...opts, now });
  expect(first!.reading.verdict).toBe('NEEDS_EVIDENCE');
  expect(await opened()).toEqual(titles(3));
  if (collision) expect((await candidateFor(questions[0]!))?.statement).toContain('northern district');
  const parkedId = (await candidateFor(questions[2]!))!.id;
  expect(await transitionCandidate({ candidateId: parkedId, from: 'CAPTURED', to: 'PARKED' })).toBe(true);

  const next = new Date(now.getTime() + OBJECTIVE_REFRESH_MS);
  const second = await planObjective(id, { ...opts, now: next });
  expect(second).toMatchObject({ created: true, reading: { verdict: 'NEEDS_EVIDENCE' } });
  expect(await opened()).toEqual(titles(5));
  expect((await getCandidate(parkedId))?.state).toBe('PARKED');
});

describe('the critic is asked for the owner\'s structural defects, one by one (INT-PLANNER-READINESS)', () => {
  it('names economics per sale, transaction links, ownership, handoffs, obligations, and consistent severity', async () => {
    const id = await goal('Win the first paying client for a bookkeeping clean-up service');
    const systems: string[] = [];
    const model: ObjectiveModel = async (role, system, prompt) => {
      if (role === 'CRITIC') systems.push(system);
      if (role === 'STRATEGIST') return JSON.stringify({ strategies: FIVE.slice(0, 4).map((s) => strategy(s, /(goal:[a-z0-9_]+:intent)/i.exec(prompt)?.[1] ?? 'none')) });
      return role === 'CRITIC' ? '{"findings":[]}' : '{"strategies":[]}';
    };
    await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never });
    expect(systems).toHaveLength(1);
    for (const words of [/what one sale costs/, /acquires what is sold/, /invoices and collects/, /who exactly does each step/, /broken handoffs/, /unhandled obligations/, /same severity in every strategy/]) expect(systems[0]).toMatch(words);
  });
});

describe('a release re-reads a no-target goal', () => {
  it('a reading made by another revision is not held: the same inputs and window are read again once per revision', async () => {
    const id = await goal('Broker one service between two local businesses in Leeds', 'One paid introduction');
    const { model, calls } = fakeModel({ generate: (ref) => JSON.stringify({ strategies: FIVE.slice(0, 4).map((s) => strategy({ ...s, brokenDependency: false }, ref)) }) });
    const at = (revision: string | null) => planObjective(id, { now, model, construction: false, revision });

    expect(await at('aaaaaaaaaaaa1111')).toMatchObject({ created: true });
    const afterFirst = calls.length;
    // Same revision, same inputs, same window: held, no model call.
    expect(await at('aaaaaaaaaaaa1111')).toMatchObject({ created: false });
    expect(calls.length).toBe(afterFirst);
    // A new release: read again, and its key names the revision.
    const next = await at('bbbbbbbbbbbb2222');
    expect(next).toMatchObject({ created: true });
    expect(next?.reading.readingKey.endsWith(':bbbbbbbbbbbb')).toBe(true);
    expect(calls.length).toBeGreaterThan(afterFirst);
    // A process with no revision keeps the key it always had (digest:window).
    const bare = await at(null);
    expect(bare?.reading.readingKey).toMatch(/^[0-9a-f]{32}:\d+$/);
  });
});

describe('advanceObjectivePlans', () => {
  it('holds a relative execution deadline until execution starts, then rechecks the anchored deadline', async () => {
    const id = await goal('Build or expand a cleaning business in Harrisburg', 'Ten recurring commercial clients under contract');
    await linkWorkstream({ workstreamId: id, kind: 'PASSAGE', ref: 'psg_execution_terms', relation: 'EVIDENCE', label: 'facility managers quote recurring cleaning rates', recordedBy: 'BRAIN' });
    await setGoalTerms(id, { executionWindowDays: 90 });
    const { model, calls } = fakeModel({ generate: (ref) => JSON.stringify({ strategies: FIVE.slice(0, 4).map((s) => strategy(s, ref)) }) });
    const later = new Date(now.getTime() + 1_000);
    const run = (at: Date) => advanceObjectivePlans(at, { model, construction: false });
    vi.setSystemTime(now);
    try {
      expect(await run(now)).toMatchObject({ read: 1, goalId: id, verdict: 'PLAN_READY' });
      const first = await latestObjectiveReading(id);
      expect(first?.interpretation).toMatchObject({ constraints: expect.arrayContaining([
        expect.objectContaining({ id: 'deadline', value: 90, statement: 'done within 90 days of the start of commercial execution' }),
      ]) });
      const before = calls.length;
      vi.setSystemTime(later);
      expect(await run(later)).toMatchObject({ read: 0, skipped: 'no goal due' });
      expect(calls).toHaveLength(before);

      // Same absolute date the previous mapper computed. Transitioning from
      // an unstarted execution window to an anchored deadline still changes the constraint.
      const anchored = new Date(now.getTime() + 90 * 86_400_000).toISOString();
      expect(await startGoalExecution(id, now.toISOString(), anchored)).toBe(true);
      expect(await run(later)).toMatchObject({ read: 1, goalId: id, verdict: 'PLAN_READY' });
      const second = await latestObjectiveReading(id);
      expect(second?.readingKey).not.toBe(first?.readingKey);
      expect(second?.interpretation).toMatchObject({ constraints: expect.arrayContaining([
        expect.objectContaining({ id: 'deadline', value: 90, statement: 'done by 2027-02-12 (90 days)' }),
      ]) });
      expect(await run(later)).toMatchObject({ read: 0, skipped: 'no goal due' });

      // A later amendment that makes the previous plan physically too slow
      // must replace the ready verdict in this window.
      expect(await setGoalTerms(id, { executionWindowDays: 5 })).toBe(true);
      const amendedAt = new Date(later.getTime() + 1_000);
      vi.setSystemTime(amendedAt);
      expect(await run(amendedAt)).toMatchObject({ read: 1, goalId: id, verdict: 'NOT_SUPPORTED' });
      expect(await latestObjectiveReading(id)).toMatchObject({
        chosenStrategy: null,
        decision: { failedConstraint: { id: 'deadline' } },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('plans one due goal per call, and a restart on the same inputs writes no duplicate and calls no model', async () => {
    const a = await goal('Launch a product with three dependent workstreams', 'Live product');
    const b = await goal('Build or expand a cleaning business in Harrisburg', 'Ten clients');
    const paused = await goal('Something paused', 'never');
    await getDb().run('UPDATE workstreams SET paused_at = ?, paused_reason = ? WHERE id = ?', [now.toISOString(), 'not now', paused]);
    const { model, calls } = fakeModel({ generate: (ref) => JSON.stringify({ strategies: FIVE.slice(0, 4).map((s) => strategy({ ...s, brokenDependency: false }, ref)) }) });

    const first = await advanceObjectivePlans(now, { model, construction: false });
    const second = await advanceObjectivePlans(now, { model, construction: false });
    expect(first.read).toBe(1);
    expect(second.read).toBe(1);
    expect(new Set([first.goalId, second.goalId])).toEqual(new Set([a, b]));
    expect(first.selection).toMatchObject({ preferred: 'NO_AGED_PREFIX', inspected: 1, selectedTurn: 'REGULAR',
      candidates: [{ goalId: first.goalId, turn: 'REGULAR', outcome: 'SELECTED' }] });
    const callsAfterTwo = calls.length;

    // Restart: same inputs, same window — nothing due, nothing written, no model call.
    const third = await advanceObjectivePlans(now, { model, construction: false });
    expect(third).toMatchObject({ read: 0, skipped: 'no goal due' });
    expect(third.selection).toMatchObject({ preferred: 'NO_AGED_PREFIX', inspected: 2, selectedTurn: null,
      candidates: expect.arrayContaining([a, b].map((goalId) => ({ goalId, turn: 'REGULAR', outcome: 'CURRENT_KEY_HELD' }))) });
    expect(await planObjective(a, { now, model, construction: false })).toMatchObject({ created: false });
    expect(calls.length).toBe(callsAfterTwo);
    const rows = await getDb().all<{ workstream_id: string; n: number }>('SELECT workstream_id, COUNT(*) AS n FROM goal_objective_readings GROUP BY workstream_id');
    expect(rows.map((r) => [r.workstream_id, Number(r.n)]).sort()).toEqual([[a, 1], [b, 1]].sort());
    expect(await latestObjectiveReading(paused)).toBeNull();

    // Inputs changed: that goal is due again at once.
    await getDb().run('UPDATE workstreams SET outcome = ? WHERE id = ?', ['Live product with paying users', a]);
    expect(await advanceObjectivePlans(now, { model, construction: false })).toMatchObject({ read: 1, goalId: a });

    // A refresh window later, each is due again.
    const later = new Date(now.getTime() + OBJECTIVE_REFRESH_MS);
    const refreshed = await advanceObjectivePlans(later, { model, construction: false });
    expect(refreshed.read).toBe(1);
    expect([a, b]).toContain(refreshed.goalId);

    // No lane, no work.
    expect(await advanceObjectivePlans(later, { model: null })).toMatchObject({ read: 0, skipped: 'no model lane configured' });
  });
});

describe('objective evidence freshness', () => {
  it('rechecks a ready plan in the same window when linked evidence is corrected under the same reference', async () => {
    const id = await goal('Build or expand a cleaning business in Harrisburg', 'Ten recurring commercial clients under contract');
    const source = { workstreamId: id, kind: 'PASSAGE', ref: 'psg_corrected_rates', relation: 'EVIDENCE', recordedBy: 'BRAIN' } as const;
    const original = await linkWorkstream({ ...source, label: 'The buyer offers a 30-day contract' });
    const { model, calls } = fakeModel({ generate: (ref) => JSON.stringify({ strategies: FIVE.slice(0, 4).map((s) => strategy(s, ref)) }) });
    const run = (at: Date) => advanceObjectivePlans(at, { model, construction: false });

    expect(await run(now)).toMatchObject({ read: 1, goalId: id, verdict: 'PLAN_READY' });
    const first = await latestObjectiveReading(id);
    expect(calls[0]?.prompt).toContain('The buyer offers a 30-day contract');

    const before = calls.length;
    expect(await supersedeLink(original.id, 'Re-record the source')).toBe(true);
    const same = await linkWorkstream({ ...source, label: 'The buyer offers a 30-day contract' });
    expect(await run(new Date(now.getTime() + 1_000))).toMatchObject({ read: 0, skipped: 'no goal due' });
    expect(calls).toHaveLength(before);

    expect(await supersedeLink(same.id, 'Correct the recorded terms')).toBe(true);
    await linkWorkstream({ ...source, label: 'The buyer withdrew its offer' });
    const later = new Date(now.getTime() + 2_000);
    expect(await run(later)).toMatchObject({ read: 1, goalId: id });
    expect((await latestObjectiveReading(id))?.readingKey).not.toBe(first?.readingKey);
    const corrected = calls.filter((call) => call.role === 'STRATEGIST').at(-1)?.prompt;
    expect(corrected).toContain('The buyer withdrew its offer');
    expect(corrected).not.toContain('The buyer offers a 30-day contract');
    expect(await run(later)).toMatchObject({ read: 0, skipped: 'no goal due' });
  });
});

describe('decideObjective', () => {
  it('never reports success with no strategies', () => {
    const interp = interpretObjective({ title: 'x', intent: 'Do something', outcome: 'done', dueAt: null }, now);
    expect(decideObjective(interp, []).verdict).toBe('NEEDS_EVIDENCE');
  });
});

it('rechecks a ready plan when its accepted source answer is invalidated', async () => {
  const { createCandidate } = await import('../server/repos/russellCandidates.ts');
  const { launchMission, linkMission } = await import('../server/repos/russellMissions.ts');
  const { createRun } = await import('../server/repos/runs.ts');
  const { createOrchestration, getClaim, insertClaims } = await import('../server/repos/research.ts');
  const { propagateSourceChange } = await import('../server/services/sources/changes.ts');
  const id = await goal('Build a cleaning business in Harrisburg', 'Ten recurring contracts');
  const layer = (await getDb().get<{ id: string }>('SELECT id FROM layers WHERE project_id = ? LIMIT 1', [projectId]))!;
  const candidate = await createCandidate({ projectId, title: 'Causal unknown: local buyer terms', statement: `For causal graph goal:${id}:objective, establish buyer terms.` });
  const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', provider: 'WORKER' });
  const packet = await createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: 'Buyer terms', assignment: candidate.statement, provider: 'WORKER' });
  const { mission } = await launchMission({ projectId, layerId: layer.id, visibility: 'SHARED', objective: candidate.statement, whyNow: 'Answer the objective question', candidateId: candidate.id, idempotencyKey: id });
  await linkMission({ missionId: mission.id, orchestrationId: packet.id });

  const sourceUrl = 'https://buyer.example.test/terms';
  const obsolete = 'The buyer offers a 30-day contract.';
  const current = 'The buyer accepts electronic invoices.';
  const [retracted, retained] = await insertClaims([obsolete, current].map((claim) => ({
    orchestrationId: packet.id, fragmentId: null, passId: null, passKey: 'BROAD_SCAN',
    claim, sourceUrl, sourceTitle: null, sourcePublisher: null, sourceDate: null, evidenceExcerpt: claim,
    evidenceLocator: null, evidenceLane: null, retrievedAt: now.toISOString(), confidence: 0.9,
    validationState: 'SOURCED', validationDetail: null, sourced: true, accepted: true, contentHash: claim,
  })));
  const prompts: string[] = [];
  const model: ObjectiveModel = async (role, _system, prompt) => {
    if (role === 'CRITIC') return '{"findings":[]}';
    if (role !== 'STRATEGIST') return '{"strategies":[]}';
    prompts.push(prompt);
    return JSON.stringify({ strategies: FIVE.slice(0, 4).map((s) => strategy({ ...s, brokenDependency: false, evidence: 2, guesses: 0 }, `claim:${retained!.id}`)) });
  };
  const opts = { model, construction: false } as const;
  expect(await advanceObjectivePlans(now, opts)).toMatchObject({ read: 1, goalId: id, verdict: 'PLAN_READY' });
  expect(prompts.at(-1)).toContain(obsolete);
  expect(prompts.at(-1)).toContain(current);
  const first = await latestObjectiveReading(id);

  const later = new Date(now.getTime() + 1_000);
  const impact = await propagateSourceChange({
    urlKey: sourceUrl,
    previous: { snapshotId: 'old', text: `${obsolete} ${current}` },
    current: { snapshotId: 'new', text: `The buyer withdrew the contract offer. ${current}` },
    diff: 'Contract offer withdrawn',
  }, later);
  expect(impact).toMatchObject({ invalidated: [retracted!.id], retained: [retained!.id] });
  expect(await getClaim(retracted!.id)).toMatchObject({ accepted: true, invalidationMetAt: later.toISOString() });

  expect(await advanceObjectivePlans(later, opts)).toMatchObject({ read: 1, goalId: id, verdict: 'PLAN_READY' });
  expect((await latestObjectiveReading(id))?.readingKey).not.toBe(first?.readingKey);
  expect(prompts.at(-1)).not.toContain(obsolete);
  expect(prompts.at(-1)).not.toContain(`claim:${retracted!.id}`);
  expect(prompts.at(-1)).toContain(current);
  expect(await advanceObjectivePlans(later, opts)).toMatchObject({ read: 0, skipped: 'no goal due' });
});
