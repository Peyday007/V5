/**
 * L6, free-form goals: the repair loop (owner priority, 2026-12-05). After one revision every strategy still critical
 * was rejected and nothing rebuilt it, a revision that failed to parse was a rejection, and every reading started from
 * nothing. Now revise → re-critique repeats while rounds fix something, a bad revision is asked for again, each round
 * records what it found, fixed and introduced, and a later reading starts from what the last one rejected.
 */
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { freshProject, restartDatabase } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createWorkstream } from '../server/repos/register.ts';
import { getObjectiveReadingByKey, latestObjectiveReading } from '../server/repos/objectiveReadings.ts';
import { insertIntent, listIntents } from '../server/repos/intents.ts';
import { headerOf, nextIntentVersion } from '../server/domain/instructionFidelity.ts';
import {
  advanceObjectivePlans,
  laneObjectiveModel,
  OBJECTIVE_DEGRADED_RETRY_MS,
  OBJECTIVE_REPAIR_STALL_ROUNDS,
  parseStrategy,
  planObjective,
  type ObjectiveModel,
  type ObjectiveRole,
  type RepairIteration,
} from '../server/services/goals/objectivePlan.ts';

let projectId = '';
const now = new Date('2026-12-05T12:00:00.000Z');

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
});

async function goal(intent: string, outcome: string): Promise<string> {
  const g = await createWorkstream({ projectId, title: intent.slice(0, 60), intent, purpose: 'CAPABILITY', createdByUserId: null });
  await getDb().run('UPDATE workstreams SET outcome = ? WHERE id = ?', [outcome, g.id]);
  return g.id;
}

const MECHANISMS = [
  'interview each team lead and draft the handbook from their notes',
  'adapt a published operations handbook template to our processes',
  'run two workshops where the team writes the handbook together',
  'record existing process walkthroughs and transcribe them into chapters',
];

/** A strategy for a non-commercial objective; `broken` makes step 2 depend on a step that does not exist (code: CRITICAL). */
function strategy(i: number, broken: boolean, key?: string): Record<string, unknown> {
  return {
    ...(key ? { key } : {}),
    name: `Handbook route ${i + 1}`,
    mechanism: MECHANISMS[i]!,
    summary: 'A handbook.',
    steps: [
      { id: '1', action: 'collect the current processes', dependsOn: [], days: 5 },
      { id: '2', action: 'write and review the chapters', dependsOn: broken ? ['9'] : ['1'], days: 10 },
    ],
    resources: ['team time'],
    timeDays: { low: 20, high: 40 },
    costUsd: { low: 0, high: 200 },
    risks: ['the team has little time'],
    assumptions: [{ statement: 'team leads give an hour each', basis: 'ASSUMPTION' }],
    wouldChange: ['team leads decline'],
    killCriteria: ['no chapter drafted within 15 days'],
  };
}

interface Script {
  /** The revision of S1 the reviser gives in each revise round (2, 3, …): broken, fixed, late, or not a strategy at all. */
  revise: (round: number) => 'broken' | 'fixed' | 'late' | 'garbage';
  /** The critic's findings in each critique round, by strategy key. */
  critic?: (round: number, keys: string[]) => Record<string, unknown>[];
}

function lane(script: Script) {
  const calls: { role: ObjectiveRole; prompt: string }[] = [];
  let critiques = 0;
  let revisions = 1;
  const model: ObjectiveModel = async (role, _system, prompt) => {
    calls.push({ role, prompt });
    const keys = [...prompt.matchAll(/^- (S\d+) \|/gm)].map((m) => m[1]!);
    if (role === 'STRATEGIST') return JSON.stringify({ strategies: MECHANISMS.map((_, i) => strategy(i, i === 0)) });
    if (role === 'CRITIC') return JSON.stringify({ findings: script.critic?.(++critiques, keys) ?? [] });
    const what = script.revise(++revisions);
    return JSON.stringify({ strategies: keys.map((key) => {
      if (what === 'garbage') return { key, name: 'no steps' };
      const candidate = strategy(Number(key.slice(1)) - 1, what === 'broken', key);
      if (what === 'late') candidate.timeDays = { low: 61, high: 70 };
      return candidate;
    }) });
  };
  return { model, calls };
}

const iterationsOf = (reading: { decision: unknown }) => (reading.decision as { iterations: RepairIteration[] }).iterations;
const s1 = (reading: { strategies: unknown[] }) => (reading.strategies as { strategy: { key: string }; status: string; rejectedBecause: string[] }[]).find((j) => j.strategy.key === 'S1')!;

