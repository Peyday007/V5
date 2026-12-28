import { expect, it } from 'vitest';
import { interpretObjective } from '../server/services/goals/objectivePlan.ts';
import { interpretIntent, readObjective } from '../server/services/industry/construction/intent.ts';

const now = new Date('2026-11-14T12:00:00.000Z');

it('keeps a monthly cloud-bill baseline and reduction target out of available capital', () => {
  const intent = 'Within 45 days, cut the monthly cloud bill of a three-person SaaS company from $9,000 to under $5,000 without letting uptime fall below 99.9%.';
  const goal = { title: intent, intent, outcome: null, dueAt: null };
  const result = interpretObjective(goal, now);
  expect(result.constraints.find((one) => one.kind === 'BUDGET')).toBeUndefined();
  expect(result.resources).not.toEqual(expect.arrayContaining([expect.stringMatching(/^capital /)]));
  expect(result.constraints).toContainEqual(expect.objectContaining({ kind: 'STATED_RULE', statement: expect.stringContaining('from $9,000 to under $5,000') }));
  expect(result.constraints).toContainEqual(expect.objectContaining({ kind: 'DEADLINE', value: 45 }));

  const withBudget = interpretObjective({ ...goal, intent: `${intent} Migration budget is $1,200.` }, now);
  expect(withBudget.constraints).toContainEqual(expect.objectContaining({ kind: 'BUDGET', value: 1_200 }));
  expect(withBudget.resources).toContain('capital $1,200');
});

it('preserves a trailing deadline without turning a monthly cost target into revenue', () => {
  const intent = 'Reduce cloud costs from $9k/mo to below $5k/mo within 45 days.';
  expect(interpretIntent(intent).capital).toBeNull();
  expect(readObjective(intent, now)).toMatchObject({ kind: 'OTHER', amount: null, capitalCeiling: null, windowDays: 45 });
});

it('preserves a separate range of actual migration capital', () => {
  const intent = 'Lower monthly cloud costs from $9k to under $5k, with an available migration budget of 1k-2k.';
  expect(interpretIntent(intent).capital).toEqual({ low: 1_000, high: 2_000 });
});
