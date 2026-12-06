/**
 * The coordinator reads research screening decisions (deficiency dfx_dfc6d867425f).
 *
 * The recorded failure: research rounds ended ABANDONED or were screened out, the judge-round sweep and the
 * intelligence pass both appended `RESEARCH_BRANCH_RETIRED` with a criterion and a rationale, and nothing in
 * production read those rows — so the coordinator's research glass-ball reading showed no screening at all and no
 * measurable figure for it. This file reproduces that on a real throwaway database (SYNTHETIC rows): both writers'
 * shapes are recorded, the coordinator's own read gathers them, the derived research view counts them by criterion
 * and decider, and the report states the figure. A screen is reported as a decision, never as verified progress.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import {
  EXISTING_OWNER_CADENCE,
  deriveView,
  renderCoordinatorReport,
  renderScreening,
  summarizeScreens,
  type CoordinatorReadings,
  type ResearchScreenReading,
} from '../server/domain/coordinator.ts';

const NOW = '2026-12-01T12:00:00.000Z';
const base = (over: Partial<CoordinatorReadings> = {}): CoordinatorReadings => ({
  now: NOW,
  intents: [{ intentId: 'INT-RESEARCH-SYSTEM', version: 1, digest: 'abcdef0123', observableOutcome: 'the research outcome', source: 'x' }],
  goals: [], verdicts: [], failures: [], statusEvents: [], pools: [], routed: {}, resumptions: {}, missing: [], lastPassAt: null, notices: [], cadence: EXISTING_OWNER_CADENCE,
  ...over,
});
const screen = (over: Partial<ResearchScreenReading>): ResearchScreenReading => ({
  at: '2026-12-01T10:00:00.000Z', decidedBy: 'SYSTEM:judge-round', criterion: 'OPENING_CLOSED', reason: 'the opening was declined', orchestrationId: 'orc_a', ...over,
});

describe('the screening metric (pure)', () => {
  it('counts decisions in the window by criterion and decider, and names undocumented ones rather than dropping them', () => {
    const s = summarizeScreens([
      screen({}),
      screen({ criterion: 'NEED_ASKED_ELSEWHERE', reason: 'asked again in a new shape' }),
      screen({ decidedBy: 'SYSTEM:research-intelligence', criterion: 'NO_COMMERCIAL_DECISION', reason: '' }),
      screen({ at: '2026-11-29T10:00:00.000Z' }), // outside the 24 h window
    ], NOW);
    expect(s.total).toBe(3);
    expect(s.byCriterion).toEqual({ OPENING_CLOSED: 1, NEED_ASKED_ELSEWHERE: 1, NO_COMMERCIAL_DECISION: 1 });
    expect(s.byDecider).toEqual({ 'SYSTEM:judge-round': 2, 'SYSTEM:research-intelligence': 1 });
    expect(s.undocumented).toBe(1);
    expect(s.examples).toHaveLength(2);
  });

  it('an unread figure is UNKNOWN, never zero; an empty read is a measured none', () => {
    expect(renderScreening(null)).toMatch(/^\[UNKNOWN\]/);
    expect(renderScreening(summarizeScreens([], NOW))).toMatch(/^\[FACT\] Screening decisions \(24 h\): none recorded/);
    expect(deriveView(base()).objectives.find((o) => o.objectiveClass === 'RESEARCH_SYSTEM')!.screening).toBeNull();
  });

  it('a screen is its own measurement: it is not verified progress and does not clear stagnation', () => {
    const view = deriveView(base({ researchScreens: [screen({})] }));
    const research = view.objectives.find((o) => o.objectiveClass === 'RESEARCH_SYSTEM')!;
    expect(research.screening!.total).toBe(1);
    expect(research.verifiedProgress).toEqual([]);
  });
});

describe('the coordinator reads both writers of RESEARCH_BRANCH_RETIRED', () => {
  beforeAll(async () => {
    const { project } = await freshProject();
    const { recordEvent } = await import('../server/repos/events.ts');
    // The judge-round sweep's shape (judgeRound.ts recordScreen).
    await recordEvent({ projectId: project.id, entityType: 'RUN', entityId: 'run_synthetic_1', eventType: 'RESEARCH_BRANCH_RETIRED', payload: { orchestrationId: 'orc_synthetic_1', auditId: 'aud_1', verdict: 'MORE_RESEARCH', because: 'OPENING_DUPLICATE', why: 'SYNTHETIC: the opening duplicates one already decided', decidedBy: 'SYSTEM:judge-round' } });
    // The intelligence pass's shape (research/intelligence/apply.ts): no decidedBy.
    await recordEvent({ projectId: project.id, entityType: 'RUN', entityId: 'run_synthetic_2', eventType: 'RESEARCH_BRANCH_RETIRED', payload: { orchestrationId: 'orc_synthetic_2', uncertaintyKey: 'u1', because: 'NO_DECISION_CONSUMES', why: 'SYNTHETIC: no decision reads this answer' } });
  });
  afterAll(teardown);

  it('the read gathers them, the research view counts them and the report states the figure', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const rows = await svc.readResearchScreens(Date.now());
    expect(rows.map((r) => r.criterion).sort()).toEqual(['NO_DECISION_CONSUMES', 'OPENING_DUPLICATE']);
    expect(rows.find((r) => r.criterion === 'NO_DECISION_CONSUMES')!.decidedBy).toBe('SYSTEM:research-intelligence');

    const { readings } = await svc.readCoordinatorInputs(Date.now());
    expect(readings.researchScreens).toHaveLength(2);
    const view = deriveView(readings);
    const research = view.objectives.find((o) => o.objectiveClass === 'RESEARCH_SYSTEM')!;
    expect(research.screening).toMatchObject({ total: 2, undocumented: 0, byCriterion: { OPENING_DUPLICATE: 1, NO_DECISION_CONSUMES: 1 } });
    const { text } = renderCoordinatorReport(view, { prev: null, cadence: readings.cadence, periodEnd: readings.now, deliveryLine: null });
    expect(text).toMatch(/Screening decisions \(24 h\): 2 research branch\(es\) retired with a recorded criterion/);
  });

  it('keeps the execution reading and its own deadline across a slow history query and an overlapping report', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const { readCoordinatorInputs } = await import('../server/services/coordinator/coordinator.ts');
    const db = getDb();
    const all = db.all.bind(db);
    let wall = Date.now();
    const now = wall;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => wall);
    let paused = false;
    let signalHistory!: () => void;
    const atHistory = new Promise<void>((resolve) => { signalHistory = resolve; });
    let resumeHistory!: () => void;
    const resume = new Promise<void>((resolve) => { resumeHistory = resolve; });
    const query = vi.spyOn(db, 'all').mockImplementation((async (sql: string, params?: Parameters<typeof db.all>[1]) => {
      if (!paused && sql.includes('FROM workstreams WHERE archived_at IS NULL')) {
        paused = true;
        signalHistory();
        await resume;
      }
      return all(sql, params);
    }) as typeof db.all);
    const first = readCoordinatorInputs(now, 100);
    try {
      await atHistory;
      wall += 101;
      const overlap = await readCoordinatorInputs(now, 100);
      expect(overlap.readings.researchScreens).toHaveLength(2);
      resumeHistory();
      const { readings } = await first;
      expect(readings.execution).toMatchObject({ readAt: new Date(now).toISOString() });
      expect(readings.researchScreens).toBeNull();
      expect(readings.missing).toContain("research screening decisions (skipped: the coordinator's read budget ran out)");
    } finally {
      resumeHistory();
      await first;
      query.mockRestore();
      clock.mockRestore();
    }
  });
});