describe('the repair loop', () => {
  it('keeps explicitly supplied operating premises distinct from proof of a strategy', async () => {
    const capacity = 'The team has two staff members available.';
    const falseCapacity = 'The team has three staff members available.';
    const candidate = 'The candidate uses a third staff member.';
    const id = await goal(
      `Write the offline handbook. All case facts follow and are authoritative. ${capacity} ${candidate}`,
      'The handbook is written and approved.',
    );
    const model: ObjectiveModel = async (role, _system, prompt) => {
      if (role === 'CRITIC') return '{"findings":[]}';
      const cards = [...prompt.matchAll(/^- (goal:[^:]+:premise:\d+) \| (.*)$/gm)];
      expect(cards.map((card) => card[2])).toEqual([capacity]);
      const source = cards[0]?.[1] ?? `goal:${id}:premise:1`;
      return JSON.stringify({
        strategies: [
          { ...strategy(0, false), assumptions: [{ statement: capacity, basis: 'GIVEN', source }] },
          { ...strategy(1, false), assumptions: [{ statement: falseCapacity, basis: 'GIVEN', source }] },
          { ...strategy(2, false), assumptions: [{ statement: capacity, basis: 'EVIDENCE', source }] },
          { ...strategy(3, false), assumptions: [{ statement: candidate, basis: 'GIVEN', source: `goal:${id}:premise:2` }] },
        ],
      });
    };
    const sendNeeds = vi.fn(async () => []);
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds }))!.reading;
    expect(reading.verdict).toBe('PLAN_READY');
    expect(reading.chosenStrategy).toBe('S1');
    expect(sendNeeds).not.toHaveBeenCalled();
    const grounded = reading.strategies as { strategy: { key: string; assumptions: { basis: string; source: string | null }[] } }[];
    expect(grounded.map(({ strategy: one }) => one.assumptions[0]?.basis)).toEqual(['GIVEN', 'ASSUMPTION', 'ASSUMPTION', 'ASSUMPTION']);
  });

  it('asks writers to re-ground case assumptions while retaining unsupported schedule claims', async () => {
    const staff = 'Two staff members are available for each of the five slots.';
    const checks = 'Four canisters require a one-slot surface check by one person in the staging area, and one person can check two at a time.';
    const transfer = 'Transfer can occur only after all canisters in that batch have passed a surface check.';
    const id = await goal(`Move the collection. All case facts follow and are authoritative. ${staff} ${checks} ${transfer}`, 'The collection is sealed.');
    const prompts: string[] = [];
    const criticPrompts: string[] = [];
    const model: ObjectiveModel = async (role, _system, prompt) => {
      if (role === 'CRITIC') {
        criticPrompts.push(prompt);
        return '{"findings":[]}';
      }
      prompts.push(prompt);
      const assumptions = [
        { statement: 'All four canisters requiring checks can be handled by two staff in one slot', basis: 'ASSUMPTION' },
        { statement: 'Transfer can occur immediately after checks', basis: 'GIVEN', source: `goal:${id}:premise:3` },
      ];
      if (role === 'STRATEGIST') return JSON.stringify({ strategies: [0, 1, 2, 3].map((n) => ({ ...strategy(n, true), assumptions })) });
      return '{"strategies":[]}';
    };
    const reading = (await planObjective(id, { now, model, construction: false }))!.reading;
    expect(prompts.length).toBeGreaterThan(1);
    for (const prompt of prompts) {
      expect(prompt).toContain('Replace restatements of a given premise with its exact quote and ref.');
      expect(prompt).toContain('Show combinations or calculations separately, and keep any extra condition as an ASSUMPTION.');
    }
    expect(criticPrompts).not.toHaveLength(0);
    for (const prompt of criticPrompts) {
      expect(prompt).toContain('Given premises for this case only');
      expect(prompt).not.toContain('In each returned strategy');
      expect(prompt).not.toContain('Show combinations or calculations separately');
    }
    expect(s1(reading).strategy).toMatchObject({ assumptions: [
      { basis: 'ASSUMPTION', source: null },
      { basis: 'ASSUMPTION', source: null },
    ] });
  });

  it('checks a premise against the full submitted statement before clipping its display text', () => {
    const premise = `${'Existing procedure identifier '.padEnd(299, 'x')}.`;
    const source = 'goal:fixture:premise:1';
    const sources = new Map([[source, { ref: source, text: premise, given: true as const }]]);
    const assumption = { statement: `${premise} This authorizes additional work.`, basis: 'GIVEN', source };
    const parsed = parseStrategy({ ...strategy(0, false), assumptions: [assumption] }, sources, 'S1');
    expect(parsed?.assumptions).toEqual([{ statement: premise, basis: 'ASSUMPTION', source: null }]);
  });

  it.each([
    ['No outside research or actions are permitted.', false],
    ['No external research is permitted.', false],
    ['No outside research is required.', true],
    ['If the handbook is complete, no outside research is permitted.', true],
  ])('preserves an unresolved assumption and respects the literal source rule %s', async (rule, maySend) => {
    const id = await goal(`Write an offline operations handbook within 60 days. ${rule}`, 'An approved handbook used by the team');
    const sendNeeds = vi.fn(async () => []);
    const available = lane({ revise: () => 'fixed' });
    const reading = (await planObjective(id, { now, model: available.model, construction: false, sendNeeds }))!.reading;
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
    expect(reading.decision.questions).toContain('Is it true that team leads give an hour each?');
    expect(sendNeeds).toHaveBeenCalledTimes(maySend ? 1 : 0);
  });

  it('does not treat an asserted commercial premise as evidence of customer payment', async () => {
    const payment = 'Local retailers will pay $500 for this service.';
    const id = await goal(`Earn $10,000 in revenue by selling bookkeeping services within 90 days. All case facts follow and are authoritative. ${payment}`, 'Customers pay $10,000');
    const model: ObjectiveModel = async (role, _system, prompt) => {
      if (role === 'CRITIC') return '{"findings":[]}';
      expect(prompt).not.toContain('Given premises for this case only');
      const assumption = { statement: payment, basis: 'GIVEN', source: `goal:${id}:premise:1` };
      return JSON.stringify({ strategies: MECHANISMS.map((_, i) => ({ ...strategy(i, false, `S${i + 1}`), assumptions: [assumption] })) });
    };
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: async () => [] }))!.reading;
    expect(reading.interpretation.commercial).toBe(true);
    expect(reading.verdict).not.toBe('PLAN_READY');
    expect(reading.strategies).toContainEqual(expect.objectContaining({ strategy: expect.objectContaining({ assumptions: [{ statement: payment, basis: 'ASSUMPTION', source: null }] }) }));
  });

  it('stores the governing snapshot with the new reading when the header changes during model work', async ({ onTestFinished }) => {
    const id = await goal('Write the operations handbook for our team within 60 days', 'A handbook the team uses');
    const gate = await import('../server/services/intent/gate.ts');
    gate.forgetIntentCache();
    onTestFinished(gate.forgetIntentCache);
    const governing = (await gate.governing(gate.PLANNING_SYSTEM_INTENT))!;
    const revision = '1234567890abcdef1234567890abcdef12345678';
    const correction = nextIntentVersion({
      ...governing, verbatim: `${governing.verbatim}\nTest-fixture correction while the reading is underway.`, sourceLocator: 'local test fixture', createdAt: new Date().toISOString(),
    }, governing);
    const healthy = lane({ revise: () => 'fixed' });
    let changed = false;
    const model: ObjectiveModel = async (...args) => {
      if (!changed) {
        changed = true;
        await insertIntent(correction);
        expect((await listIntents(gate.PLANNING_SYSTEM_INTENT)).at(-1)).toEqual(correction);
      }
      return healthy.model(...args);
    };
    const options = { now, revision, model, construction: false, sendNeeds: async () => [] };
    expect(await advanceObjectivePlans(now, options)).toMatchObject({ read: 1, goalId: id });
    const first = (await latestObjectiveReading(id))!;
    expect(changed).toBe(true);
    const exact = await getObjectiveReadingByKey(id, first.readingKey);
    expect(exact).toMatchObject({ id: first.id, decision: { schedulerTurn: 'REGULAR', provenance: { governingIntent: headerOf(governing), codeRevision: revision } } });

    const firstModelCalls = healthy.calls.length;
    const capture = vi.spyOn(gate, 'storedIntents');
    try {
      expect(await planObjective(id, options)).toEqual({ reading: exact, created: false });
      expect(await advanceObjectivePlans(now, options)).toMatchObject({ read: 0, skipped: 'no goal due' });
      // Reproduce the row shape of a held reading written before this field existed.
      const legacyDecision = { ...exact!.decision };
      delete legacyDecision.provenance;
      await getDb().run('UPDATE goal_objective_readings SET decision = ? WHERE id = ?', [JSON.stringify(legacyDecision), exact!.id]);
      const legacy = await planObjective(id, options);
      expect(legacy).toMatchObject({ reading: { id: exact!.id, decision: legacyDecision }, created: false });
      expect(legacy?.reading.decision).not.toHaveProperty('provenance');
      expect(capture).not.toHaveBeenCalled();
      expect(healthy.calls).toHaveLength(firstModelCalls);
    } finally {
      capture.mockRestore();
    }
    const nextRevision = '9'.repeat(40);
    const second = (await planObjective(id, { ...options, revision: nextRevision }))!;
    expect(second.created).toBe(true);
    expect(second.reading.id).not.toBe(first.id);
    expect(second.reading.decision).toMatchObject({ provenance: { governingIntent: headerOf(correction), codeRevision: nextRevision } });
    expect(second.reading.decision).not.toHaveProperty('schedulerTurn');
  });

  it.each(['missing', 'broken', 'unavailable'])('leaves a %s stored governing header and a partial revision visibly unknown without seeding', async (origin) => {
    const id = await goal('Write the operations handbook for our team within 60 days', 'A handbook the team uses');
    const gate = await import('../server/services/intent/gate.ts');
    gate.forgetIntentCache();
    if (origin === 'broken') {
      await gate.seedOwnerIntents();
      await getDb().run('UPDATE owner_intents SET digest = ? WHERE intent_id = ? AND version = 1', ['invalid digest', gate.PLANNING_SYSTEM_INTENT]);
    }
    const before = await listIntents(gate.PLANNING_SYSTEM_INTENT);
    expect(before.some((intent) => intent.digest === 'invalid digest')).toBe(origin === 'broken');
    if (origin === 'missing') expect(before).toEqual([]);
    const capture = vi.spyOn(gate, 'storedIntents');
    if (origin === 'unavailable') capture.mockRejectedValueOnce(new Error('governing header store unavailable'));
    try {
      const result = await planObjective(id, { now, revision: '1234567890ab', model: null, construction: false });
      expect(result).toMatchObject({ created: true, reading: { verdict: 'DEGRADED' } });
      const exact = await getObjectiveReadingByKey(id, result!.reading.readingKey);
      expect(exact).toMatchObject({ id: result!.reading.id, decision: { provenance: { governingIntent: null, codeRevision: null } } });
      expect(capture.mock.calls).toEqual([[gate.PLANNING_SYSTEM_INTENT]]);
      expect(await listIntents(gate.PLANNING_SYSTEM_INTENT)).toEqual(before);
    } finally {
      capture.mockRestore();
      gate.forgetIntentCache();
    }
  });

  it('repairs a strategy in round 3 and accepts it, recording found, fixed and introduced for each round', async () => {
    const id = await goal('Write the operations handbook for our team within 60 days', 'A handbook the team uses');
    // Round 2: the dependency is fixed, but the critic finds a new defect; round 3: that one is fixed too.
    const { model, calls } = lane({
      revise: () => 'fixed',
      critic: (round, keys) => (round === 2 && keys.includes('S1') ? [{ strategy: 'S1', kind: 'OTHER', severity: 'CRITICAL', detail: 'no reviewer signs off the chapters', constraint: '' }] : []),
    });
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    expect(s1(reading).status).toBe('SURVIVED');
    expect(calls.map((c) => c.role)).toEqual(['STRATEGIST', 'CRITIC', 'REVISER', 'CRITIC', 'REVISER', 'CRITIC']);
    expect(reading.critique).toHaveLength(3);
    const it = iterationsOf(reading);
    expect(it.map((one) => one.round)).toEqual([1, 2, 3]);
    expect(it[0]!.found.map((d) => [d.strategy, d.by, d.kind])).toEqual([['S1', 'CODE', 'MISSING_DEPENDENCY']]);
    expect(it[1]!.fixed.map((d) => d.kind)).toEqual(['MISSING_DEPENDENCY']);
    expect(it[1]!.introduced.map((d) => [d.by, d.kind, d.detail])).toEqual([['MODEL', 'OTHER', 'no reviewer signs off the chapters']]);
    expect(it[2]!.fixed.map((d) => d.kind)).toEqual(['OTHER']);
    expect(it[2]!.introduced).toEqual([]);
    expect(it[2]!.found).toEqual([]);
    expect(it[2]!.stopped).toBe('NO_CRITICAL');
  });

  it('labels a critical finding on an unchanged revision as an observation', async () => {
    const id = await goal('Write the operations handbook for our team within 60 days', 'A handbook the team uses');
    const detail = 'No reviewer signs off the chapters';
    const { model } = lane({
      revise: () => 'broken',
      critic: (round) => [{ strategy: 'S1', kind: 'OTHER', severity: round === 1 ? 'MAJOR' : 'CRITICAL', detail }],
    });
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: async () => [] }))!.reading;
    expect(s1(reading)).toMatchObject({ original: s1(reading).strategy });
    expect(reading.critique).toMatchObject([
      { round: 1, findings: expect.arrayContaining([expect.objectContaining({ detail, severity: 'MAJOR' })]) },
      { round: 2, findings: expect.arrayContaining([expect.objectContaining({ detail, severity: 'CRITICAL' })]) },
      { round: 3, findings: expect.arrayContaining([expect.objectContaining({ detail, severity: 'CRITICAL' })]) },
    ]);
    const iterations = iterationsOf(reading);
    expect(iterations[1]).toMatchObject({ fixed: [], introduced: [{ kind: 'OTHER', detail }] });

    const { planningReport } = await import('../server/services/planning/planningMeter.ts');
    const report = await planningReport(id, now, { poolReadBoundMs: 10 });
    expect(report.objectiveLoop).toMatchObject({
      readingId: reading.id,
      iterations,
      defectDeltaBasis: {
        fixed: 'Previously critical finding keys absent from the new observations.',
        introduced: 'New critical finding keys, including newly reported, escalated or reclassified findings.',
        attribution: 'Causation by a revision is unknown.',
      },
    });
  }, 120_000);

  it('shows the next writer which deterministic checks changed in its own repair', async () => {
    const id = await goal('Write the operations handbook for our team within 60 days', 'A handbook the team uses');
    const { model, calls } = lane({ revise: (round) => round === 2 ? 'late' : 'fixed' });
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    const revisions = calls.filter((call) => call.role === 'REVISER');
    expect(revisions[0]!.prompt).not.toContain('Prior repair changed deterministic checks');
    expect(revisions[1]!.prompt).toMatch(/Prior repair changed deterministic checks: no longer failed \[MISSING_DEPENDENCY\].*newly failed \[INFEASIBLE_TIMING\]/);
    expect(calls.filter((call) => call.role === 'CRITIC').every((call) => !call.prompt.includes('Prior repair changed deterministic checks'))).toBe(true);
    expect(s1(reading).status).toBe('SURVIVED');
  });

  it('keeps cleared ledger checks visible through an unchanged completed round', async () => {
    const id = await goal("Produce an executable plan for restoring a fictional community center checkout ledger by the end of slot 6. The deadline includes the instant at which slot 6 ends. All case facts follow and are authoritative. No outside research is permitted. No outside contacts or purchases are permitted. Each slot is one hour. Mara and Luis can each do one task per slot. Inez can do one task in slot 2 and one in slot 5. There is one ledger console, and it serves one task per slot. The previously verified export takes all of slot 1, uses Mara and the console, and produces the immutable recovery file LEDGER-A17. The previously verified checksum check takes all of slot 2, uses Inez and no console, and approves recovery file LEDGER-A17 with checksum CK-17 after the export. Those two independently checked portions are fixed, including their slots, people, equipment, artifact identity and dependency. The prior check covers only those two portions. A physical inventory tally takes one full slot and uses Luis without the console. The import takes one full slot after the checksum check, uses Mara and the console, and must import the approved LEDGER-A17 with checksum CK-17. The rehearsal takes one full slot after both the import and tally, uses Luis and the console, and checks that the imported records match the tally. The final internal audit takes all of slot 5, uses Inez without the console, and depends on the rehearsal. Publication takes one full slot after the audit, uses Mara and the console, and publishes the audited ledger. Do each task exactly once, and start every successor in a slot after its predecessors finish. The candidate to critique and repair proposes the verified export in slot 1, its verified checksum check in slot 2, and the tally, import and rehearsal all in slot 3, then the audit in slot 5 and publication in slot 6. Provide a dependency-ordered revised schedule with start and finish slots, named people and equipment, total hours by resource, checks of each operating constraint, and which previously verified portions remain unchanged.", 'The center can use the published, audited ledger.');
    let assumptions: { statement: string; basis: string; source: string }[] = [];
    const make = (key: string, mechanism: string, rehearsalSlot: number, auditSlot: number, publishSlot: number) => ({
      key, name: mechanism, mechanism, summary: 'Restore the ledger and keep the verified export and checksum unchanged.',
      timeDays: null, costUsd: { low: 0, high: 0 }, killCriteria: ['Stop if the verified checksum fails.'],
      assumptions,
      steps: [
        ['1', 'Mara exports LEDGER-A17 using the console', [], 1],
        ['2', 'Inez checks CK-17 after export without the console', ['1'], 2],
        ['3', 'Luis tallies the inventory without the console', [], 2],
        ['4', 'Mara imports approved LEDGER-A17 with CK-17 using the console', ['2'], 3],
        ['5', 'Luis rehearses using the console after import and tally', ['3', '4'], rehearsalSlot],
        ['6', 'Inez audits without the console after rehearsal', ['5'], auditSlot],
        ['7', 'Mara publishes using the console after audit', ['6'], publishSlot],
      ].map(([id, action, dependsOn, slot]) => ({ id, action, dependsOn, days: null, startSlot: slot, endSlot: slot })),
    });
    const mechanism = 'Restore the approved export via the internal tally';
    const modelScopedFinding = 'The repair moves the fixed audit out of slot five.';
    const prompts: string[] = [];
    const roles: ObjectiveRole[] = [];
    let critiques = 0;
    const model: ObjectiveModel = async (role, _system, prompt) => {
      roles.push(role);
      if (role === 'CRITIC') return JSON.stringify({ findings: ++critiques === 2 ? [
        { strategy: 'S1', kind: 'CONSTRAINT_CONFLICT', severity: 'CRITICAL', constraint: '', detail: modelScopedFinding },
      ] : [] });
      assumptions = [...prompt.matchAll(/^- (goal:[^ ]+:premise:\d+) \| (.+)$/gm)].slice(5, 10)
        .map((match) => ({ statement: match[2]!, source: match[1]!, basis: 'GIVEN' }));
      if (role === 'STRATEGIST') return JSON.stringify({ strategies: [
        make('S1', mechanism, 5, 5, 6),
        make('S2', 'Archive handoff verification route', 4, 5, 6),
        make('S3', 'Operator custody record checkpoint', 4, 5, 6),
        make('S4', 'Named importer and publication review', 4, 5, 6),
      ] });
      prompts.push(prompt);
      const schedule = prompts.length === 1 ? [5, 6, 7] : prompts.length === 4 ? [4, 5, 6] : [5, 5, 6];
      return JSON.stringify({ strategies: [make('S1', mechanism, schedule[0]!, schedule[1]!, schedule[2]!)] });
    };
    const reading = (await planObjective(id, { now, model, construction: false }))!.reading;
    const rounds = iterationsOf(reading);
    expect(rounds.slice(0, 4).map((round) => round.found.find((item) => item.strategy === 'S1' && item.by === 'CODE')?.kind)).toEqual([
      'MISSING_DEPENDENCY', 'INFEASIBLE_TIMING', 'MISSING_DEPENDENCY', 'MISSING_DEPENDENCY',
    ]);
    expect(rounds[2]!.fixed).toContainEqual(expect.objectContaining({ by: 'MODEL', detail: modelScopedFinding }));
    expect(rounds[3]!.fixed).toEqual([]);
    expect(prompts[1]).toMatch(/Prior repair changed deterministic checks: no longer failed \[MISSING_DEPENDENCY\].*newly failed \[INFEASIBLE_TIMING\]/);
    expect(prompts[3]).toContain('Earlier deterministic failures to avoid: [INFEASIBLE_TIMING] it finishes in slot 7');
    const remembered = prompts[3]!.split('Earlier deterministic failures to avoid: ')[1]!.split('\n')[0];
    expect(remembered).not.toContain('MISSING_DEPENDENCY');
    expect(remembered).not.toContain(modelScopedFinding);
    expect(roles).toEqual(['STRATEGIST', 'CRITIC', 'REVISER', 'CRITIC', 'REVISER', 'CRITIC', 'REVISER', 'CRITIC', 'REVISER', 'CRITIC']);
    expect(rounds.at(-1)!.found).toEqual([]);
  });

  it('revises an impossible dependency schedule even if the critic reports no findings', async () => {
    const id = await goal('Write the operations handbook for our team within 60 days', 'A handbook the team uses');
    const slow = {
      ...strategy(0, false),
      steps: [
        { id: 'review', action: 'Review edited chapters', dependsOn: ['edit'], days: 35 },
        { id: 'edit', action: 'Edit the chapters', dependsOn: [], days: 35 },
      ],
    };
    const parallel = {
      ...strategy(1, false),
      steps: slow.steps.map((step) => ({ ...step, dependsOn: [] })),
    };
    const calls: ObjectiveRole[] = [];
    const model: ObjectiveModel = async (role) => {
      calls.push(role);
      if (role === 'STRATEGIST') {
        return JSON.stringify({ strategies: [slow, parallel, strategy(2, false), strategy(3, false)] });
      }
      if (role === 'REVISER') return JSON.stringify({ strategies: [strategy(0, false, 'S1')] });
      return '{"findings":[]}';
    };
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    const [initial, repaired] = iterationsOf(reading);
    expect(initial?.found).toEqual([expect.objectContaining({ strategy: 'S1', kind: 'INFEASIBLE_TIMING', by: 'CODE', detail: expect.stringContaining('70 days') })]);
    expect(repaired?.fixed).toContainEqual(expect.objectContaining({ strategy: 'S1', kind: 'INFEASIBLE_TIMING', by: 'CODE' }));
    expect(repaired?.introduced).toEqual([]);
    expect(repaired?.stopped).toBe('NO_CRITICAL');
    expect(s1(reading).status).toBe('SURVIVED');
    expect(calls).toEqual(['STRATEGIST', 'CRITIC', 'REVISER', 'CRITIC']);
  });

  it('retains the last checked repair for each candidate when the next revision does not parse', async () => {
    const id = await goal('Write the operations handbook for our team within 60 days', 'A handbook the team uses');
    const { model, calls } = lane({
      revise: (round) => round === 2 ? 'late' : round === 3 ? 'garbage' : 'fixed',
      critic: (round) => round === 1 ? [{
        strategy: 'S2',
        kind: 'OTHER',
        severity: 'CRITICAL',
        detail: 'no reviewer signs off the chapters',
      }] : [],
    });
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    const revisions = calls.filter((call) => call.role === 'REVISER');
    expect(revisions).toHaveLength(3);
    expect(iterationsOf(reading)[2]).toMatchObject({ revised: [], unparsed: ['S1', 'S2'], fixed: [], introduced: [] });
    const [, first, second] = revisions[2]!.prompt.split(/^- S\d+ \| /m);
    expect(first).toContain('No parseable revision for key S1 in the preceding round');
    expect(first).toMatch(/Prior repair changed deterministic checks: no longer failed \[MISSING_DEPENDENCY\].*newly failed \[INFEASIBLE_TIMING\]/);
    expect(second).toContain('No parseable revision for key S2 in the preceding round');
    expect(second).not.toContain('Prior repair changed deterministic checks');
    expect(s1(reading).status).toBe('SURVIVED');
  });

  it('stops after two rounds that fix nothing, and rejects on the confirmed defect', async () => {
    const id = await goal('Write the operations handbook for our team within 90 days', 'A handbook the team uses');
    const { model, calls } = lane({ revise: () => 'broken' });
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    expect(calls.filter((c) => c.role === 'REVISER')).toHaveLength(OBJECTIVE_REPAIR_STALL_ROUNDS);
    const it = iterationsOf(reading);
    expect(it.slice(1).every((one) => one.fixed.length === 0)).toBe(true);
    expect(reading.decision.elapsedMs).toEqual(expect.any(Number));
    for (const round of it.slice(1)) {
      expect(round).toMatchObject({ elapsedMs: expect.any(Number), revisionMs: expect.any(Number), critiqueMs: expect.any(Number) });
    }
    expect(it[it.length - 1]!.stopped).toBe('NO_PROGRESS');
    expect(s1(reading).status).toBe('REJECTED');
    expect(s1(reading).rejectedBecause.join(' ')).toMatch(/MISSING_DEPENDENCY.*\(code, critique round 3\)/);
  });

  it('distinguishes code checks from critic findings in revision without clearing unresolved criticals', async () => {
    const id = await goal('Write the operations handbook for our team within 60 days', 'A handbook the team uses');
    const { model, calls } = lane({
      revise: () => 'fixed',
      critic: (_round, keys) => keys.includes('S1')
        ? [{ strategy: 'S1', kind: 'OTHER', severity: 'CRITICAL', detail: 'no reviewer signs off the chapters', constraint: '' }]
        : [],
    });
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    const prompt = calls.find((c) => c.role === 'REVISER')!.prompt;
    expect(prompt).toContain('[CODE CRITICAL MISSING_DEPENDENCY]');
    expect(prompt).toContain('[MODEL CRITICAL OTHER] no reviewer signs off the chapters');
    expect(prompt).toContain('check its claim against the exact stated premise and the affected step');
    expect(prompt).not.toContain('each confirmed by code');
    expect(s1(reading).status).toBe('REJECTED');
    expect(s1(reading).rejectedBecause.join(' ')).toMatch(/no reviewer signs off the chapters \(critic, critique round \d+\)/);
  });

  it('a revision that does not parse is asked for again, never a rejection', async () => {
    const id = await goal('Write the operations handbook for our team within 120 days', 'A handbook the team uses');
    const { model } = lane({ revise: (round) => (round === 2 ? 'garbage' : 'fixed') });
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    const it = iterationsOf(reading);
    expect(it[1]).toMatchObject({ round: 2, unparsed: ['S1'], revised: [] });
    expect(it[1]!.critiqueMs).toBeUndefined();
    expect(it[2]).toMatchObject({ round: 3, revised: ['S1'] });
    expect(s1(reading).status).toBe('SURVIVED');
    expect(JSON.stringify(reading.strategies)).not.toMatch(/no valid revision/);
  });

  it('uses the complete keyed revision shape and identifies the unusable prior reply on retry', async () => {
    const id = await goal('Write the operations handbook for our team within 120 days', 'A handbook the team uses');
    const { model, calls } = lane({ revise: (round) => (round === 2 ? 'garbage' : 'fixed') });
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    const revisions = calls.filter((call) => call.role === 'REVISER');
    expect(revisions).toHaveLength(2);
    expect(revisions[0]!.prompt).toContain('{"strategies":[{"key":"<the same key>","name":');
    expect(revisions[0]!.prompt).not.toContain('No parseable revision for key');
    expect(revisions[1]!.prompt).toContain('No parseable revision for key S1 in the preceding round');
    expect(revisions[1]!.prompt).toContain('Keep its key and include every required field at the top level of the strategy.');
    expect(iterationsOf(reading)[1]).toMatchObject({ revised: [], unparsed: ['S1'] });
    expect(iterationsOf(reading)[2]).toMatchObject({ revised: ['S1'], unparsed: [] });
    expect(reading.critique).toHaveLength(2);
    expect(s1(reading).status).toBe('SURVIVED');
  });

  it.each([true, false])('retries an unusable reply on the last repair round (retry usable: %s)', async (usable) => {
    const id = await goal('Write the operations handbook for our team within 120 days', 'A handbook the team uses');
    const { model, calls } = lane({
      revise: (attempt) => attempt === 6 || (attempt === 7 && !usable) ? 'garbage' : 'fixed',
      critic: (round) => round < 6 ? [{
        strategy: 'S1',
        kind: round % 2 ? 'OTHER' : 'UNHANDLED_OBLIGATION',
        severity: 'CRITICAL',
        detail: round % 2 ? 'no reviewer signs off the chapters' : 'no owner is assigned to publish the handbook',
      }] : [],
    });
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    const revisions = calls.filter((call) => call.role === 'REVISER');
    expect(revisions).toHaveLength(6);
    expect(revisions[5]!.prompt).toContain('No parseable revision in the preceding attempt');
    expect(iterationsOf(reading)).toHaveLength(6);
    expect(iterationsOf(reading)[5]).toMatchObject(usable
      ? { round: 6, revised: ['S1'], unparsed: [], stopped: 'NO_CRITICAL' }
      : { round: 6, revised: [], unparsed: ['S1'], stopped: 'MAX_ROUNDS' });
    expect(s1(reading).status).toBe(usable ? 'SURVIVED' : 'REJECTED');
    expect(reading.verdict).not.toBe('DEGRADED');
  });

  it.each(['unchanged', 'outcome', 'governing intent'] as const)(
    'carries a checked rejected draft across a degraded retry only in the same context (%s)',
    async (change) => {
      const id = await goal(
        'Write the operations handbook for our team within 45 days. All case facts follow and are authoritative. No outside research is permitted. The team has two staff members available.',
        'A handbook the team uses',
      );
      const gate = await import('../server/services/intent/gate.ts');
      await gate.seedOwnerIntents();
      onTestFinished(gate.forgetIntentCache);
      const governing = (await gate.governing(gate.PLANNING_SYSTEM_INTENT))!;
      const options = { construction: false, sendNeeds: (async () => []) as never };
      const checked = lane({ revise: () => 'broken' });
      const firstModel: ObjectiveModel = (...args) => {
        if (args[0] !== 'CRITIC') args[3]?.onServed?.('first-writer');
        return checked.model(...args);
      };
      const first = (await planObjective(id, { ...options, now, model: firstModel }))!.reading;
      expect(s1(first).status).toBe('REJECTED');
      expect(s1(first).rejectedBecause.join(' ')).toContain('MISSING_DEPENDENCY');

      const attempt = lane({ revise: () => 'fixed' });
      let criticPasses = 0;
      const interrupted: ObjectiveModel = async (...args) => {
        if (args[0] === 'CRITIC' && ++criticPasses > 1) return '';
        if (args[0] !== 'CRITIC') args[3]?.onServed?.('interrupted-writer');
        return await attempt.model(...args);
      };
      const retryAt = new Date(now.getTime() + OBJECTIVE_DEGRADED_RETRY_MS);
      const degraded = (await planObjective(id, { ...options, now: retryAt, model: interrupted }))!.reading;
      expect(degraded.verdict).toBe('DEGRADED');
      expect(degraded.decision.provenance).toMatchObject({ governingIntent: headerOf(governing) });
      expect(degraded.decision.failedRound).toMatchObject({ stage: 're-critique' });
      expect(s1(degraded)).toMatchObject({
        status: 'REJECTED',
        strategy: { steps: [{}, { dependsOn: ['9'] }] },
        uncritiquedRevision: { steps: [{}, { dependsOn: ['1'] }] },
      });

      if (change === 'outcome') {
        await getDb().run('UPDATE workstreams SET outcome = ? WHERE id = ?', ['A handbook with a new coverage appendix', id]);
      } else if (change === 'governing intent') {
        const correction = nextIntentVersion({
          ...governing, verbatim: `${governing.verbatim}\nInclude a fixture checklist in each plan.`,
          sourceLocator: 'local test fixture', createdAt: new Date().toISOString(),
        }, governing);
        await insertIntent(correction);
        gate.forgetIntentCache();
      }
      const healthy = lane({ revise: () => 'fixed' });
      const at = new Date(retryAt.getTime() + OBJECTIVE_DEGRADED_RETRY_MS);
      const critiqueRoutes: unknown[] = [];
      const fresh: ObjectiveModel = (...args) => {
        if (args[0] === 'CRITIC') critiqueRoutes.push(args[3]?.writerRoutes);
        else args[3]?.onServed?.('fresh-writer');
        return healthy.model(...args);
      };
      const restored = (await planObjective(id, { ...options, now: at, model: fresh }))!.reading;
      const reviserPrompt = healthy.calls.find((call) => call.role === 'REVISER')?.prompt;
      expect(critiqueRoutes).toHaveLength(2);
      expect(s1(restored).status).toBe('SURVIVED');
      if (change !== 'unchanged') {
        if (change === 'outcome') expect(restored.inputsDigest).not.toBe(first.inputsDigest);
        if (change === 'governing intent') expect(restored.inputsDigest).toBe(first.inputsDigest);
        expect(reviserPrompt).not.toContain('a previous reading rejected it because:');
        expect(restored.decision.acrossReadings).toBeUndefined();
      } else {
        expect(restored.inputsDigest).toBe(first.inputsDigest);
        expect(reviserPrompt).toMatch(/a previous reading rejected it because: \[MISSING_DEPENDENCY\]/);
        expect(restored.decision.acrossReadings).toMatchObject({ previousReadingId: degraded.id });
        expect(critiqueRoutes).toEqual(Array.from({ length: 2 }, () => ({
          labels: ['first-writer', 'interrupted-writer', 'fresh-writer'],
          incomplete: false,
        })));
      }
    },
  );

  it('a reading left with confirmed critical findings is due again after the retry interval, and the next one repairs what it rejected', async () => {
    const id = await goal('Write the operations handbook for our team within 45 days', 'A handbook the team uses');
    const stuck = lane({ revise: () => 'broken' });
    const first = (await planObjective(id, { now, model: stuck.model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    expect(s1(first).status).toBe('REJECTED');

    // Held inside the retry interval; due after it — on the same inputs and refresh window.
    const healthy = lane({ revise: () => 'fixed' });
    expect(await advanceObjectivePlans(now, { model: healthy.model, construction: false, sendNeeds: (async () => []) as never })).toMatchObject({ read: 0, skipped: 'no goal due' });
    const later = new Date(now.getTime() + OBJECTIVE_DEGRADED_RETRY_MS);
    expect(await advanceObjectivePlans(later, { model: healthy.model, construction: false, sendNeeds: (async () => []) as never })).toMatchObject({ read: 1, goalId: id });
    const second = (await planObjective(id, { now: later, model: healthy.model, construction: false }))!;
    expect(second.created).toBe(false);
    const reading = second.reading;
    expect(reading.readingKey).toBe(`${first.readingKey}~1`);

    // Seeded: the rejected strategy came back as S1 with why it was rejected; the strategist was asked only for the rest.
    const reviser = healthy.calls.find((c) => c.role === 'REVISER')!;
    expect(reviser.prompt).toMatch(/a previous reading rejected it because: \[MISSING_DEPENDENCY\]/);
    expect(healthy.calls.find((c) => c.role === 'STRATEGIST')!.prompt).toMatch(/Mechanisms already held — propose OTHER ones: interview each team lead/);
    expect(s1(reading).status).toBe('SURVIVED');
    const across = (reading.decision as { acrossReadings: { previousReadingId: string; seeded: { key: string; from: string }[]; found: unknown[]; fixed: { kind: string }[]; introduced: unknown[] } }).acrossReadings;
    expect(across.previousReadingId).toBe(first.id);
    expect(across.seeded).toEqual([{ key: 'S1', from: 'S1', status: 'SURVIVED' }]);
    // The first critique of this reading still found the defect the last reading left: nothing fixed between readings yet…
    expect(across.fixed).toEqual([]);
    expect(across.introduced).toEqual([]);
    // …and this reading's own loop fixed it.
    expect(iterationsOf(reading)[1]!.fixed.map((d) => d.kind)).toEqual(['MISSING_DEPENDENCY']);
    // A reading with nothing left critical is held.
    expect(await advanceObjectivePlans(new Date(later.getTime() + OBJECTIVE_DEGRADED_RETRY_MS), { model: healthy.model, construction: false })).toMatchObject({ read: 0, skipped: 'no goal due' });
  });

  it.each(['confirmed critical', 'failed re-critique'])('gives %s a bounded turn before ordinary refresh and resumes regular order after restart', async (unfinished) => {
    const older = lane({ revise: () => 'fixed' });
    const olderRevision = 'aaaaaaaaaaaa';
    const currentRevision = 'bbbbbbbbbbbb';
    const modelOptions = { construction: false, sendNeeds: (async () => []) as never };
    const ordinary = [];
    const broken = lane({ revise: () => 'broken' });
    for (let index = 0; index < 5; index++) {
      const id = await goal(`Write handbook volume ${index + 1} within 60 days`, 'A handbook the team uses');
      ordinary.push(id);
      await planObjective(id, { ...modelOptions, model: index === 1 ? broken.model : older.model, revision: olderRevision, now: new Date(now.getTime() + index) });
    }
    const changed = (await latestObjectiveReading(ordinary[1]!))!;
    expect(s1(changed).status).toBe('REJECTED');
    await getDb().run('UPDATE workstreams SET outcome = ? WHERE id = ?', ['A handbook with current operating procedures', ordinary[1]!]);
    const repair = await goal('Write the shift handoff handbook within 60 days', 'A handbook the team uses');
    const repairAt = new Date(now.getTime() + 5 * 60_000);
    let critiques = 0;
    const failedCritic: ObjectiveModel = async (...args) => {
      if (args[0] === 'CRITIC' && ++critiques > 1) return 'Reply without the required findings';
      return broken.model(...args);
    };
    const model = unfinished === 'failed re-critique' ? failedCritic : broken.model;
    const first = (await planObjective(repair, { ...modelOptions, model, now: repairAt, revision: currentRevision }))!.reading;
    if (unfinished === 'failed re-critique') expect(first).toMatchObject({ verdict: 'DEGRADED', decision: { failedRound: { stage: 're-critique' } } });
    else expect(s1(first).status).toBe('REJECTED');
    const nextRepair = await goal('Write the quality control handbook within 60 days', 'A handbook used for batch audits');
    const nextRepairFirst = (await planObjective(nextRepair, { ...modelOptions, model: lane({ revise: () => 'broken' }).model, now: new Date(repairAt.getTime() + 1), revision: currentRevision }))!.reading;

    const fresh = await goal('Write a first checklist within 60 days', 'A checklist used during shift changes');
    const dueAt = new Date(repairAt.getTime() + OBJECTIVE_DEGRADED_RETRY_MS);
    const options = { ...modelOptions, model: older.model, revision: currentRevision };
    expect(await advanceObjectivePlans(new Date(dueAt.getTime() - 1), options)).toMatchObject({ read: 1, goalId: fresh });
    expect((await latestObjectiveReading(repair))?.id).toBe(first.id);

    const query = vi.spyOn(getDb(), 'all');
    let startModel!: () => void;
    let releaseModel!: () => void;
    const started = new Promise<void>((resolve) => { startModel = resolve; });
    const released = new Promise<void>((resolve) => { releaseModel = resolve; });
    const preference = advanceObjectivePlans(dueAt, { ...options, model: async (...args) => {
      startModel();
      await released;
      return older.model(...args);
    } });
    try {
      await started;
      expect(await advanceObjectivePlans(dueAt, options)).toMatchObject({ read: 0, skipped: 'a reading is in flight' });
      releaseModel();
      expect(await preference).toMatchObject({ read: 1, goalId: repair });
      expect((await preference).selection).toMatchObject({
        preferred: 'OFFERED', selectedTurn: 'PREFERRED_REPAIR',
        candidates: [
          { goalId: ordinary[1], turn: 'PREFERRED_REPAIR', outcome: 'PREFERRED_INPUTS_CHANGED' },
          { goalId: repair, turn: 'PREFERRED_REPAIR', outcome: 'SELECTED' },
        ],
      });
      const batch = query.mock.calls.filter(([sql]) => sql.includes('JOIN goal_objective_readings r ON r.id'));
      expect(batch).toHaveLength(1);
      expect(batch[0]?.[1]?.length).toBeLessThanOrEqual(9);
    } finally {
      releaseModel();
      query.mockRestore();
      await preference;
    }
    expect(await latestObjectiveReading(repair)).toMatchObject({
      readingKey: `${first.readingKey}~1`, decision: { schedulerTurn: 'PREFERRED_REPAIR' },
    });
    await restartDatabase();
    expect(await advanceObjectivePlans(new Date(dueAt.getTime() + 1), options)).toMatchObject({ read: 1, goalId: ordinary[0] });
    expect(await latestObjectiveReading(ordinary[0]!)).toMatchObject({ decision: { schedulerTurn: 'REGULAR' } });
    expect((await latestObjectiveReading(nextRepair))?.id).toBe(nextRepairFirst.id);
    const database = getDb();
    const originalAll = database.all.bind(database);
    const failMetadata = vi.spyOn(database, 'all').mockImplementationOnce(originalAll).mockRejectedValueOnce(new Error('optional metadata unavailable'));
    try {
      expect(await advanceObjectivePlans(new Date(dueAt.getTime() + 2), options)).toMatchObject({ read: 1, goalId: ordinary[1] });
      expect((await latestObjectiveReading(ordinary[1]!))?.inputsDigest).not.toBe(changed.inputsDigest);
    } finally {
      failMetadata.mockRestore();
    }
    expect(await advanceObjectivePlans(new Date(dueAt.getTime() + 3), options)).toMatchObject({ read: 1, goalId: nextRepair });
  }, 45_000);

});

describe('objective generation breadth across readings', () => {
  const opts = { construction: false, sendNeeds: (async () => []) as never };
  const next = new Date(now.getTime() + OBJECTIVE_DEGRADED_RETRY_MS);
  const closedIntent = 'Produce a complete internal handbook within 120 days. All case facts follow and are authoritative. The team has two staff members available. The internal notes are already available.';

  function generate(indices: number[], critiqueReply = '{"findings":[]}') {
    const roles: ObjectiveRole[] = [];
    const model: ObjectiveModel = async (role) => {
      roles.push(role);
      return role === 'STRATEGIST'
        ? JSON.stringify({ strategies: indices.map((i) => {
            const proposal = strategy(i, false);
            if (i === 0) (proposal.steps as { days?: number }[])[0]!.days = undefined;
            return proposal;
          }) })
        : critiqueReply;
    };
    return { model, roles };
  }

  it.each([true, false])('only carries unjudged generation candidates on the same inputs (%s)', async (sameInputs) => {
    const id = await goal(closedIntent, 'An independently checked handbook');
    const first = generate([0, 1]);
    const short = (await planObjective(id, { ...opts, now, model: first.model }))!.reading;
    expect(short.verdict).toBe('DEGRADED');
    expect(short.strategies).toHaveLength(2);
    expect(short.critique).toEqual([]);
    expect(first.roles).toEqual(['STRATEGIST', 'STRATEGIST']);
    if (!sameInputs) await getDb().run('UPDATE workstreams SET outcome = ? WHERE id = ?', ['A handbook with a coverage appendix', id]);

    const second = generate([2, 3]);
    const retry = (await planObjective(id, { ...opts, now: next, model: second.model }))!.reading;
    if (sameInputs) {
      expect(second.roles).toEqual(['STRATEGIST', 'CRITIC']);
      expect(retry.decision.generationCarry).toEqual({ readingId: short.id, candidates: 2 });
      expect(retry.decision.acrossReadings).toBeUndefined();
      expect(retry.critique).toHaveLength(1);
      expect(retry.strategies.map((j) => (j as { strategy: { mechanism: string } }).strategy.mechanism)).toEqual(MECHANISMS);
      expect(retry.strategies[0]).toMatchObject({ strategy: { steps: [expect.objectContaining({ days: null }), expect.anything()] } });
    } else {
      expect(retry.verdict).toBe('DEGRADED');
      expect(retry.decision.generationCarry).toBeUndefined();
      expect(second.roles).toEqual(['STRATEGIST', 'STRATEGIST']);
      expect(retry.critique).toEqual([]);
    }
  });

  it('does not carry candidates when a linked source changes under the same ref', async () => {
    const id = await goal(closedIntent, 'An independently checked handbook');
    const { linkWorkstream, supersedeLink } = await import('../server/repos/register.ts');
    const source = { workstreamId: id, kind: 'PASSAGE', ref: 'psg_handbook_notes', relation: 'EVIDENCE', recordedBy: 'BRAIN' } as const;
    const link = await linkWorkstream({ ...source, label: 'The operations notes contain an inventory' });
    const short = (await planObjective(id, { ...opts, now, model: generate([0, 1]).model }))!.reading;
    expect(short.verdict).toBe('DEGRADED');
    expect(await supersedeLink(link.id, 'Corrected source label')).toBe(true);
    await linkWorkstream({ ...source, label: 'The operations notes omit the inventory' });
    const second = generate([2, 3]);
    const retry = (await planObjective(id, { ...opts, now: next, model: second.model }))!.reading;
    expect(retry.verdict).toBe('DEGRADED');
    expect(retry.decision.generationCarry).toBeUndefined();
    expect(second.roles).toEqual(['STRATEGIST', 'STRATEGIST']);
  });

  it('does not carry candidates when the owner supplied no authoritative premise block', async () => {
    const id = await goal('Produce a complete internal handbook within 120 days', 'An independently checked handbook');
    await planObjective(id, { ...opts, now, model: generate([0, 1]).model });
    const second = generate([2, 3]);
    const retry = (await planObjective(id, { ...opts, now: next, model: second.model }))!.reading;
    expect(retry.verdict).toBe('DEGRADED');
    expect(retry.decision.generationCarry).toBeUndefined();
    expect(second.roles).toEqual(['STRATEGIST', 'STRATEGIST']);
  });

  it.each([true, false])('passes carried writer identities to the critic (source route reported: %s)', async (reported) => {
    const id = await goal(closedIntent, 'An independently checked handbook');
    const first = generate([0, 1]);
    const short = (await planObjective(id, { ...opts, now, model: (role, system, prompt, options) => {
      options?.onRequested?.('configured-alias');
      if (reported) options?.onServed?.('prior-writer');
      return first.model(role, system, prompt, options);
    } }))!.reading;
    const second = generate([2, 3]);
    const suppliedRoutes: unknown[] = [];
    const retry = (await planObjective(id, { ...opts, now: next, model: (role, system, prompt, options) => {
      if (role === 'STRATEGIST') options?.onServed?.('current-writer');
      if (role === 'CRITIC') suppliedRoutes.push(options?.writerRoutes);
      return second.model(role, system, prompt, options);
    } }))!.reading;
    expect(retry.decision.generationCarry).toMatchObject({ readingId: short.id, candidates: 2 });
    const inherited = { labels: reported ? ['prior-writer'] : [], incomplete: !reported };
    expect(retry.calls.carriedWriterRoutes).toEqual(inherited);
    expect(suppliedRoutes).toEqual([{ labels: [...inherited.labels, 'current-writer'], incomplete: inherited.incomplete }]);
  });

  it('keeps carried model observations through a second shortfall and rejects an overlapping re-critique', async () => {
    const id = await goal(closedIntent, 'An independently checked handbook');
    const writerModels = ['prior-model', 'conflicting-prior-model'];
    let calls = 0;
    const first = generate([0, 1, 2, 3]);
    const short = (await planObjective(id, { ...opts, now, model: async (role, system, prompt, options) => {
      options?.onServed?.('prior-writer');
      if (++calls === 1) options?.onReportedModels?.(writerModels);
      const reply = JSON.parse(await first.model(role, system, prompt, options));
      reply.strategies[2].steps = [];
      reply.strategies[3].steps = [];
      return JSON.stringify(reply);
    } }))!.reading;
    expect(short.strategies).toHaveLength(2);
    expect(first.roles).toEqual(['STRATEGIST', 'STRATEGIST']);

    const second = generate([2, 2]);
    const stillShort = (await planObjective(id, { ...opts, now: next, model: (role, system, prompt, options) => {
      options?.onServed?.('second-writer');
      return second.model(role, system, prompt, options);
    } }))!.reading;
    expect(stillShort.decision.generationCarry).toMatchObject({ readingId: short.id, candidates: 2 });
    expect(stillShort.calls.carriedWriterRoutes).toEqual({ labels: ['prior-writer'], incomplete: false, reportedModels: writerModels });
    expect(stillShort.strategies).toHaveLength(3);
    expect(stillShort.critique).toEqual([]);
    expect(second.roles).toEqual(['STRATEGIST', 'STRATEGIST']);

    let critiques = 0;
    const model = laneObjectiveModel({
      config: {
        url: 'http://router.test/v1', key: null, models: ['current-writer', 'critic-alias'],
        dailyBudget: 10, timeoutMs: 1000, alternateModel: 'alternate-critic',
      },
      completer: async (_config, route, _system, prompt, options) => {
        options?.onServed?.(route);
        if (options?.json) {
          if (++critiques === 1) {
            options.onReportedModels?.(['independent-model']);
            return '{"findings":[{"strategy":"S1","kind":"OTHER","severity":"CRITICAL","detail":"no reviewer signs off the chapters","constraint":""}]}';
          }
          options.onReportedModels?.([route === 'critic-alias' ? writerModels[1]! : 'alternate-model']);
          return '{"findings":[]}';
        }
        options?.onReportedModels?.(['current-model']);
        const revising = /^- S1 \|/m.test(prompt);
        return JSON.stringify({ strategies: revising ? [strategy(0, false, 'S1')] : [strategy(3, false)] });
      },
    })!;
    const complete = (await planObjective(id, {
      ...opts, now: new Date(next.getTime() + OBJECTIVE_DEGRADED_RETRY_MS), model,
    }))!.reading;
    expect(complete.decision.generationCarry).toMatchObject({ readingId: stillShort.id, candidates: 3 });
    expect(complete.calls.carriedWriterRoutes).toEqual({
      labels: ['prior-writer', 'second-writer'], incomplete: false, reportedModels: writerModels,
    });
    expect(complete.strategies.map((row) => (row as { strategy: { mechanism: string } }).strategy.mechanism)).toEqual(MECHANISMS);
    const attempts = Array.isArray(complete.calls.attempts) ? complete.calls.attempts : [];
    expect(attempts.map(({ role, requestedModel, outcome }) => ({ role, requestedModel, outcome }))).toEqual([
      { role: 'STRATEGIST', requestedModel: 'current-writer', outcome: 'ANSWERED' },
      { role: 'CRITIC', requestedModel: 'critic-alias', outcome: 'ANSWERED' },
      { role: 'REVISER', requestedModel: 'current-writer', outcome: 'ANSWERED' },
      { role: 'CRITIC', requestedModel: 'critic-alias', outcome: 'FAILED' },
      { role: 'CRITIC', requestedModel: 'alternate-critic', outcome: 'ANSWERED' },
    ]);
    expect(attempts[3]).toMatchObject({ reportedModels: [writerModels[1]] });
    expect(complete.critique).toHaveLength(2);
    expect(s1(complete).status).toBe('SURVIVED');
  });

  it('does not carry proposals from a failed initial critique as a generation shortfall', async () => {
    const id = await goal(closedIntent, 'An independently checked handbook');
    const first = generate([0, 1, 2, 3], '');
    const unjudged = (await planObjective(id, { ...opts, now, model: first.model }))!.reading;
    expect(unjudged.decision.failedRound).toMatchObject({ stage: 'initial-critique' });
    const second = generate([2, 3]);
    const retry = (await planObjective(id, { ...opts, now: next, model: second.model }))!.reading;
    expect(retry.verdict).toBe('DEGRADED');
    expect(retry.decision.generationCarry).toBeUndefined();
    expect(second.roles).toEqual(['STRATEGIST', 'STRATEGIST']);
  });
});
