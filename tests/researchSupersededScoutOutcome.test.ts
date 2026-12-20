/**
 * RESEARCH:WASTED:"Brain direction to scout for a goal" — a scouted direction the goal's grounded routes replaced is
 * archived with `SUPERSEDED_PREFIX` (goals/routeProposal.ts supersedeScouts): its research informed those routes. The
 * funnel's outcome measurement read every ARCHIVED advanced opening as WASTED, so every scout whose research worked was
 * recorded as research that changed no decision. Its outcome is its successors'.
 */
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { advancedOutcome, FUNNEL_READY_STATES, screeningPerformance, type OutcomeOpening } from '../server/domain/researchFunnel.ts';
import { outcomeOpenings, outcomesOf } from '../server/services/research/researchOperation.ts';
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

/*
 * Review finding F3: the ready/ended reading was kept in more than one copy, so one reader could be repaired while
 * another went on recording every superseded scout as WASTED. `advancedOutcome` is the one classification; a reader
 * that does not hold a project's openings loads exactly what it reads through `outcomeOpenings`.
 */
describe('one owner of the advanced-outcome reading', () => {
  it('the research operation keeps no copy of the funnel states of its own', () => {
    const src = fs.readFileSync(new URL('../server/services/research/researchOperation.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/new Set\(\[\s*'READY'/);
    expect(src).not.toMatch(/new Set\(\[\s*'ARCHIVED'/);
    expect([...FUNNEL_READY_STATES]).toEqual(['READY', 'EXECUTING', 'DELIVERING', 'COLLECTED']);
  });
});

describe('outcomeOpenings loads what advancedOutcome reads, siblings included', () => {
  let t: TestProject;
  beforeEach(async () => {
    t = await freshProject();
    const at = new Date().toISOString();
    await getDb().run(
      `INSERT INTO cash_modes (id, project_id, owner_user_id, objective, horizon_days, envelope_id, state, activated_at, created_by_user_id, created_at, updated_at)
       VALUES ('cm_test', ?, 'u', 'cash', 30, 'env', 'ACTIVE', ?, 'u', ?, ?)`,
      [t.project.id, at, at, at],
    );
  });
  afterEach(async () => {
    await teardown();
  });

  async function opening(id: string, state: string, externalRecordId: string, createdAt: string, archivedReason: string | null, source: string): Promise<void> {
    await getDb().run(
      `INSERT INTO cash_opportunities (id, project_id, cash_mode_id, owner_user_id, title, mechanism, currency, required_capabilities, state, source, external_record_id, archived_reason, created_at, updated_at)
       VALUES (?, ?, 'cm_test', 'u', ?, 'SERVICE', 'USD', '[]', ?, ?, ?, ?, ?, ?)`,
      [id, t.project.id, id, state, source, externalRecordId, archivedReason, createdAt, createdAt],
    );
  }

  it('reproduces the recorded class from rows: an archived superseded scout whose route reached planning is USEFUL', async () => {
    await opening('cop_scout', 'ARCHIVED', routeRecordId(GOAL, 'scout-a'), '2026-12-01T00:00:00.000Z', `${SUPERSEDED_PREFIX} its research informed Route A`, SCOUT_METHOD);
    await opening('cop_route_a', 'READY', routeRecordId(GOAL, 'route-a'), '2026-12-02T00:00:00.000Z', null, 'Brain route for a goal');
    await opening('cop_other_goal', 'DECLINED', routeRecordId('ws_goal2', 'x'), '2026-12-02T00:00:00.000Z', null, 'Brain route for a goal');
    await opening('cop_ended', 'ARCHIVED', routeRecordId('ws_goal3', 'scout'), '2026-12-01T00:00:00.000Z', 'exhausted: no payer found', SCOUT_METHOD);

    const loaded = await outcomeOpenings(['cop_scout', 'cop_ended']);
    // The scout's goal sibling is loaded, another goal's route is not.
    expect([...loaded.keys()].sort()).toEqual(['cop_ended', 'cop_route_a', 'cop_scout']);
    expect(loaded.get('cop_scout')!.source).toBe(SCOUT_METHOD);
    const all = [...loaded.values()];
    expect(advancedOutcome(loaded.get('cop_scout'), all)).toBe('USEFUL');
    // A genuine end stays WASTED: no bar is lowered.
    expect(advancedOutcome(loaded.get('cop_ended'), all)).toBe('WASTED');
    expect(advancedOutcome(loaded.get('cop_missing'), all)).toBe('PENDING');
  });
});
