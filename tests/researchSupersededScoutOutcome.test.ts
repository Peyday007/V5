/**
 * RESEARCH:WASTED:"Brain direction to scout for a goal" — a scouted direction the goal's grounded routes replaced is
 * archived with `SUPERSEDED_PREFIX` (goals/routeProposal.ts supersedeScouts): its research informed those routes. The
 * funnel's outcome measurement read every ARCHIVED advanced opening as WASTED, so every scout whose research worked was
 * recorded as research that changed no decision. Its outcome is its successors'.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { advancedOutcome, screeningPerformance, type OutcomeOpening } from '../server/domain/researchFunnel.ts';
import { outcomesOf } from '../server/services/research/researchOperation.ts';
import { routeRecordId, SUPERSEDED_PREFIX } from '../server/domain/routeOrigin.ts';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity } from '../server/repos/cashPortfolio.ts';
import { createWorkstream, recordWorkstreamEvent } from '../server/repos/register.ts';
import { getDb } from '../server/db/database.ts';
import { FUNNEL_EVENT } from '../server/services/research/researchOperation.ts';
import { researchDefects } from '../server/services/improvement/scoreboard.ts';

const SCOUT_METHOD = 'Brain direction to scout for a goal (a hypothesis to check before anything is priced; no published source yet)';
const GOAL = 'ws_goal1';

const scout = (over: Partial<OutcomeOpening> = {}): OutcomeOpening & { source: string; mechanism: string | null } => ({
  id: 'cop_scout',
  state: 'ARCHIVED',
  archivedReason: `${SUPERSEDED_PREFIX} its research informed the routes proposed next (Route A)`,
  externalRecordId: routeRecordId(GOAL, 'scout-a'),
  createdAt: '2026-12-01T00:00:00.000Z',
  source: SCOUT_METHOD,
  mechanism: null,
  ...over,
});
const route = (id: string, state: string, over: Partial<OutcomeOpening> = {}) => ({
  id,
  state,
  archivedReason: null,
  externalRecordId: routeRecordId(GOAL, id),
  createdAt: '2026-12-02T00:00:00.000Z',
  source: 'Brain route for a goal',
  mechanism: null,
  ...over,
});

describe('a superseded scouted direction is judged by the routes its research informed', () => {
  it('reproduces the recorded class: superseded scout whose route reached planning is USEFUL, not WASTED', () => {
    const opps = [scout(), route('cop_route_a', 'READY')];
    const passes = [{ at: '2026-12-01T01:00:00.000Z', cut: null, shape: {}, advanced: [{ id: 'cop_scout', question: 'q', decisionValue: 1, exploration: false }], deferred: [], rejected: [], ready: [], audit: [] }];
    const outcomes = outcomesOf(passes as never, opps, [], [], null);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.outcome).toBe('USEFUL');
    expect(outcomes[0]!.method).toBe(SCOUT_METHOD);
    expect(screeningPerformance(outcomes).byMethod.find((m) => m.method === SCOUT_METHOD)!.wasted).toBe(0);
  });

  it('is WASTED when every successor route ended refuted', () => {
    expect(advancedOutcome(scout(), [scout(), route('cop_r1', 'DECLINED'), route('cop_r2', 'ARCHIVED', { archivedReason: 'no buyer pays' })])).toBe('WASTED');
  });

  it('is PENDING while any successor is still worked, or none is visible', () => {
    expect(advancedOutcome(scout(), [scout(), route('cop_r1', 'DECLINED'), route('cop_r2', 'EVIDENCE_CARD')])).toBe('PENDING');
    expect(advancedOutcome(scout(), [scout()])).toBe('PENDING');
  });

  it('ignores routes of another goal and routes filed before the scout', () => {
    const other = route('cop_other', 'READY', { externalRecordId: routeRecordId('ws_goal2', 'x') });
    const earlier = route('cop_old', 'READY', { createdAt: '2026-11-01T00:00:00.000Z' });
    expect(advancedOutcome(scout(), [scout(), other, earlier])).toBe('PENDING');
  });

  it('keeps a genuine end WASTED: archived for another reason, or declined', () => {
    const ready = route('cop_r', 'READY');
    expect(advancedOutcome(scout({ archivedReason: 'exhausted: no payer found' }), [ready])).toBe('WASTED');
    expect(advancedOutcome(scout({ archivedReason: null }), [ready])).toBe('WASTED');
    expect(advancedOutcome(scout({ state: 'DECLINED', archivedReason: null }), [ready])).toBe('WASTED');
  });

  it('reads a ready opening as USEFUL and a live one as PENDING', () => {
    expect(advancedOutcome(scout({ state: 'EXECUTING' }), [])).toBe('USEFUL');
    expect(advancedOutcome(scout({ state: 'DISCOVERED' }), [])).toBe('PENDING');
    expect(advancedOutcome(undefined, [])).toBe('PENDING');
  });
});

/**
 * The weakness itself is filed from `researchDefects` (services/improvement/scoreboard.ts): its samples are the
 * recorded "<cop_id> ended ARCHIVED". So the recorded class is reproduced at that producer, through real rows: a funnel
 * pass advanced a scout, the goal's proposal superseded it, and its successor route reached planning.
 */
