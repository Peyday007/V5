/**
 * OPERATOR:RECURRING_OPERATIONAL_FAILURE:666553bc2f177cc1 — RESEARCH_FRAGMENT
 * items ended ATTEMPTS_EXHAUSTED (1,292 in seven days) on "threw: model
 * runpod/openai/gpt-oss-120b timed out during initialization": a provider that
 * did not answer was charged as the work's failure. A thrown provider failure
 * is a route outage and is refunded like one; anything else thrown stays charged.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  classifyItemFailure,
  keepLeaseAlive,
  MAX_REFUNDED_RELEASES,
  recordRouteOutcome,
  refundsFailure,
  resetRouteHealth,
  ROUTE_FAILURE_LIMIT,
  routeHold,
  thrownProviderFailure,
} from '../server/services/freeLane/worker.ts';
import { errorOrigin, markErrorOrigin, meteredIo, thrownReason } from '../server/services/freeLane/worker.ts';

const base = { ok: false, workType: 'RESEARCH_FRAGMENT', touched: false, webSearchRefusing: false, searchStarved: false };

function refunded(why: string, extra: Partial<typeof base> = {}, history = { strikes: 1, releasesSoFar: 0 }): boolean {
  const c = classifyItemFailure({ ...base, ...extra, why });
  return refundsFailure({ ...c, ...history });
}

describe('a model call that threw because its provider did not answer', () => {
  it('reproduces the recorded failure: an initialization timeout is a refunded route outage, not a charged attempt', () => {
    const why = 'threw: model runpod/openai/gpt-oss-120b timed out during initialization';
    const c = classifyItemFailure({ ...base, why });
    expect(c.providerFailure).toBe(true);
    expect(c.transient).toBe(true);
    expect(refunded(why)).toBe(true);
  });

  it('stays refunded however many times it recurs: the route breaker, not the item, bounds an outage', () => {
    const why = 'threw: model runpod/openai/gpt-oss-120b timed out during initialization';
    expect(refunded(why, {}, { strikes: 9, releasesSoFar: MAX_REFUNDED_RELEASES + 3 })).toBe(true);
  });

  it.each([
    'threw: ETIMEDOUT connecting to the provider',
    'threw: cheap lane HTTP 503',
    'threw: HTTP 429 rate limit',
    'threw: socket hang up',
    'threw: runpod unavailable',
    'threw: CUDA out of memory',
  ])('refunds %s', (why) => {
    expect(thrownProviderFailure(why, false)).toBe(true);
    expect(refunded(why)).toBe(true);
  });

  it.each([
    'threw: independence lost: answered by runpod/openai/gpt-oss-120b, a model that produced what this checks',
    "threw: Cannot read properties of undefined (reading 'claims')",
    'threw: canceling statement due to statement timeout',
  ])('still charges %s', (why) => {
    expect(thrownProviderFailure(why, false)).toBe(false);
    expect(refunded(why)).toBe(false);
  });

  it('charges a timeout on a lease that already started a state-changing call: its outcome is unknown (invariant 26)', () => {
    const why = 'threw: brain_submit_claims timed out';
    expect(thrownProviderFailure(why, true)).toBe(false);
    expect(refunded(why, { touched: true })).toBe(false);
  });

  it('leaves the reasons it already read as they were', () => {
    expect(classifyItemFailure({ ...base, why: 'model call failed [provider availability]: HTTP 503' }).providerFailure).toBe(true);
    expect(classifyItemFailure({ ...base, workType: 'RESEARCH_VERIFY', why: 'no JSON in a 412-character reply: prose' }).answeredWithoutJson).toBe(true);
    expect(classifyItemFailure({ ...base, why: 'no readable source among 4 candidates', webSearchRefusing: true }).searchOutage).toBe(true);
    expect(classifyItemFailure({ ...base, ok: true, why: 'threw: timed out' }).transient).toBe(false);
    expect(refunded('the answer did not survive Brain\'s own checks')).toBe(false);
  });
});

/*
 * Review R3: a `threw:` reason is never the model's provider — `ask` turns every completer throw into "model call
 * failed" — so a Brain read or a fetch that timed out was being filed as the model route's outage by its text alone.
 * The item loop now writes the thrown error's origin into the reason, and a non-model origin is never a provider failure.
 */
describe('a thrown timeout from Brain or from a fetch is not the model provider', () => {
  const usage = () => ({ modelCalls: 0, networkBytesOut: 0, networkBytesIn: 0 }) as unknown as Parameters<typeof meteredIo>[0];

  it.each([
    ['brain_get_assignment', 'timed out after 30000 ms'],
    ['brain_fetch_source', 'fetch failed'],
    ['brain_heartbeat_work', 'ECONNRESET'],
    ['source fetch', 'The operation was aborted due to timeout'],
    ['web search', 'HTTP 429 rate limit'],
  ])('a %s throw "%s" is recorded with its origin and is not a provider failure', (origin, message) => {
    const why = thrownReason(markErrorOrigin(new Error(message), origin));
    expect(why).toBe(`threw: ${message} [from ${origin}]`);
    expect(thrownProviderFailure(why, false)).toBe(false);
    expect(classifyItemFailure({ ...base, why }).providerFailure).toBe(false);
  });

  it('still reads Brain being busy as Brain being busy, whatever tool met it', () => {
    const why = thrownReason(markErrorOrigin(new Error('Brain is temporarily busy; the database did not answer in time.'), 'brain_get_assignment'));
    const c = classifyItemFailure({ ...base, why });
    expect(c.brainUnavailable).toBe(true);
    expect(thrownProviderFailure(why, false)).toBe(false);
  });

  it('meteredIo marks a fetch or a search that threw with its origin', async () => {
    const io = meteredIo(usage(), {
      completer: (async () => 'x') as unknown as Parameters<typeof meteredIo>[1]['completer'],
      fetchSource: async () => {
        throw new Error('The operation was aborted due to timeout');
      },
      search: async () => {
        throw new Error('fetch failed');
      },
    });
    const fetched = await io.fetchSource('https://example.org/').catch((error: unknown) => error);
    const searched = await io.search('q').catch((error: unknown) => error);
    expect(errorOrigin(fetched)).toBe('source fetch');
    expect(errorOrigin(searched)).toBe('web search');
    expect(thrownProviderFailure(thrownReason(fetched), false)).toBe(false);
  });

  it('keeps the first origin: an error re-thrown through a second layer is still where it started', () => {
    const error = markErrorOrigin(markErrorOrigin(new Error('timed out'), 'web search'), 'brain_submit_claims');
    expect(errorOrigin(error)).toBe('web search');
  });

  it('leaves an error with no known origin read as before', () => {
    expect(thrownReason(new Error('model runpod/openai/gpt-oss-120b timed out during initialization'))).toBe(
      'threw: model runpod/openai/gpt-oss-120b timed out during initialization',
    );
    expect(thrownReason('plain string')).toBe('threw: plain string');
  });
});

