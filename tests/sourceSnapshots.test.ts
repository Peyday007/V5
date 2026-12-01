/**
 * Saved sources (§126): a page Brain already read is answered from its
 * snapshot, the same URL asked for at once is opened once, a changed page is
 * saved beside the old text, and a worker can ask for the passages bearing on a
 * question instead of whole pages — with qualifications and figures kept.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createWorker, grantMembership } from '../server/repos/identity.ts';
import { claimWork, enqueueWork } from '../server/repos/workQueue.ts';
import { findTool } from '../server/mcp/tools.ts';
import { currentSnapshot, saveSnapshot, snapshotHistory } from '../server/repos/sourceSnapshots.ts';
import { readSourceSaved, resetSavedReadStats, savedReadStats, urlKeyOf } from '../server/services/sources/snapshots.ts';
import { compareFigures, excerptsFor, figuresIn, filterFigures } from '../server/services/sources/excerpts.ts';
import type { SourceRead } from '../server/services/sources/access.ts';
import type { Principal, ProjectMembership, WorkerScope } from '../server/domain/types.ts';
import { createHash } from 'node:crypto';

const PRICING =
  'Acme Bookkeeping pricing for small firms.\n' +
  'The Starter plan costs $49 per month and covers up to 50 transactions.\n' +
  'However, payroll is billed separately at $6 per employee.\n' +
  'Our team has served customers since 2009 across the United States.\n' +
  'The Growth plan costs $199 per month for unlimited transactions and a dedicated bookkeeper.\n' +
  'Contact sales for enterprise quotes and annual discounts.';

function page(url: string, text: string, at = new Date().toISOString()): SourceRead {
  return {
    readable: true,
    requestedUrl: url,
    finalUrl: url,
    status: 200,
    contentType: 'text/html',
    retrievedAt: at,
    sha256: createHash('sha256').update(text).digest('hex'),
    text,
    truncated: false,
    totalChars: text.length,
    method: 'DIRECT',
    attempts: [],
  };
}

describe('the saved-source store', () => {
  beforeEach(async () => {
    await freshProject();
    resetSavedReadStats();
  });

  it('keys a URL without its fragment or tracking parameters, and refuses what is not a public URL form', () => {
    expect(urlKeyOf('https://Example.com/p?utm_source=x&id=2#top')).toBe('https://example.com/p?id=2');
    expect(urlKeyOf('ftp://example.com/')).toBeNull();
    expect(urlKeyOf('https://user:pw@example.com/')).toBeNull();
  });

  it('opens a page once, then answers from the snapshot while it is fresh', async () => {
    let reads = 0;
    const read = async (u: string) => {
      reads += 1;
      return page(u, PRICING);
    };
    const first = await readSourceSaved('https://acme.test/pricing', { caller: 't', read, projectId: 'p1', workItemId: 'w1' });
    expect(first.readable && first.saved?.reused).toBe(false);
    const second = await readSourceSaved('https://acme.test/pricing?utm_campaign=z', { caller: 't', read });
    expect(reads).toBe(1);
    expect(second.readable && second.text).toBe(PRICING);
    expect(second.saved?.reused).toBe(true);
    expect(second.saved?.snapshotId).toBe(first.saved?.snapshotId);
    const saved = await currentSnapshot('https://acme.test/pricing');
    expect(saved?.projectId).toBe('p1');
    expect(saved?.workItemId).toBe('w1');
    expect(savedReadStats).toMatchObject({ fetched: 1, reused: 1 });
    // The saved read is counted on the snapshot itself, so a goal's saved-versus-network reads can be reported (release 03).
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await currentSnapshot('https://acme.test/pricing'))?.servedCount).toBe(1);
  });

  it('opens a URL asked for by several workers at once only once', async () => {
    let reads = 0;
    const read = async (u: string) => {
      reads += 1;
      await new Promise((r) => setTimeout(r, 20));
      return page(u, PRICING);
    };
    const all = await Promise.all([1, 2, 3, 4].map(() => readSourceSaved('https://acme.test/pricing', { caller: 't', read })));
    expect(reads).toBe(1);
    expect(all.every((r) => r.readable)).toBe(true);
    expect(savedReadStats.joined).toBe(3);
  });

  it('refreshes a stale snapshot: the same text confirms it, a changed text is saved beside it with a diff', async () => {
    const url = 'https://acme.test/pricing';
    let text = PRICING;
    const read = async (u: string) => page(u, text);
    const t0 = Date.parse('2026-11-01T00:00:00Z');
    await readSourceSaved(url, { caller: 't', read: async (u) => page(u, text, new Date(t0).toISOString()), now: () => t0 });
    // Two days later, unchanged: confirmed, not duplicated.
    const confirmed = await readSourceSaved(url, { caller: 't', read, maxAgeMs: 3_600_000 });
    expect(confirmed.saved).toMatchObject({ reused: false, changed: false, checkCount: 2 });
    expect((await snapshotHistory(urlKeyOf(url)!)).length).toBe(1);
    // The price changes.
    text = PRICING.replace('$49 per month', '$59 per month');
    const changed = await readSourceSaved(url, { caller: 't', read, maxAgeMs: 0 });
    expect(changed.saved?.changed).toBe(true);
    expect(changed.saved?.previous?.diff).toContain('+ The Starter plan costs $59 per month');
    expect(changed.saved?.previous?.diff).toContain('- The Starter plan costs $49 per month');
    const history = await snapshotHistory(urlKeyOf(url)!);
    expect(history.length).toBe(2);
    // The old text is history, never overwritten (invariant 17).
    const old = history.find((h) => h.text.includes('$49'))!;
    expect(old.supersededAt).not.toBeNull();
    expect((await currentSnapshot(urlKeyOf(url)!))?.text).toContain('$59');
  });

  it('never saves an unreadable read, and a later read still opens the page', async () => {
    const url = 'https://acme.test/gone';
    const out = await readSourceSaved(url, {
      caller: 't',
      read: async (u) => ({ readable: false, requestedUrl: u, finalUrl: null, status: 404, retrievedAt: new Date().toISOString(), reason: 'HTTP_ERROR', detail: '404', method: 'DIRECT', attempts: [] }),
    });
    expect(out.readable).toBe(false);
    expect(await currentSnapshot(urlKeyOf(url)!)).toBeNull();
  });

  it('a late, older read does not move a newer confirmation back (invariant 32)', async () => {
    const key = 'https://acme.test/a';
    const base = { urlKey: key, requestedUrl: key, finalUrl: key, status: 200, contentType: 'text/html', sha256: 'h1', text: 'x', truncated: false, totalChars: 1, method: 'DIRECT', caller: 't' };
    await saveSnapshot({ ...base, retrievedAt: '2026-11-02T00:00:00.000Z' });
    await saveSnapshot({ ...base, retrievedAt: '2026-11-01T00:00:00.000Z' });
    expect((await currentSnapshot(key))?.lastCheckedAt).toBe('2026-11-02T00:00:00.000Z');
  });
});

describe('excerpts and figures, by ordinary code', () => {
  it('keeps the sentences bearing on a question and the qualification after them', () => {
    const ex = excerptsFor(PRICING, 'starter plan price per month transactions', 200, 2);
    const texts = ex.map((e) => e.text);
    expect(texts.some((t) => t.includes('$49 per month'))).toBe(true);
    expect(ex.find((e) => e.text.startsWith('However'))?.qualifier).toBe(true);
    expect(texts.join(' ')).not.toContain('Contact sales');
  });

  it('keeps a pricing tile and a table row the question asks for, which share none of its words (planning fragment, release 03)', () => {
    // Reproduced from the toolkit bench on a real planning fragment: Stripe's "2.9% + 30¢" (10 characters, dropped as a
    // short line) and a printer's "2,500 Best value $1,649" row were lost to sentences that only said "card" or "pricing".
    const filler = Array.from({ length: 120 }, (_, i) => `Pricing for card payments and postcard printing is explained in section ${i} of our guide for every business.`).join('\n');
    const page = `${filler}\n2.9% + 30¢\n\n per successful transaction for domestic cards\nQuantity Price Per card\n 2,500 Best value $1,649 66¢ $859\n${filler}`;
    const shown = excerptsFor(page, 'card processing fee percentage per successful charge; cost to print and mail 2,500 postcards', 4000).map((e) => e.text).join('\n');
    expect(shown).toContain('2.9% + 30¢');
    expect(shown).toContain('2,500 Best value $1,649');
  });

  it('parses figures with unit, denominator and hedge, skips years, and filters by range and unit', () => {
    const figures = figuresIn(PRICING.split('\n'));
    const usd = filterFigures(figures, { unit: 'usd' });
    expect(usd.map((f) => [f.value, f.per])).toEqual([[49, 'month'], [6, 'employee'], [199, 'month']]);
    expect(figures.some((f) => f.value === 2009)).toBe(false);
    expect(figures.find((f) => f.value === 50)?.hedged).toBe(true);
    expect(filterFigures(figures, { unit: 'USD', min: 40, max: 100 }).map((f) => f.value)).toEqual([49]);
    expect(figuresIn(['Revenue reached $1.2 million and margins were 35%.']).map((f) => [f.value, f.unit])).toEqual([[1_200_000, 'USD'], [35, '%']]);
  });

  it('compares one unit across sources and flags divergence instead of averaging it', () => {
    const a = figuresIn(['Bookkeeping costs $300 per month for most small firms.']);
    const b = figuresIn(['Typical bookkeeping runs $1,000 per month.']);
    const c = figuresIn(['Expect about $320 per month.']);
    const [cmp] = compareFigures([{ url: 'https://a', figures: a }, { url: 'https://b', figures: b }, { url: 'https://c', figures: c }]);
    expect(cmp).toMatchObject({ unit: 'USD', per: 'month', low: 300, high: 1000, divergent: true });
    expect(cmp!.sources.map((s) => s.url)).toEqual(['https://a', 'https://b', 'https://c']);
  });
});

describe('brain_fetch_source reads in batches and by question', () => {
  const SCOPES: WorkerScope[] = ['project:read', 'research:read', 'research:write', 'queue:claim'] as WorkerScope[];
  let projectId = '';
  let workerId = '';
  const tool = findTool('brain_fetch_source')!;

  function principal(id: string): Principal {
    return {
      type: 'WORKER', id, handle: 'w', displayName: 'w', isBrainAdmin: false, mustChangePassword: false,
      credentialId: `cred_${id}`, authMethod: 'WORKER_BEARER',
      memberships: [{ id: `mem_${id}`, projectId, principalType: 'WORKER', principalId: id, role: 'MEMBER', scopes: SCOPES, active: true, grantedByType: 'SYSTEM', grantedById: 'test', grantedAt: new Date().toISOString(), revokedAt: null } as ProjectMembership],
      requestId: 'req',
    } as Principal;
  }

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    resetSavedReadStats();
    const made = await createWorker({ name: `w-${Math.random().toString(36).slice(2, 8)}`, displayName: 'w', createdByType: 'SYSTEM', createdById: 'test' });
    await grantMembership({ projectId, principalType: 'WORKER', principalId: made.id, role: 'MEMBER', scopes: SCOPES, grantedByType: 'SYSTEM', grantedById: 'test' });
    workerId = made.id;
  });

  it('answers saved pages without the network, returns excerpts and figures, reports duplicates and unreadable pages', async () => {
    const now = new Date().toISOString();
    const seed = (url: string, text: string) =>
      saveSnapshot({ urlKey: urlKeyOf(url)!, requestedUrl: url, finalUrl: url, status: 200, contentType: 'text/html', sha256: createHash('sha256').update(text).digest('hex'), text, truncated: false, totalChars: text.length, method: 'DIRECT', retrievedAt: now, caller: 'seed' });
    await seed('https://acme.test/pricing', PRICING);
    await seed('https://mirror.test/pricing', PRICING);
    await seed('https://other.test/rates', 'Independent bookkeepers typically charge $500 per month for a small firm with payroll.');
    const item = await enqueueWork({ projectId, workType: 'SYNTHETIC_ECHO', payload: { note: 'x' }, requiredScopes: ['research:read'] as WorkerScope[], createdByType: 'SYSTEM', createdById: 'test' });
    await claimWork({ workerId, scopes: [{ projectId, scopes: SCOPES }], workTypes: ['SYNTHETIC_ECHO'] });
    const out = await tool.run(
      {
        work_item_id: item.id,
        urls: ['https://acme.test/pricing', 'https://mirror.test/pricing', 'https://other.test/rates', 'https://brain-fetch-source-test.invalid/'],
        query: 'monthly price of bookkeeping for a small firm',
        figure_unit: 'USD',
      },
      { principal: principal(workerId), requestId: 'r' },
    );
    const v = out.value as any;
    expect(v.reads).toMatchObject({ asked: 4, fromSaved: 3, fromNetwork: 0, unreadable: 1 });
    expect(v.reads.charsReturned).toBeLessThan(v.reads.charsAvailable);
    expect(v.sources[0].excerpts.some((e: string) => e.includes('$49 per month'))).toBe(true);
    expect(v.sources[0].excerpts.some((e: string) => e.startsWith('However'))).toBe(true);
    expect(v.reads.payloadChars).toBeGreaterThan(0);
    expect(v.figuresCompared[0].sources[0].sentence).toBeUndefined();
    expect(v.sources[0].text).toBeUndefined();
    expect(v.sources[0].saved).toMatchObject({ reused: true });
    expect(v.sources[1].duplicateOf).toBe('https://acme.test/pricing');
    expect(v.sources[3]).toMatchObject({ readable: false, reason: 'DNS_FAILED' });
    const month = v.figuresCompared.find((c: any) => c.unit === 'USD' && c.per === 'month');
    expect(month.divergent).toBe(true);
    expect([...new Set(month.sources.map((s: any) => s.url))].sort()).toEqual(['https://acme.test/pricing', 'https://other.test/rates']);
  });

  it('keeps the single-page answer every existing worker reads', async () => {
    const item = await enqueueWork({ projectId, workType: 'SYNTHETIC_ECHO', payload: { note: 'x' }, requiredScopes: ['research:read'] as WorkerScope[], createdByType: 'SYSTEM', createdById: 'test' });
    await claimWork({ workerId, scopes: [{ projectId, scopes: SCOPES }], workTypes: ['SYNTHETIC_ECHO'] });
    const out = await tool.run({ work_item_id: item.id, url: 'https://brain-fetch-source-test.invalid/' }, { principal: principal(workerId), requestId: 'r' });
    expect((out.value as any).source.reason).toBe('DNS_FAILED');
    expect((out.value as any).method).toBe('DIRECT');
  });

  it('refuses a batch larger than eight', async () => {
    const item = await enqueueWork({ projectId, workType: 'SYNTHETIC_ECHO', payload: { note: 'x' }, requiredScopes: ['research:read'] as WorkerScope[], createdByType: 'SYSTEM', createdById: 'test' });
    await claimWork({ workerId, scopes: [{ projectId, scopes: SCOPES }], workTypes: ['SYNTHETIC_ECHO'] });
    const urls = Array.from({ length: 9 }, (_, i) => `https://x${i}.invalid/`);
    await expect(tool.run({ work_item_id: item.id, urls }, { principal: principal(workerId), requestId: 'r' })).rejects.toThrow(/At most 8/);
  });
});
