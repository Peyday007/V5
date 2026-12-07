import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { createGoal } from '../server/repos/russellAuthority.ts';
import { getCandidate } from '../server/repos/russellCandidates.ts';
import { buyersOf } from '../server/services/knowledge/discovery.ts';
import { marketCodeIn } from '../server/domain/commercialKnowledge.ts';
import type { KnowledgeFactRow } from '../server/domain/types.ts';

let projectId = '';
let userId = '';

beforeEach(async () => {
  const fixture = await freshProject();
  projectId = fixture.project.id;
  const user = await createUser({
    email: `gb2-${Math.random().toString(36).slice(2, 10)}@example.test`,
    displayName: 'Owner',
    password: 'correct horse battery staple',
  });
  userId = user.id;
});

const SUBJECTS = [
  { name: 'Commercial laundry services in Germany', market: 'DE' },
  { name: 'Dental laboratories in Texas', market: 'US-48' },
  { name: 'Cold-chain logistics in Kenya', market: 'KE' },
] as const;
const T0 = '2026-11-01T00:00:00.000Z';

describe('the market a subject names reaches the question and the fact read', () => {
  it('reads a stated market, and none when none is stated', () => {
    expect(marketCodeIn(SUBJECTS[0].name)).toBe('DE');
    expect(marketCodeIn(SUBJECTS[1].name)).toBe('US-48');
    expect(marketCodeIn(SUBJECTS[2].name)).toBe('KE');
    expect(marketCodeIn('Freight brokerage in the United States')).toBe('US');
    expect(marketCodeIn('Thai restaurants')).toBeNull();
    expect(marketCodeIn('Solar installers in New Mexico')).toBe('US-35');
    expect(marketCodeIn('Commercial cleaning')).toBeNull();
    expect(marketCodeIn('Exporters between Germany and Kenya')).toBeNull();
  });

  it('reads a state\'s own figures when Brain holds them, the nation\'s otherwise, and never another country\'s', () => {
    const fact = (geo: string, value: number): KnowledgeFactRow =>
      ({ id: `f-${geo}`, subject_key: `CBP|621210|${geo}`, naics: '621210', metric: 'ESTABLISHMENTS', size_class: 'ALL', geo_code: geo, value, epistemic: 'FACT', unit: 'establishments', period: '2022', source_title: 'CBP', source_url: 'https://www.census.gov/', observed_at: T0, basis: null }) as unknown as KnowledgeFactRow;
    const titles = new Map([['621210', 'Offices of Dentists']]);
    const texas = buyersOf('621', titles, [fact('US', 130_000), fact('US-48', 11_000)], 'US-48');
    expect(texas[0]?.establishments).toBe(11_000);
    const ohio = buyersOf('621', titles, [fact('US', 130_000)], 'US-39');
    expect(ohio[0]?.establishments).toBe(130_000);
    // Kenya: no published count is held, and the national US count is never read in its place.
    const kenya = buyersOf('621', titles, [fact('US', 130_000)], 'KE');
    expect(kenya.every((one) => one.establishments === null)).toBe(true);
    expect(buyersOf('621', titles, [fact('US', 130_000)])[0]?.establishments).toBe(130_000);
  });
});

describe('a queued round is not retired while the backlog holds it', () => {
  it('keeps the QUEUED idea\'s round OPEN past six hours and still retires one never judged', async () => {
    const { activate } = await import('../server/services/cash/lifecycle.ts');
    const { listRounds } = await import('../server/repos/cashDiscovery.ts');
    const { harvest, UNLAUNCHED_GOAL_ROUND_MS } = await import('../server/services/cash/discovery.ts');
    const { createWorkstream, getWorkstream } = await import('../server/repos/register.ts');
    const { setTerms } = await import('../server/services/goals/decide.ts');
    const { setTarget } = await import('../server/services/goals/target.ts');
    const { advanceGoalPlans, forgetGoalReadings } = await import('../server/services/goals/plan.ts');
    const { RESEARCH_WORK_CLASS } = await import('../server/services/russell/launch.ts');
    forgetGoalReadings();
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize additional usable cash over the next few weeks.' })).ok).toBe(true);
    await createGoal({ projectId, ownerUserId: userId, createdByUserId: userId, name: 'Research grant', allowedWork: [RESEARCH_WORK_CLASS], maxMissions: 100, maxFragments: 1000, maxConcurrent: 4, maxProbes: 10 });
    const day = 86_400_000;
    const g = await createWorkstream({ projectId, title: 'Collect cash fast', intent: 'Collect settled cash.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    await setTerms(g.id, { dueAt: new Date(Date.now() + 25 * day).toISOString(), ownerUserId: userId }, `person:${userId}`);
    expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 100_000_000, currency: 'USD', projectId, capitalCeilingCents: 300_000, hoursCeiling: 200, now: new Date(Date.now() - 60_000) } as Parameters<typeof setTarget>[0])).ok).toBe(true);
    const start = Date.now();
    const goalRounds = async () => (await listRounds(projectId)).filter((r) => r.state === 'OPEN' && r.bucketId.startsWith(`goal-${g.id}`));
    for (let k = 0; k < 8 && (await goalRounds()).length < 2; k += 1) await advanceGoalPlans(new Date(start + k * 31 * 60_000));
    const [queued, unjudged] = await goalRounds();
    expect(queued && unjudged).toBeTruthy();

    // One idea judged and waiting in the launch queue; the other never judged. Both unlaunched past the clock.
    await getDb().run("UPDATE russell_candidates SET state = 'QUEUED', priority = 'WORTH_DOING' WHERE id = ?", [queued!.candidateId]);
    const old = new Date(Date.now() - UNLAUNCHED_GOAL_ROUND_MS - 2 * 3_600_000).toISOString();
    for (const r of [queued!, unjudged!]) await getDb().run('UPDATE cash_discovery_rounds SET opened_at = ? WHERE id = ?', [old, r.id]);

    await harvest({ projectId, limit: 50 });
    const after = await listRounds(projectId);
    expect(after.find((r) => r.id === queued!.id)!.state).toBe('OPEN');
    expect((await getCandidate(queued!.candidateId))!.state).toBe('QUEUED');
    expect(after.find((r) => r.id === unjudged!.id)!.state).toBe('ABANDONED');
  });
});
