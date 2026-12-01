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
    expect(r.decisionReady.forecastDaysForAdvancing.value).toBeCloseTo(1 / (1 / 7));
    expect(QUALIFYING_LINKS).toHaveLength(11);
  });
});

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
