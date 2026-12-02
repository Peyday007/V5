/**
 * The agent toolkit in the research glass ball (release 02, item 14): reads from the saved store vs the network,
 * characters returned, contradictions flagged, claims made stale by a source change, each open question with the
 * decision it can change, the link that holds each opening, and the decision-ready forecast — all read from rows.
 */
import { describe, expect, it } from 'vitest';
import { QUALIFYING_LINKS, toolkitReading } from '../server/domain/researchMeter.ts';
import { compareFigures, figuresIn } from '../server/services/sources/excerpts.ts';

const now = '2026-12-01T12:00:00.000Z';

describe('toolkitReading', () => {
  it('reads reuse, context cost, contradictions, stale claims, directed questions, holding links and the ready rate', () => {
    const r = toolkitReading({
      now,
      reads: [
        { at: now, from: 'NETWORK', chars: 9000, workItemId: 'w1' },
        { at: now, from: 'SAVED', chars: 9000, workItemId: 'w2' },
        { at: now, from: 'SAVED', chars: 4000, workItemId: 'w2' },
        { at: now, from: 'UNREADABLE', chars: 0, workItemId: 'w2' },
        { at: now, batch: { asked: 3, fromSaved: 2, fromNetwork: 0, unreadable: 1, charsAvailable: 13000, charsReturned: 2100, payloadChars: 3000, elapsedMs: 900, query: true, contradictions: 1 } },
      ],
      changes: [{ at: now, urlKey: 'https://x.test/p', retained: ['c1'], invalidated: ['c2'], unjudged: [], reopened: [{ opportunityId: 'o1' }] }],
      needs: [
        { id: 'n1', opportunityId: 'o1', requestKey: 'question:o1:price', state: 'OPEN', blockedAction: 'price for o1', createdAt: now, resolvedAt: null },
        { id: 'n2', opportunityId: null, requestKey: null, state: 'OPEN', blockedAction: 'an interesting topic', createdAt: now, resolvedAt: null },
      ],
      decisions: [
        { id: 'd1', opportunityId: 'o1', verdict: 'HOLD', reason: 'MISSING_FACTS', detail: 'the price, when payment arrives are not established', reopenCondition: null, decidedAt: now },
        { id: 'd2', opportunityId: 'o2', verdict: 'READY', reason: 'QUALIFIED', detail: null, reopenCondition: null, decidedAt: '2026-11-29T00:00:00.000Z' },
      ],
      claims: [{ accepted: 1, contradiction_state: 'UNCHALLENGED' }, { accepted: 0, contradiction_state: 'UNCHALLENGED' }, { accepted: 1, contradiction_state: 'CONTESTED' }] as never,
      decisionValue: new Map([['o1', 120]]),
      answered: new Map(),
      ready: [{ opportunityId: 'o2', at: '2026-11-29T00:00:00.000Z' }],
      taskMinutes: [3, 5, 9],
    });
    expect(r.reads.network.value).toBe(1);
    expect(r.reads.saved.value).toBe(2);
    expect(r.reads.unreadable.value).toBe(1);
    expect(r.reads.reuseShare.value).toBeCloseTo(2 / 3);
    expect(r.reads.charsReturned.value).toBe(2100);
    expect(r.reads.charsAvailable.value).toBe(13000);
    expect(r.reads.figureContradictions.value).toBe(1);
    expect(r.timePerTaskMinutes.value).toBe(5);
    expect(r.claims.contradicted.value).toBe(1);
    expect(r.claims.rejected.value).toBe(1);
    expect(r.claims.staleFromSourceChange.value).toBe(1);
    expect(r.sourceChanges[0]).toMatchObject({ invalidated: 1, retained: 1, reopened: ['o1'] });
    // A question names its opening, the decision it can change, the link, the expected value and why evidence is short.
    const q = r.questions.list.find((x) => x.needId === 'n1')!;
    expect(q).toMatchObject({ opportunityId: 'o1', link: 'price', expectedValue: 120, directed: true });
    expect(q.decision).toContain('HOLD');
    expect(q.whyEvidenceInsufficient).toContain('no accepted, live claim');
    // A topic with no opening and no link is reported as undirected, never as decision research.
    expect(r.questions.undirected).toBe(1);
    expect(r.stoppedByLink.map((s) => s.link)).toEqual(expect.arrayContaining(['offer and price', 'payment and settlement']));
    expect(r.decisionReady.ready.value).toBe(1);
    // F-08 (audit 2026-12-01): a HOLD verdict is not an opening advancing toward READY, and the ready rate of one stage
    // never divides a count from another. With no MODELED stage recorded the forecast is UNKNOWN and says why.
    expect(r.decisionReady.forecastDaysForAdvancing.value).toBeNull();
    expect(r.decisionReady.forecastDaysForAdvancing.kind).toBe('UNKNOWN');
    expect(r.decisionReady.forecastDaysForAdvancing.source).toMatch(/MODELED/);
    expect(QUALIFYING_LINKS).toHaveLength(11);
  });
});

