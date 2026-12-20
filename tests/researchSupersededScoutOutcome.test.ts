/**
 * RESEARCH:WASTED:"Brain direction to scout for a goal" — a scouted direction the goal's grounded routes replaced is
 * archived with `SUPERSEDED_PREFIX` (goals/routeProposal.ts supersedeScouts): its research informed those routes. The
 * funnel's outcome measurement read every ARCHIVED advanced opening as WASTED, so every scout whose research worked was
 * recorded as research that changed no decision. Its outcome is its successors'.
 *
 * The weakness itself is filed from `researchDefects` (services/improvement/scoreboard.ts), which reads the rows, so
 * the reproducing case drives that entry point on a real database: a RESEARCH_FUNNEL_PASS advancing a scout, the scout
 * archived as superseded beside a READY successor route of the same goal, and no WASTED cause counted for it.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity } from '../server/repos/cashPortfolio.ts';
import { createWorkstream, recordWorkstreamEvent } from '../server/repos/register.ts';
import { getDb } from '../server/db/database.ts';
import { FUNNEL_EVENT } from '../server/services/research/researchOperation.ts';
import { researchDefects } from '../server/services/improvement/scoreboard.ts';
import { advancedOutcome, auditedOutcome, screeningPerformance, type OutcomeOpening } from '../server/domain/researchFunnel.ts';
import { outcomesOf } from '../server/services/research/researchOperation.ts';
import { routeRecordId, SUPERSEDED_PREFIX } from '../server/domain/routeOrigin.ts';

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

describe('researchDefects files no RESEARCH:WASTED weakness for a scout its routes made useful', () => {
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

  const opening = async (key: string, source: string, state: string, archivedReason: string | null, createdAt: string): Promise<string> => {
    const o = await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title: key, mechanism: 'RESALE' as never, currency: 'USD', sourceClaimId: null, source });
    await getDb().run('UPDATE cash_opportunities SET state = ?, archived_reason = ?, external_record_id = ?, created_at = ? WHERE id = ?', [state, archivedReason, routeRecordId(goalId, key), createdAt, o.id]);
    return o.id;
  };
  const advance = async (id: string) => {
    await recordWorkstreamEvent({
      workstreamId: goalId,
      kind: FUNNEL_EVENT,
      summary: 'funnel pass',
      detail: { advanced: [{ id, question: 'q', decisionValue: 1, exploration: false }], deferred: [], rejected: [], ready: [], audit: [] },
      actorRef: 'test',
    });
  };
  const window = () => ({ from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() });
  const wastedScout = (causes: { cls: string; n: number }[]) => causes.find((c) => c.cls === `WASTED:${SCOUT_METHOD}`);

  it('reproduces the recorded class: a superseded scout beside a READY successor route is resolved, not WASTED', async () => {
    const id = await opening('scout-a', SCOUT_METHOD, 'ARCHIVED', `${SUPERSEDED_PREFIX} its research informed the routes proposed next (Route A)`, '2026-12-01T00:00:00.000Z');
    await opening('route-a', 'Brain route for a goal', 'READY', null, '2026-12-02T00:00:00.000Z');
    await advance(id);
    const { from, to } = window();
    const defects = await researchDefects(from, to);
    expect(wastedScout(defects.causes)).toBeUndefined();
    expect(defects.defective).toBe(0);
    expect(defects.resolved).toBe(1);
  }, 120_000);

  it('still counts WASTED when every successor ended, or the scout was archived for another reason', async () => {
    const superseded = await opening('scout-b', SCOUT_METHOD, 'ARCHIVED', `${SUPERSEDED_PREFIX} informed Route B`, '2026-12-01T00:00:00.000Z');
    await opening('route-b', 'Brain route for a goal', 'DECLINED', null, '2026-12-02T00:00:00.000Z');
    const refuted = await opening('scout-c', SCOUT_METHOD, 'ARCHIVED', 'exhausted: no payer found', '2026-12-01T00:00:00.000Z');
    await advance(superseded);
    await advance(refuted);
    const { from, to } = window();
    const defects = await researchDefects(from, to);
    expect(wastedScout(defects.causes)?.n).toBe(2);
    expect(defects.defective).toBe(2);
  }, 120_000);

  it('leaves a superseded scout unresolved while its successor is still worked', async () => {
    const id = await opening('scout-d', SCOUT_METHOD, 'ARCHIVED', `${SUPERSEDED_PREFIX} informed Route D`, '2026-12-01T00:00:00.000Z');
    await opening('route-d', 'Brain route for a goal', 'EVIDENCE_CARD', null, '2026-12-02T00:00:00.000Z');
    await advance(id);
    const { from, to } = window();
    const defects = await researchDefects(from, to);
    expect(defects).toMatchObject({ resolved: 0, defective: 0 });
  }, 120_000);
});

describe('the funnel outcome has one owner, and both measurements read it', () => {
  // F3: researchOperation.ts and scoreboard.ts each kept their own copy of the ready/ended state sets and the
  // superseded test, so the two readings could drift apart. Both must classify through researchFunnel.ts.
  const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  for (const path of ['server/services/research/researchOperation.ts', 'server/services/improvement/scoreboard.ts']) {
    it(`${path} keeps no copy of the ready/ended states or the superseded test`, () => {
      const text = source(path);
      expect(text).not.toMatch(/new Set\(\[\s*'READY',\s*'EXECUTING'/);
      expect(text).not.toMatch(/new Set\(\[\s*'ARCHIVED',\s*'DECLINED'/);
      expect(text).not.toMatch(/startsWith\(SUPERSEDED_PREFIX\)/);
      expect(text).not.toMatch(/FUNNEL_(READY|ENDED)_STATES/);
    });
  }

  it('reads an audited opening one way: MISSED once it reaches planning, ENDED once it ends, PENDING while worked', () => {
    expect(auditedOutcome(route('cop_a', 'COLLECTED'))).toBe('MISSED');
    expect(auditedOutcome(route('cop_a', 'ARCHIVED'))).toBe('ENDED');
    expect(auditedOutcome(route('cop_a', 'DECLINED'))).toBe('ENDED');
    expect(auditedOutcome(route('cop_a', 'EVIDENCE_CARD'))).toBe('PENDING');
    expect(auditedOutcome(undefined)).toBe('PENDING');
  });

  it('outcomesOf and the scoreboard agree on an audited opening that reached planning', () => {
    const opp = route('cop_audited', 'EXECUTING');
    const passes = [{ at: '2026-12-01T01:00:00.000Z', cut: null, shape: {}, advanced: [], deferred: [], rejected: [{ id: 'cop_audited', why: 'x' }], ready: [], audit: ['cop_audited'] }];
    const [outcome] = outcomesOf(passes as never, [opp], [], [], null);
    expect(outcome!.outcome).toBe('MISSED');
    expect(auditedOutcome(opp)).toBe('MISSED');
  });
});
