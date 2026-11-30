/**
 * OPERATOR:RECURRING_OPERATIONAL_FAILURE:666553bc2f177cc1 — RESEARCH_FRAGMENT
 * items ended ATTEMPTS_EXHAUSTED (1,292 in seven days) on a GPU route that did
 * not answer ("model runpod/openai/gpt-oss-120b timed out during
 * initialization" while the pod cold-started). Every completer throw reaches an
 * item through `ask`, as "model call failed [cause]: …" (`modelCallFailure`, the
 * builder `ask` itself uses), and was refunded as a route outage only when its
 * words matched PROVIDER_BUSY. A failure `ask` tagged "broken GPU" whose words
 * did not — runpod's own status, CUDA out of memory, the GPU slot down with the
 * fallback's words — spent the item's strikes and refund ceiling and was then
 * charged against the work. The tag is now read: a provider outage is refunded
 * and bounded by the route breaker; nothing a model call did not say is.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  chargedFailureDetail,
  classifyItemFailure,
  errorOrigin,
  itemFailureClass,
  keepLeaseAlive,
  markErrorOrigin,
  MAX_REFUNDED_RELEASES,
  meteredIo,
  modelCallFailure,
  providerOwnCause,
  recordRouteOutcome,
  refundsFailure,
  resetRouteHealth,
  ROUTE_FAILURE_LIMIT,
  routeHold,
  thrownReason,
} from '../server/services/freeLane/worker.ts';

const base = { ok: false, workType: 'RESEARCH_FRAGMENT', touched: false, webSearchRefusing: false, searchStarved: false };
const ROUTE = 'runpod/openai/gpt-oss-120b';

function refunded(why: string, extra: Partial<typeof base> = {}, history = { strikes: 1, releasesSoFar: 0 }): boolean {
  const c = classifyItemFailure({ ...base, ...extra, why });
  return refundsFailure({ ...c, ...history });
}

/** What an item spends before it is charged: the strikes and refunded releases of a recurring outage. */
const RECURRING = { strikes: 9, releasesSoFar: MAX_REFUNDED_RELEASES + 3 };

describe('a GPU route that did not answer, recorded as `ask` records it', () => {
  it('records the initialization timeout as a model call failure tagged with its route cause', () => {
    expect(modelCallFailure(`model ${ROUTE} timed out during initialization`)).toBe(
      `model call failed [broken GPU]: model ${ROUTE} timed out during initialization`,
    );
  });

  it.each([
    ['the recorded initialization timeout', modelCallFailure(`model ${ROUTE} timed out during initialization`)],
    ['runpod reporting the job failed', modelCallFailure('runpod returned FAILED for job 7f3a')],
    ['the GPU out of memory', modelCallFailure('CUDA error: out of memory')],
    ['a pod that is not running', modelCallFailure('pod is not running')],
    ['the GPU slot down while the fallback timed out too', modelCallFailure('upstream timed out', true)],
  ])('refunds %s however often it recurs: the route breaker, not the item, bounds an outage', (_name, why) => {
    const c = classifyItemFailure({ ...base, why });
    expect(c.transient).toBe(true);
    expect(c.providerFailure).toBe(true);
    expect(refunded(why, {}, RECURRING)).toBe(true);
  });

  it('counts each of them against the route, so a cold-starting route is held and offered no more items', () => {
    resetRouteHealth();
    const now = Date.now();
    const why = modelCallFailure('runpod returned FAILED for job 7f3a');
    for (let i = 0; i < ROUTE_FAILURE_LIMIT; i += 1) recordRouteOutcome(ROUTE, { ok: false, why }, now + i);
    expect(routeHold(ROUTE, now + ROUTE_FAILURE_LIMIT)).not.toBeNull();
    resetRouteHealth();
  });

  it.each([
    ['a credential the route refused', modelCallFailure('HTTP 401 unauthorized')],
    ['a model the route does not serve', modelCallFailure('HTTP 404 model not found')],
  ])('still ends %s within the item\'s own budget: configuration, not an outage', (_name, why) => {
    expect(classifyItemFailure({ ...base, why }).providerFailure).toBe(false);
    expect(refunded(why, {}, RECURRING)).toBe(false);
  });

  it.each([
    'threw: model runpod/openai/gpt-oss-120b timed out during initialization',
    'threw: ETIMEDOUT',
    'threw: fetch failed',
    'threw: helper said HTTP 503',
    'threw: socket hang up',
    "threw: Cannot read properties of undefined (reading 'claims')",
    'threw: canceling statement due to statement timeout',
  ])('never refunds a thrown error as a provider outage: no model call reaches an item that way (%s)', (why) => {
    expect(classifyItemFailure({ ...base, why }).providerFailure).toBe(false);
    expect(refunded(why, {}, RECURRING)).toBe(false);
  });

  it.each([
    'threw: model runpod/openai/gpt-oss-120b timed out',
    'threw: fetch failed',
    'threw: helper said HTTP 503',
    'threw: socket hang up',
  ])('never counts a thrown error against a route, so a healthy route is not held for a fault that is not its own (%s)', (why) => {
    resetRouteHealth();
    const now = Date.now();
    for (let i = 0; i < ROUTE_FAILURE_LIMIT + 2; i += 1) expect(recordRouteOutcome(ROUTE, { ok: false, why }, now + i)).toBe(true);
    expect(routeHold(ROUTE, now + 10)).toBeNull();
  });

  it('charges an untagged thrown error against the item\'s own attempts, first time or recurring: it is not an outage', () => {
    const why = 'threw: socket hang up';
    const c = classifyItemFailure({ ...base, why });
    expect(c.transient).toBe(false);
    expect(refundsFailure({ ...c, strikes: 1, releasesSoFar: 0 })).toBe(false);
    expect(refundsFailure({ ...c, ...RECURRING })).toBe(false);
  });

  it('leaves the reasons it already read as they were', () => {
    expect(classifyItemFailure({ ...base, why: 'model call failed [provider availability]: HTTP 503' }).providerFailure).toBe(true);
    expect(classifyItemFailure({ ...base, why: 'model call failed [unclassified]: something odd' }).providerFailure).toBe(false);
    expect(classifyItemFailure({ ...base, workType: 'RESEARCH_VERIFY', why: 'no JSON in a 412-character reply: prose' }).answeredWithoutJson).toBe(true);
    expect(classifyItemFailure({ ...base, why: 'no readable source among 4 candidates', webSearchRefusing: true }).searchOutage).toBe(true);
    expect(classifyItemFailure({ ...base, ok: true, why: 'model call failed [broken GPU]: x' }).transient).toBe(false);
    expect(refunded("the answer did not survive Brain's own checks")).toBe(false);
  });
});