/*
 * Review R1: the refund above skips the item's ceiling because the route breaker bounds an outage — and the
 * breaker skipped every `threw:` reason, so a route timing out on each cold start was never held and its items
 * cycled claim → throw → release for ever. The breaker now counts a thrown provider failure like `ask`'s own.
 */
describe('the route breaker bounds a thrown provider outage', () => {
  const ROUTE = 'runpod/openai/gpt-oss-120b';
  const INIT_TIMEOUT = 'threw: model runpod/openai/gpt-oss-120b timed out during initialization';
  beforeEach(() => resetRouteHealth());

  it('holds a route after ROUTE_FAILURE_LIMIT thrown initialization timeouts, so it is offered no more items', () => {
    const now = Date.now();
    const open: boolean[] = [];
    for (let i = 0; i < ROUTE_FAILURE_LIMIT; i += 1) open.push(recordRouteOutcome(ROUTE, { ok: false, why: INIT_TIMEOUT }, now + i));
    expect(open.at(-1)).toBe(false);
    expect(routeHold(ROUTE, now + ROUTE_FAILURE_LIMIT)).not.toBeNull();
  });

  it('holds it exactly as an equivalent "model call failed" timeout would', () => {
    const now = Date.now();
    for (let i = 0; i < ROUTE_FAILURE_LIMIT; i += 1) {
      recordRouteOutcome(ROUTE, { ok: false, why: INIT_TIMEOUT }, now + i);
      recordRouteOutcome('other/route', { ok: false, why: 'model call failed [provider availability]: timed out' }, now + i);
    }
    expect(routeHold(ROUTE, now + 10) !== null).toBe(routeHold('other/route', now + 10) !== null);
  });

  it('does not count a thrown failure that is not the provider: a bug in the answer, a voided check, Brain\'s own timeout', () => {
    const now = Date.now();
    for (const why of [
      "threw: Cannot read properties of undefined (reading 'claims')",
      'threw: independence lost: answered by runpod/openai/gpt-oss-120b, a model that produced what this checks',
      'threw: canceling statement due to statement timeout',
    ]) {
      for (let i = 0; i < ROUTE_FAILURE_LIMIT + 2; i += 1) expect(recordRouteOutcome(ROUTE, { ok: false, why }, now + i)).toBe(true);
    }
    expect(routeHold(ROUTE, now + 10)).toBeNull();
  });
});

/*
 * Review R2: the LEASE_EXPIRED half of the recorded failure. The lease is renewed on a timer while the model
 * call (a GPU cold start included) runs, so initialization itself does not stop renewals — but one renewal that
 * never settled did: keepLeaseAlive skipped every later beat while a flag said one was in flight, so a heartbeat
 * stuck on a saturated Brain let the lease run out under a job still working.
 */
describe('a lease is kept alive through a renewal that never answers', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('keeps renewing while the model call is still initializing: the timer, not the call, drives the beats', async () => {
    let beats = 0;
    const stop = keepLeaseAlive(async () => {
      beats += 1;
    }, 5);
    // A model call that takes many beats to answer (a cold start), awaited as answerItem would.
    await wait(80);
    stop();
    expect(beats).toBeGreaterThan(3);
  });

  it('asks again after a whole beat without an answer, instead of waiting for ever on the first', async () => {
    let beats = 0;
    const stop = keepLeaseAlive(() => {
      beats += 1;
      // The first renewal never settles: a connection taken and never answered.
      return beats === 1 ? new Promise<never>(() => undefined) : Promise.resolve();
    }, 5);
    await wait(80);
    stop();
    expect(beats).toBeGreaterThan(2);
  });

  it('still does not overlap a renewal that is merely slow, younger than a beat', async () => {
    let beats = 0;
    let inFlight = 0;
    let most = 0;
    const stop = keepLeaseAlive(async () => {
      beats += 1;
      inFlight += 1;
      most = Math.max(most, inFlight);
      await wait(2);
      inFlight -= 1;
    }, 20);
    await wait(130);
    stop();
    expect(beats).toBeGreaterThan(2);
    expect(most).toBe(1);
  });

  it('stops at a refusal, and never renews after it is stopped, even with a hung renewal outstanding', async () => {
    let beats = 0;
    const stop = keepLeaseAlive(() => {
      beats += 1;
      if (beats === 1) return new Promise<never>(() => undefined);
      return Promise.reject(new Error('This lease is no longer current.'));
    }, 5);
    await wait(80);
    expect(beats).toBe(2);
    stop();
    await wait(30);
    expect(beats).toBe(2);
  });
});
