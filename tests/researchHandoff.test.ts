/**
 * Planning-system release 03: the planning report's view of the Agent Toolkit Team's handoff — research per missing
 * link, findings with their provenance, conflicts reported rather than averaged, changed sources flagged, and the
 * revision that read each finding. It judges nothing: acceptance is the evidence gate's.
 */
import { describe, expect, it } from 'vitest';
import { researchHandoff, type HandoffClaim, type HandoffInput } from '../server/domain/planningCycle.ts';

const claim = (over: Partial<HandoffClaim> & Pick<HandoffClaim, 'id' | 'needId'>): HandoffClaim => ({
  url: 'https://example.test/rates', snapshot: { id: 'ssnap_1', retrievedAt: '2026-12-01T01:00:00Z', superseded: false, versions: 1, servedCount: 0 },
  passage: 'Advertisers paid $195 per slot in the October edition.', locator: 'table 2', sourceDate: '2026-10-15',
  scope: { population: 'local advertisers', geography: 'Camp Hill, PA', timeframe: '2026', definition: 'one standard slot' },
  figures: [{ value: 195, unit: 'USD', per: 'per slot', raw: '$195' }], accepted: true, rejectionReason: null, contradiction: null, retrieval: 'RETRIEVED',
  validUntil: null, invalidatedBy: null, createdAt: '2026-12-01T02:00:00Z', ...over,
});

function input(over: Partial<HandoffInput> = {}): HandoffInput {
  return {
    now: '2026-12-01T06:00:00Z',
    goalId: 'wst_g',
    revisions: [
      { revisionId: 'rev_1', createdAt: '2026-12-01T00:00:00Z', opportunityIds: ['cop_a'], chain: [{ opportunityId: 'cop_a', missing: ['OFFER_AND_PRICE', 'CONVERSION'] }] },
      { revisionId: 'rev_2', createdAt: '2026-12-01T04:00:00Z', opportunityIds: ['cop_a'], chain: [{ opportunityId: 'cop_a', missing: ['CONVERSION'] }] },
    ],
    linksMissing: [{ opportunityId: 'cop_a', links: ['MARKET_VOLUME'] }],
    questions: [
      { needId: 'cn_price', opportunityId: 'cop_a', field: 'revenueRange', link: 'OFFER_AND_PRICE', question: 'What do advertisers pay?', task: 'ANSWERED', asking: 1, createdAt: '2026-12-01T01:00:00Z', resolvedAt: '2026-12-01T03:00:00Z' },
      { needId: 'cn_vol', opportunityId: 'cop_a', field: 'buyerVolume', link: 'MARKET_VOLUME', question: 'How many homes?', task: 'WAITING', asking: 2, createdAt: '2026-12-01T01:00:00Z', resolvedAt: null },
      { needId: 'cn_old', opportunityId: 'cop_a', field: 'payer', link: 'REACHABLE_BUYER', question: null, task: 'EXHAUSTED', asking: 3, createdAt: '2026-11-29T01:00:00Z', resolvedAt: null },
    ],
    claims: [claim({ id: 'clm_ok', needId: 'cn_price' }), claim({ id: 'clm_no', needId: 'cn_price', accepted: false, rejectionReason: 'scope does not match: another county' })],
    reads: { network: 3, saved: 5, unreadable: 1 },
    conflicts: [],
    ...over,
  };
}

describe('the research handoff the planning report shows', () => {
  it('counts the research for each missing link by state', () => {
    const r = researchHandoff(input());
    expect(r.tasksByLink['OFFER_AND_PRICE']).toMatchObject({ total: 1, ANSWERED: 1 });
    expect(r.tasksByLink['MARKET_VOLUME']).toMatchObject({ total: 1, WAITING: 1 });
    expect(r.tasksByLink['REACHABLE_BUYER']).toMatchObject({ EXHAUSTED: 1 });
    expect(r.linksMissing).toEqual([{ opportunityId: 'cop_a', links: ['MARKET_VOLUME'] }]);
  });
  it('each finding carries its provenance and the revision that read it, and says whether its link is now resolved', () => {
    const f = researchHandoff(input()).findings.find((x) => x.claimId === 'clm_ok')!;
    expect(f).toMatchObject({ goalId: 'wst_g', revisionId: 'rev_2', link: 'OFFER_AND_PRICE', question: 'What do advertisers pay?', url: 'https://example.test/rates', locator: 'table 2', verifier: 'ACCEPTED' });
    expect(f.savedSource).toMatchObject({ snapshotId: 'ssnap_1' });
    expect(f.figures[0]).toMatchObject({ value: 195, unit: 'USD' });
    expect(f.scope.geography).toBe('Camp Hill, PA');
    expect(f.resolves).toEqual({ link: 'OFFER_AND_PRICE', stillMissingOnCurrentRevision: false });
    // A rejected claim reaches no revision and keeps the gate's reason.
    const no = researchHandoff(input()).findings.find((x) => x.claimId === 'clm_no')!;
    expect(no.revisionId).toBeNull();
    expect(no.verifier).toMatch(/^REJECTED: scope does not match/);
  });
  it('measures acceptance, durations, saved versus network reads, and names the bottleneck', () => {
    const r = researchHandoff(input());
    expect(r.metrics.acceptance).toEqual({ accepted: 1, judged: 2, rate: 0.5 });
    expect(r.metrics.reads).toEqual({ network: 3, saved: 5, unreadable: 1 });
    expect(r.metrics.researchMin).toMatchObject({ p50: 120, n: 1 });
    expect(r.metrics.evidenceToRevisionMin).toMatchObject({ p50: 60, n: 1 });
    expect(r.bottleneck).toMatchObject({ count: 1 });
  });
  it('conflicting figures are reported, never averaged; a source that changed after acceptance is flagged', () => {
    const r = researchHandoff(input({
      conflicts: [{ needId: 'cn_price', unit: 'USD', low: 150, high: 300, urls: ['https://a.test', 'https://b.test'] }],
      claims: [claim({ id: 'clm_ok', needId: 'cn_price', snapshot: { id: 'ssnap_1', retrievedAt: '2026-12-01T01:00:00Z', superseded: true, versions: 2, servedCount: 4 } })],
    }));
    expect(r.metrics.conflicts).toEqual([{ needId: 'cn_price', unit: 'USD', low: 150, high: 300, urls: ['https://a.test', 'https://b.test'] }]);
    expect(r.metrics.changedSources).toEqual([{ claimId: 'clm_ok', url: 'https://example.test/rates' }]);
    expect(r.findings[0]!.freshness.sourceChanged).toBe(true);
    expect(r.findings[0]!.savedSource).toMatchObject({ versions: 2, reusedReads: 4 });
  });
});