beforeEach(() => resetRouteHealth());

/*
 * A `threw:` reason is never the model's provider — `ask` turns every completer throw into "model call failed" —
 * so no thrown error is refunded as a route outage. The item loop writes the thrown error's origin into the reason,
 * so the rows say which call failed.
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
    expect(classifyItemFailure({ ...base, why }).providerFailure).toBe(false);
    expect(refunded(why)).toBe(false);
  });

  it('still reads Brain being busy as Brain being busy, whatever tool met it', () => {
    const why = thrownReason(markErrorOrigin(new Error('Brain is temporarily busy; the database did not answer in time.'), 'brain_get_assignment'));
    const c = classifyItemFailure({ ...base, why });
    expect(c.brainUnavailable).toBe(true);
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
    expect(classifyItemFailure({ ...base, why: thrownReason(fetched) }).providerFailure).toBe(false);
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

/*
 * Review F3. A refund is for an origin proven to be the model's provider: under a GPU slot whose own calls are
 * failing, `ask` tags whatever the fallback said "broken GPU", and the tag alone refunded a fallback's
 * credential or routing refusal for ever. The words decide the refund; the tag still feeds the route breaker.
 */
describe('a GPU slot that is down refunds only what its provider\'s own words show to be an outage', () => {
  it.each([
    ['a credential the fallback refused', modelCallFailure('HTTP 401 unauthorized', true)],
    ['a model the fallback does not serve', modelCallFailure('HTTP 404 model not found', true)],
    ['words that name no outage at all', modelCallFailure('upstream said: model is warming up', true)],
  ])('charges %s within the item\'s own budget, though ask tagged it "broken GPU"', (_name, why) => {
    expect(why).toMatch(/^model call failed \[broken GPU\]: GPU slot's own calls failing; the fallback then said: /);
    const c = classifyItemFailure({ ...base, why });
    expect(c.providerFailure).toBe(false);
    expect(refunded(why, {}, RECURRING)).toBe(false);
  });

  it('still counts it against the route, so the down slot is held all the same', () => {
    resetRouteHealth();
    const now = Date.now();
    const why = modelCallFailure('HTTP 401 unauthorized', true);
    for (let i = 0; i < ROUTE_FAILURE_LIMIT; i += 1) recordRouteOutcome(ROUTE, { ok: false, why }, now + i);
    expect(routeHold(ROUTE, now + ROUTE_FAILURE_LIMIT)).not.toBeNull();
    resetRouteHealth();
  });

  it('reads the provider\'s own words, and the tag only when the words were not overridden by the slot state', () => {
    expect(providerOwnCause(modelCallFailure('runpod returned FAILED for job 7f3a'))).toBe('broken GPU');
    expect(providerOwnCause(modelCallFailure('CUDA error: out of memory', true))).toBe('broken GPU');
    expect(providerOwnCause(modelCallFailure('HTTP 401 unauthorized', true))).toBe('credentials');
    expect(providerOwnCause(modelCallFailure('HTTP 503', true))).toBe('provider availability');
    expect(providerOwnCause('threw: timed out')).toBeNull();
  });
});

/*
 * Review F3, the measure. The charged failure wrote one sentence for every cause, so an exhausted item's row
 * (its `result_summary`) said nothing about why: production rows of 2026-11-04/05 read, verbatim,
 * "free lane (brain-b) produced no answer Brain accepted for this RESEARCH_AUDIT". The reasons below are the
 * forms the item loop writes and the recorded failures carry (`ask`'s model-call failure, the claim gate's
 * "did not survive", source discovery's "no readable source", the item loop's thrown error).
 */
describe('the row that exhausts an item says which failure exhausted it', () => {
  const MODEL = 'runpod/openai/gpt-oss-120b';
  const RECORDED: Array<[string, ReturnType<typeof itemFailureClass>]> = [
    ["the answer did not survive Brain's own checks: 3 claim(s) offered, dropped {\"unquoted\":3} from 2 source(s)", 'ANSWER_REFUSED'],
    ["the answer did not survive Brain's own checks (unquoted, uncited or empty)", 'ANSWER_REFUSED'],
    ['no readable source among 0 candidate page(s), none from web search: {}', 'NO_READABLE_SOURCE'],
    ['the model returned no usable JSON', 'NO_JSON'],
    ['no JSON in a 412-character reply: prose', 'NO_JSON'],
    [modelCallFailure(`model ${MODEL} timed out during initialization`), 'MODEL_CALL_FAILED'],
    ['threw: timed out after 30000 ms [from brain_get_assignment]', 'THREW'],
    ['threw: The database pool had no free connection; 593 caller(s) waiting', 'BRAIN_UNAVAILABLE'],
    ['refused: the lease is no longer current', 'LEASE_LOST'],
    ['independence lost: answered by auto/best-coding, a model that produced what this checks', 'INDEPENDENCE_LOST'],
  ];

  it.each(RECORDED)('classifies "%s" as %s', (why, expected) => {
    expect(itemFailureClass(why)).toBe(expected);
  });

  it('keeps the sentence every reader already matches, then names the class and the reason', () => {
    const why = RECORDED[0]![0];
    const detail = chargedFailureDetail(MODEL, 'RESEARCH_FRAGMENT', why);
    expect(detail.startsWith(`free lane (${MODEL}) produced no answer Brain accepted for this RESEARCH_FRAGMENT`)).toBe(true);
    expect(detail).toContain('[ANSWER_REFUSED]');
    expect(detail).toContain(why);
  });

  it('gives different failures different rows, which the one sentence it used to write never did', () => {
    const details = new Set(RECORDED.map(([why]) => chargedFailureDetail(MODEL, 'RESEARCH_FRAGMENT', why)));
    expect(details.size).toBe(RECORDED.length);
    const classes = new Set(RECORDED.map(([why]) => /\[([A-Z_]+)\]/.exec(chargedFailureDetail(MODEL, 'RESEARCH_FRAGMENT', why))?.[1]));
    expect(classes.size).toBe(new Set(RECORDED.map(([, c]) => c)).size);
  });

  it('never writes a credential into the row', () => {
    const detail = chargedFailureDetail(MODEL, 'RESEARCH_FRAGMENT', 'model call failed [credentials]: Bearer sk-abcdefghijklmnopqrstuv refused');
    expect(detail).not.toContain('sk-abcdefghijklmnopqrstuv');
    expect(detail).toContain('[MODEL_CALL_FAILED]');
  });

  it('stays inside the queue\'s summary limit however long the reason', () => {
    expect(chargedFailureDetail(MODEL, 'RESEARCH_FRAGMENT', `no readable source among 9 candidate page(s): ${'x'.repeat(5000)}`).length).toBeLessThanOrEqual(600);
  });
});
