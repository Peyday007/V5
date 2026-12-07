/**
 * L6, free-form goals: the repair loop (owner priority, 2026-12-05). After one revision every strategy still critical
 * was rejected and nothing rebuilt it, a revision that failed to parse was a rejection, and every reading started from
 * nothing. Now revise → re-critique repeats while rounds fix something, a bad revision is asked for again, each round
 * records what it found, fixed and introduced, and a later reading starts from what the last one rejected.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createWorkstream } from '../server/repos/register.ts';
import {
  advanceObjectivePlans,
  OBJECTIVE_DEGRADED_RETRY_MS,
  OBJECTIVE_REPAIR_STALL_ROUNDS,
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
  /** The revision of S1 the reviser gives in each revise round (2, 3, …): broken, fixed, or not a strategy at all. */
  revise: (round: number) => 'broken' | 'fixed' | 'garbage';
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
    return JSON.stringify({ strategies: keys.map((k) => (what === 'garbage' ? { key: k, name: 'no steps' } : strategy(Number(k.slice(1)) - 1, what === 'broken', k))) });
  };
  return { model, calls };
}

const iterationsOf = (reading: { decision: unknown }) => (reading.decision as { iterations: RepairIteration[] }).iterations;
const s1 = (reading: { strategies: unknown[] }) => (reading.strategies as { strategy: { key: string }; status: string; rejectedBecause: string[] }[]).find((j) => j.strategy.key === 'S1')!;

describe('the repair loop', () => {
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
});