describe('the RESEARCH:WASTED producer does not file a superseded scout whose successor reached planning', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';
  let goalId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `scout-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Find fast cash with little capital.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
    goalId = (await createWorkstream({ projectId, title: 'Cash', intent: 'Collect cash.', purpose: 'REVENUE_DIRECT', createdByUserId: userId })).id;
  });

  async function openingRow(title: string, key: string, source: string, state: string, createdAt: string, archivedReason: string | null = null): Promise<string> {
    const o = await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'RESALE' as never, currency: 'USD', sourceClaimId: null, source, externalRecordId: routeRecordId(goalId, key) });
    await getDb().run('UPDATE cash_opportunities SET state = ?, archived_reason = ?, created_at = ? WHERE id = ?', [state, archivedReason, createdAt, o.id]);
    return o.id;
  }

  async function advancedInAPass(id: string): Promise<void> {
    await recordWorkstreamEvent({ workstreamId: goalId, kind: FUNNEL_EVENT, summary: 'funnel pass', detail: { advanced: [{ id, question: 'q', decisionValue: 1, exploration: false }], deferred: [], rejected: [], ready: [], audit: [] }, actorRef: 'BRAIN' });
  }

  const window = () => ({ from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() });
  const wastedScouts = (causes: { cls: string; n: number }[]) => causes.filter((c) => c.cls === `WASTED:${SCOUT_METHOD}`).reduce((t, c) => t + c.n, 0);
  const earlier = new Date(Date.now() - 3_600_000).toISOString();
  const later = new Date(Date.now() - 1_800_000).toISOString();

  it('reproduces the recorded class: a superseded scout beside a READY successor route is not WASTED', async () => {
    const scoutId = await openingRow('Scout A', 'scout-a', SCOUT_METHOD, 'ARCHIVED', earlier, `${SUPERSEDED_PREFIX} its research informed the routes proposed next (Route A)`);
    await openingRow('Route A', 'route-a', 'Brain route for a goal', 'READY', later);
    await advancedInAPass(scoutId);
    const { from, to } = window();
    const defects = await researchDefects(from, to);
    expect(wastedScouts(defects.causes)).toBe(0);
    expect(defects.causes.flatMap((c) => (c as { samples?: string[] }).samples ?? [])).not.toContain(`${scoutId} ended ARCHIVED`);
  });

  it('still files a scout archived for a genuine reason as WASTED', async () => {
    const scoutId = await openingRow('Scout B', 'scout-b', SCOUT_METHOD, 'ARCHIVED', earlier, 'exhausted: no payer found');
    await openingRow('Route B', 'route-b', 'Brain route for a goal', 'READY', later);
    await advancedInAPass(scoutId);
    const { from, to } = window();
    const defects = await researchDefects(from, to);
    expect(wastedScouts(defects.causes)).toBe(1);
    expect(defects.defective).toBe(1);
  });
});