describe('stage-specific rates (research-system release 04, F-08)', () => {
  const day = 86_400_000;
  const ago = (d: number) => new Date(Date.parse(now) - d * day).toISOString();
  const base = { now, reads: [], changes: [], claims: [], decisionValue: new Map(), answered: new Map(), taskMinutes: [] };

  it('reproduces the 3,542-day shape: many HOLD verdicts over a slow ready rate give no forecast at all', () => {
    // 506 held openings, one opening found ready in seven days: the old formula said 506 / (1/7) = 3,542 days.
    const decisions = Array.from({ length: 506 }, (_, i) => ({ id: `d${i}`, opportunityId: `o${i}`, verdict: 'HOLD', reason: 'MISSING_FACTS', detail: null, reopenCondition: null, decidedAt: ago(3) }));
    const r = toolkitReading({ ...base, needs: [], decisions, ready: [{ opportunityId: 'oR', at: ago(2) }] });
    expect(r.decisionReady.forecastDaysForAdvancing.value).toBeNull();
    expect(r.decisionReady.perDayLast7.value).toBeCloseTo(1 / 7);
    // Three things, kept apart and labelled.
    expect(r.rates.queueProcessing.label).toMatch(/queue processing/i);
    expect(r.rates.decisionReady.label).toMatch(/decision-ready/i);
    expect(r.rates.systemReadiness.value).toBeNull();
    expect(r.rates.systemReadiness.source).toMatch(/not forecastable/);
    // Every stage reports its own measured transitions with a sample size, or UNKNOWN naming the missing measurement.
    const byStage = new Map(r.rates.stages.map((s) => [s.stage, s]));
    expect(byStage.get('SCREENED')!.transitions).toBe(506);
    expect(byStage.get('SCREENED')!.perDay.kind).toBe('MEASURED');
    expect(byStage.get('READY_FOR_PLANNING')!.transitions).toBe(1);
    expect(byStage.get('MODELED')!.perDay.kind).toBe('UNKNOWN');
    expect(byStage.get('MODELED')!.perDay.source).toMatch(/no row records/);
    expect(JSON.stringify(r)).not.toMatch(/3542|3,542/);
  });

  it('forecasts only from a measured stage rate with enough samples, and never from an interval between passes', () => {
    const entries = [
      ...['a', 'b', 'c', 'd'].map((id, i) => ({ opportunityId: id, stage: 'MODELED' as const, at: ago(6 - i) })),
      ...['a', 'b', 'c'].map((id, i) => ({ opportunityId: id, stage: 'READY_FOR_PLANNING' as const, at: ago(4 - i) })),
    ];
    const r = toolkitReading({ ...base, needs: [], decisions: [], ready: [], stageEntries: entries, atStage: { MODELED: 6 } });
    // 3 transitions into READY in 7 days = 3/7 per day; 6 openings at MODELED drain in 14 days at that rate.
    expect(r.decisionReady.forecastDaysForAdvancing.kind).toBe('FORECAST');
    expect(r.decisionReady.forecastDaysForAdvancing.value).toBeCloseTo(14);
    expect(r.decisionReady.forecastDaysForAdvancing.source).toMatch(/3 measured/);
    // Two transitions are too few to forecast from (the ≥3-sample rule the planning meter uses).
    const thin = toolkitReading({ ...base, needs: [], decisions: [], ready: [], stageEntries: entries.slice(0, 6), atStage: { MODELED: 6 } });
    expect(thin.decisionReady.forecastDaysForAdvancing.value).toBeNull();
    expect(thin.decisionReady.forecastDaysForAdvancing.source).toMatch(/2 measured/);
  });

  it('measures queue processing from closed questions, separately from decision-ready openings', () => {
    const needs = [0, 1, 2, 3].map((i) => ({ id: `n${i}`, opportunityId: `o${i}`, requestKey: `question:o${i}:price`, state: 'RESOLVED', blockedAction: 'x', createdAt: ago(5), resolvedAt: ago(i + 1) }));
    const r = toolkitReading({ ...base, needs, decisions: [], ready: [] });
    expect(r.rates.queueProcessing.perDay.value).toBeCloseTo(4 / 7);
    expect(r.rates.queueProcessing.sample).toBe(4);
    expect(r.rates.decisionReady.perDay.value).toBeNull();
    expect(byStageOf(r, 'INVESTIGATING').transitions).toBe(4);
  });
});

function byStageOf(r: ReturnType<typeof toolkitReading>, stage: string) {
  return r.rates.stages.find((s) => s.stage === stage)!;
}

describe('figures across sources (release 02, item 9)', () => {
  it('keeps units and both values when sources disagree, flags it, and never averages', () => {
    const a = figuresIn(['The Starter plan costs $49 per month.']);
    const b = figuresIn(['The Starter plan costs $99 per month.']);
    const c = compareFigures([{ url: 'https://a.test', figures: a }, { url: 'https://b.test', figures: b }]);
    const usd = c.find((x) => x.unit === 'USD')!;
    expect(usd.divergent).toBe(true);
    expect(usd.sources.map((s) => s.value).sort((x, y) => x - y)).toEqual([49, 99]);
    expect(usd.low).toBe(49);
    expect(usd.high).toBe(99);
    expect(JSON.stringify(usd)).not.toContain('74');
  });
});

describe('decision-ready openings are read from the funnel passes', () => {
  it('counts each opening once, at the first pass that found it ready (screening never says READY)', async () => {
    const { readyFromPasses } = await import('../server/services/research/researchOperation.ts');
    const passes = [
      { at: '2026-12-01T09:16:17.181Z', ready: ['cop_a', 'cop_b'] },
      { at: '2026-11-30T09:16:17.181Z', ready: ['cop_a'] },
      { at: '2026-11-29T09:16:17.181Z' },
    ];
    expect(readyFromPasses(passes)).toEqual([
      { opportunityId: 'cop_a', at: '2026-11-30T09:16:17.181Z' },
      { opportunityId: 'cop_b', at: '2026-12-01T09:16:17.181Z' },
    ]);
    const reading = toolkitReading({ now, reads: [], changes: [], needs: [], decisions: [], claims: [], decisionValue: new Map(), answered: new Map(), ready: readyFromPasses(passes), taskMinutes: [] } as never);
    expect(reading.decisionReady.ready.value).toBe(2);
    expect(reading.decisionReady.perDayLast7.value).toBeCloseTo(2 / 7);
  });
});
