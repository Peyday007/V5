/**
 * L6, free-form goals: a model call that could not be had is the reading's failure, never a judgement of a strategy.
 *
 * Production 2026-12-05 09:33 (wst_c5fd6cc11d1c4ef4ad35, brokering/resale, $1,500 in 14 days, ≤$200 before the first
 * customer pays): the re-critique timed out ("CRITIC: The operation was aborted due to timeout") and every one of five
 * strategies was REJECTED "because the re-critique was refused", under a NEEDS_EVIDENCE verdict with questions built
 * from that. Now an availability failure is asked once more inside the reading's budget; if it still fails the reading
 * is DEGRADED with the failure named, the strategies the first critique found critical stay rejected on those defects,
 * nothing is sent to research, and the next pass reads the goal again instead of holding the failure for six hours.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createWorkstream } from '../server/repos/register.ts';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';
import {
  advanceObjectivePlans,
  laneObjectiveModel,
  OBJECTIVE_DEGRADED_RETRY_MS,
  planObjective,
  type ObjectiveModel,
  type ObjectiveRole,
} from '../server/services/goals/objectivePlan.ts';

let projectId = '';
const now = new Date('2026-12-05T12:00:00.000Z');
const TIMEOUT = 'The operation was aborted due to timeout';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
});

async function goal(intent: string, outcome: string | null = null): Promise<string> {
  const g = await createWorkstream({ projectId, title: intent.slice(0, 60), intent, purpose: 'CAPABILITY', createdByUserId: null });
  if (outcome) await getDb().run('UPDATE workstreams SET outcome = ? WHERE id = ?', [outcome, g.id]);
  return g.id;
}

interface Spec {
  name: string;
  mechanism: string;
  days: [number, number];
  cost: [number, number];
  brokenDependency?: boolean;
}

function strategy(s: Spec, ref: string, key?: string): Record<string, unknown> {
  return {
    ...(key ? { key } : {}),
    name: s.name,
    mechanism: s.mechanism,
    summary: `${s.name}.`,
    steps: [
      { id: '1', action: 'reach out to the first buyers', dependsOn: [], days: 2 },
      { id: '2', action: 'collect payment and deliver', dependsOn: s.brokenDependency ? ['9'] : ['1'], days: 3 },
    ],
    resources: ['owner time'],
    timeDays: { low: s.days[0], high: s.days[1] },
    costUsd: { low: s.cost[0], high: s.cost[1] },
    risks: ['demand is thinner than hoped'],
    assumptions: [{ statement: 'buyers pay the quoted rate', basis: 'ASSUMPTION', source: ref }],
    wouldChange: ['three buyer quotes'],
    killCriteria: ['no paying buyer within the deadline'],
  };
}

type Critic = (keys: string[], call: number) => string | Promise<string>;

/** A scripted lane. `critic` is called with the strategy keys and the critic call's ordinal (retries count). */
function lane(specs: Spec[], critic: Critic, options: { reviser?: (keys: string[], ref: string) => string | Promise<string> } = {}) {
  const calls: { role: ObjectiveRole; timeoutMs: number | undefined; retry: boolean | undefined }[] = [];
  let critiques = 0;
  const model: ObjectiveModel = async (role, _system, prompt, opts) => {
    calls.push({ role, timeoutMs: opts?.timeoutMs, retry: opts?.retry });
    opts?.onRequested?.(role);
    const ref = /(goal:[a-z0-9_]+:intent)/i.exec(prompt)?.[1] ?? 'none';
    const keys = [...prompt.matchAll(/^- (S\d+) \|/gm)].map((m) => m[1]!);
    if (role === 'STRATEGIST') return JSON.stringify({ strategies: specs.map((s) => strategy(s, ref)) });
    if (role === 'CRITIC') {
      const answer = await critic(keys, ++critiques);
      opts?.onServed?.(role);
      return answer;
    }
    if (options.reviser) return options.reviser(keys, ref);
    return JSON.stringify({ strategies: keys.map((k) => strategy({ ...specs[Number(k.slice(1)) - 1]!, brokenDependency: false }, ref, k)) });
  };
  return { model, calls };
}

const timesOut = () => {
  throw new Error(TIMEOUT);
};

interface Judged {
  strategy: { key: string };
  status: string;
  rejectedBecause: string[];
  uncritiquedRevision?: { key: string };
}

/** No strategy's rejection mentions the availability failure. */
function noAvailabilityRejections(strategies: unknown[]): void {
  for (const j of strategies as Judged[]) for (const why of j.rejectedBecause ?? []) expect(why).not.toMatch(/re-critique|refused|timeout|aborted|unavailable|nobody critiqued/i);
}

const BROKERING: Spec[] = [
  { name: 'Broker used office furniture', mechanism: 'list liquidation lots from closing offices and take a commission from buyers', days: [7, 14], cost: [0, 150] },
  { name: 'Resell returned electronics', mechanism: 'buy pallets of customer returns and resell tested units locally', days: [5, 14], cost: [100, 200], brokenDependency: true },
  { name: 'Event equipment rentals', mechanism: 'arrange rentals of idle event gear between owners and organisers for a fee', days: [6, 12], cost: [0, 80] },
  { name: 'Freight load matching', mechanism: 'match small shippers with carriers that have spare capacity for a margin', days: [7, 14], cost: [20, 120] },
  { name: 'Wholesale snack boxes', mechanism: 'source wholesale snack boxes and sell office subscriptions', days: [10, 14], cost: [150, 200] },
];

describe('the production shape: brokering/resale, $1,500 in 14 days, $200 cap (wst_c5fd)', () => {
  it('a re-critique that times out twice degrades the reading, rejects only on first-critique defects, and is re-read on the next call', async () => {
    const id = await goal('Make $1,500 in 14 days brokering or reselling, spending at most $200 before the first customer pays');
    const sent: unknown[] = [];
    const sendNeeds = (async (input: unknown) => {
      sent.push(input);
      return [];
    }) as never;
    const firstCritique = JSON.stringify({
      findings: [
        { strategy: 'S1', kind: 'INCOMPLETE_ECONOMICS', severity: 'CRITICAL', detail: 'gross furniture sales are counted as the owner payout', constraint: '' },
        { strategy: 'S3', kind: 'OTHER', severity: 'MAJOR', detail: 'no named organiser yet', constraint: '' },
      ],
    });
    const { model, calls } = lane(BROKERING, (_keys, n) => (n === 1 ? firstCritique : timesOut()));

    const result = (await planObjective(id, { now, model, construction: false, sendNeeds }))!;
    expect(result.created).toBe(true);
    const reading = result.reading;
    expect(reading.verdict).toBe('DEGRADED');
    expect(reading.error).toMatch(/^CRITIC unavailable on the re-critique after 2 attempts \(The operation was aborted due to timeout\)/);
    expect(reading.error).toMatch(/revisions of S1, S2 were not critiqued/);
    expect(reading.decision.failedRound).toMatchObject({ stage: 're-critique', round: 2, elapsedMs: expect.any(Number), revisionMs: expect.any(Number), critiqueMs: expect.any(Number) });
    expect(reading.decision.iterations).toHaveLength(1);
    expect((reading.decision as { unavailable: { role: string; attempts: number } }).unavailable).toMatchObject({ role: 'CRITIC', attempts: 2 });
    // No questions manufactured from the failure, and nothing sent to research.
    expect((reading.decision as { questions?: unknown }).questions).toBeUndefined();
    expect(sent).toHaveLength(0);

    const judged = reading.strategies as Judged[];
    noAvailabilityRejections(judged);
    const byKey = new Map(judged.map((j) => [j.strategy.key, j]));
    // S1: the critic's critical finding; S2: code's broken dependency. Each stays rejected on its own defect.
    expect(byKey.get('S1')).toMatchObject({ status: 'REJECTED' });
    expect(byKey.get('S1')!.rejectedBecause.join(' ')).toMatch(/gross furniture sales.*\(critic, first critique\)/);
    expect(byKey.get('S2')).toMatchObject({ status: 'REJECTED' });
    expect(byKey.get('S2')!.rejectedBecause.join(' ')).toMatch(/MISSING_DEPENDENCY.*\(code, first critique\)/);
    expect(byKey.get('S2')!.uncritiquedRevision).toBeDefined();
    // The strategies the first critique found nothing critical in are not rejected.
    for (const k of ['S3', 'S4', 'S5']) expect(byKey.get(k)!.status).toBe('SURVIVED');
    // One retry, inside the budget; every attempt was given a ceiling.
    const callLog = reading.calls as { critic: number; retries: number; attempts: { role: string; outcome: string }[] };
    expect(callLog.critic).toBe(3);
    expect(callLog.retries).toBe(1);
    expect(callLog.attempts.filter((a) => a.role === 'CRITIC').map((a) => a.outcome)).toEqual(['ANSWERED', 'FAILED', 'FAILED']);
    expect(calls.every((c) => typeof c.timeoutMs === 'number' && c.timeoutMs > 0)).toBe(true);

    // The next call (`goals plan <id>`) re-reads it at once: the failure is not held for the refresh window.
    const healthy = lane(BROKERING, (_keys, n) => (n === 1 ? firstCritique : '{"findings":[]}'));
    const again = (await planObjective(id, { now, model: healthy.model, construction: false, sendNeeds }))!;
    expect(again.created).toBe(true);
    expect(again.reading.verdict).not.toBe('DEGRADED');
    expect(again.reading.readingKey).toBe(`${reading.readingKey}~1`);
    noAvailabilityRejections(again.reading.strategies);
    // A real plan on the same inputs is held.
    const held = await planObjective(id, { now, model: healthy.model, construction: false, sendNeeds });
    expect(held).toMatchObject({ created: false });
    expect(held!.reading.id).toBe(again.reading.id);
  });
});

const GROOMING: Spec[] = [
  { name: 'Partner with vets', mechanism: 'take referrals from veterinary clinics for in-van grooming', days: [20, 40], cost: [500, 2000] },
  { name: 'Subscription grooming', mechanism: 'sell monthly grooming subscriptions to apartment buildings', days: [25, 45], cost: [800, 2500] },
  { name: 'Marketplace listings', mechanism: 'list the service on local pet-care marketplaces and booking apps', days: [10, 30], cost: [200, 900] },
  { name: 'Contract groomers', mechanism: 'contract freelance groomers and sell their slots under one brand', days: [20, 50], cost: [600, 3000] },
];

describe('a first critique that cannot be had (mobile dog grooming, Lisbon)', () => {
  it('degrades with the failure named, rejects nothing, and the background pass re-reads it once the retry interval has passed', async () => {
    const id = await goal('Launch a mobile dog-grooming service in Lisbon', 'Forty paying repeat customers');
    const { model } = lane(GROOMING, () => {
      throw new Error('fetch failed: ECONNRESET');
    });
    const reading = (await planObjective(id, { now, model, construction: false }))!.reading;
    expect(reading.verdict).toBe('DEGRADED');
    expect(reading.error).toMatch(/^CRITIC unavailable on the first critique after 2 attempts \(fetch failed: ECONNRESET\)/);
    expect(reading.error).toMatch(/critique was refused/);
    expect(reading.decision.failedRound).toMatchObject({ stage: 'initial-critique', round: 1, elapsedMs: expect.any(Number), critiqueMs: expect.any(Number) });
    expect(reading.decision.iterations).toBeUndefined();
    expect((reading.strategies as { status?: string }[]).some((s) => s.status === 'REJECTED')).toBe(false);

    // The pass does not hammer a lane that just failed: not due inside the retry interval…
    const healthy = lane(GROOMING, () => '{"findings":[]}');
    expect(await advanceObjectivePlans(now, { model: healthy.model, construction: false })).toMatchObject({ read: 0, skipped: 'no goal due' });
    // …and due on the next pass after it, inside the same refresh window.
    const later = new Date(now.getTime() + OBJECTIVE_DEGRADED_RETRY_MS);
    const pass = await advanceObjectivePlans(later, { model: healthy.model, construction: false });
    expect(pass).toMatchObject({ read: 1, goalId: id });
    expect(pass.verdict).not.toBe('DEGRADED');
    // Held after a real plan.
    expect(await advanceObjectivePlans(new Date(later.getTime() + OBJECTIVE_DEGRADED_RETRY_MS), { model: healthy.model, construction: false })).toMatchObject({ read: 0, skipped: 'no goal due' });
  });

  it('a retry is not started without the budget for it', async () => {
    const id = await goal('Launch a mobile dog-grooming service in Porto', 'Twenty paying repeat customers');
    const { model, calls } = lane(GROOMING, timesOut);
    const reading = (await planObjective(id, { now, model, construction: false, budgetMs: 10_000 }))!.reading;
    expect(reading.verdict).toBe('DEGRADED');
    expect(reading.error).toMatch(/CRITIC unavailable on the first critique after 1 attempt \(/);
    expect(calls.filter((c) => c.role === 'CRITIC')).toHaveLength(1);
    expect(calls.every((c) => (c.timeoutMs ?? Infinity) <= 10_000)).toBe(true);
  });
});

const LICENSING: Spec[] = [
  { name: 'Direct licence', mechanism: 'license the translation memory directly to engineering firms per seat', days: [30, 60], cost: [0, 500], brokenDependency: true },
  { name: 'Through an LSP', mechanism: 'license through a language-service provider that already serves the firms', days: [20, 50], cost: [0, 300] },
  { name: 'Trade association bundle', mechanism: 'bundle the memory into a trade association membership benefit', days: [40, 60], cost: [100, 800] },
  { name: 'Pilot then contract', mechanism: 'run a paid pilot on one manual then convert to an annual contract', days: [25, 55], cost: [200, 900] },
];

describe('a novel objective (translation-memory licensing to German engineering firms)', () => {
  it('a re-critique that times out once and answers on the retry is a real plan, not a degraded one', async () => {
    const id = await goal('License our translation memory to two German engineering firms within 60 days', 'Two signed annual licences');
    const { model, calls } = lane(LICENSING, (_keys, n) => (n === 2 ? timesOut() : '{"findings":[]}'));
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    expect(reading.verdict).not.toBe('DEGRADED');
    expect((reading.calls as { retries: number }).retries).toBe(1);
    expect(calls.filter((call) => call.role === 'CRITIC').map((call) => call.retry)).toEqual([false, false, true]);
    expect(reading.calls.attempts).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'CRITIC', outcome: 'FAILED', requestedModel: 'CRITIC' }),
      expect.objectContaining({ role: 'CRITIC', outcome: 'ANSWERED', requestedModel: 'CRITIC', servedModel: 'CRITIC' }),
    ]));
    noAvailabilityRejections(reading.strategies);
    // S1's broken dependency was revised and the revision critiqued on the retry: it survives.
    expect((reading.strategies as Judged[]).find((j) => j.strategy.key === 'S1')!.status).toBe('SURVIVED');
  });

  it.each([
    ['{"strategies":[', 'INVALID_JSON_OBJECT', 'did not contain a valid JSON object'],
    ['{"strategies":{}}', 'NO_STRATEGIES_ARRAY', 'did not contain a top-level strategies array'],
  ])('retries revision envelope %s with format guidance and still re-critiques the repair', async (firstReply, category, feedback) => {
    const id = await goal('License our translation memory to two German engineering firms within 60 days', 'Two signed annual licences');
    const { model: healthy, calls } = lane(LICENSING, () => '{"findings":[]}');
    const revisionPrompts: string[] = [];
    const model: ObjectiveModel = async (role, system, prompt, opts) => {
      if (role !== 'REVISER') return healthy(role, system, prompt, opts);
      revisionPrompts.push(prompt);
      if (!opts?.retry || !prompt.includes(feedback)) return firstReply;
      expect(prompt).toContain('Return one JSON object matching the response format above');
      return healthy(role, system, prompt, opts);
    };

    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    expect(revisionPrompts).toHaveLength(2);
    expect(revisionPrompts[0]).not.toContain(feedback);
    const attempts = reading.calls.attempts as { role: ObjectiveRole }[];
    expect(attempts.filter((attempt) => attempt.role === 'REVISER')).toEqual([
      expect.objectContaining({ outcome: 'REFUSED', refusalCategory: category }),
      expect.objectContaining({ outcome: 'ANSWERED' }),
    ]);
    expect(calls.filter((call) => call.role === 'CRITIC')).toHaveLength(2);
    expect((reading.strategies as Judged[]).find((j) => j.strategy.key === 'S1')?.status).toBe('SURVIVED');
  });

  it('a reviser that cannot be had degrades the reading; the strategy is rejected on its code defect, not on the outage', async () => {
    const id = await goal('License our translation memory to three Austrian machine builders within 60 days', 'Three signed annual licences');
    const { model } = lane(LICENSING, () => '{"findings":[]}', { reviser: () => '' });
    const reading = (await planObjective(id, { now, model, construction: false }))!.reading;
    expect(reading.verdict).toBe('DEGRADED');
    expect(reading.error).toMatch(/^REVISER unavailable on the revision after 2 attempts \(answer refused \(off-shape\)\)/);
    expect(reading.decision.failedRound).toEqual({ stage: 'revision', round: 2, elapsedMs: expect.any(Number), revisionMs: expect.any(Number) });
    expect(reading.decision.iterations).toHaveLength(1);
    const judged = reading.strategies as Judged[];
    noAvailabilityRejections(judged);
    const s1 = judged.find((j) => j.strategy.key === 'S1')!;
    expect(s1.status).toBe('REJECTED');
    expect(s1.rejectedBecause.join(' ')).toMatch(/MISSING_DEPENDENCY.*\(code, first critique\)/);
    expect(judged.filter((j) => j.status === 'REJECTED')).toHaveLength(1);
  });
});

it('retries a critic on the configured independent model while keeping the writer on its route', async () => {
  const models: string[] = [];
  const config = {
    url: 'http://unused', key: null, models: ['writer', 'critic'], dailyBudget: 1,
    timeoutMs: 100, fallbackModel: 'writer-fallback', alternateModel: 'alternate-critic',
  };
  const completer = async (_config: unknown, model: string) => {
    models.push(model);
    return '{}';
  };
  const model = laneObjectiveModel({ config, completer })!;
  await model('CRITIC', '', '');
  await model('CRITIC', '', '', { retry: true });
  await model('REVISER', '', '', { retry: true });
  const sameAsWriterFallback = laneObjectiveModel({ config: { ...config, alternateModel: 'writer-fallback' }, completer })!;
  await sameAsWriterFallback('CRITIC', '', '', { retry: true });
  expect(models).toEqual(['critic', 'alternate-critic', 'writer', 'critic']);
});

it('asks both critic routes for JSON through the existing HTTP adapter', async () => {
  const calls: { model: string; json: string | null }[] = [];
  const complete = async (_url: string, request: RequestInit) => {
    const body = JSON.parse(String(request.body));
    const json = body.response_format?.type ?? null;
    calls.push({ model: body.model, json });
    if (body.model === 'critic' && json) return new Response(null, { status: 422 });
    return Response.json({ choices: [{ message: { content: '{"findings":[]}' } }] });
  };
  const model = laneObjectiveModel({ config: {
    url: 'http://unused', key: null, models: ['writer', 'critic'], dailyBudget: 1,
    timeoutMs: 100, alternateModel: 'alternate-critic',
  } })!;
  vi.stubGlobal('fetch', complete);
  try {
    await expect(model('CRITIC', '', '', { timeoutMs: 800 })).resolves.toBe('{"findings":[]}');
    await model('CRITIC', '', '', { retry: true, timeoutMs: 400 });
    await model('STRATEGIST', '', '', { timeoutMs: 300 });
    await model('REVISER', '', '', { timeoutMs: 300 });
  } finally {
    vi.unstubAllGlobals();
  }
  expect(calls).toEqual([
    { model: 'critic', json: 'json_object' },
    { model: 'critic', json: null },
    { model: 'alternate-critic', json: 'json_object' },
    { model: 'writer', json: null },
    { model: 'writer', json: null },
  ]);
});

it.each([null, 'alternate-coding'])(
  'never accepts a critique from the same route that actually wrote a plan (alternate=%s)',
  async (alternateModel) => {
    const id = await goal('License our translation memory to German engineering firms', 'Two signed annual licences');
    const writer = 'runpod/openai/gpt-oss-20b';
    const fallback = 'auto/best-coding';
    const calls: { model: string; critic: boolean }[] = [];
    const { resetRunpod, setRunpodPaused } = await import('../server/services/cheap/runpod.ts');
    resetRunpod();
    setRunpodPaused('the pod is intentionally paused');
    vi.stubGlobal('fetch', async (_url: string, request: RequestInit) => {
      const body = JSON.parse(String(request.body));
      const critic = Boolean(body.response_format);
      calls.push({ model: body.model, critic });
      const prompt = String(body.messages[1].content);
      const ref = /(goal:[a-z0-9_]+:intent)/i.exec(prompt)?.[1] ?? 'none';
      const content = critic ? '{"findings":[]}' : JSON.stringify({ strategies: LICENSING.map((spec) => strategy(spec, ref)) });
      return Response.json({ choices: [{ message: { content } }] });
    });
    try {
      const model = laneObjectiveModel({ config: {
        url: 'http://router.test/v1', key: null, models: [writer, fallback],
        dailyBudget: 10, timeoutMs: 1000, fallbackModel: fallback, alternateModel,
        runpod: { url: 'https://pod.test/v1', key: null, model: 'openai/gpt-oss-20b', label: writer },
      } })!;
      const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
      expect(reading.calls.attempts).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'STRATEGIST', requestedModel: writer, servedModel: fallback, outcome: 'ANSWERED' }),
      ]));
      expect(calls).not.toContainEqual({ model: fallback, critic: true });
      if (!alternateModel) {
        expect(reading.verdict).toBe('DEGRADED');
        expect(reading.chosenStrategy).toBeNull();
        expect(reading.critique).toHaveLength(0);
        expect(reading.error).toContain('independent');
      } else {
        expect(calls).toContainEqual({ model: alternateModel, critic: true });
        expect(reading.verdict).not.toBe('DEGRADED');
        expect(reading.calls.attempts).toEqual(expect.arrayContaining([
          expect.objectContaining({ role: 'CRITIC', requestedModel: alternateModel, servedModel: alternateModel, outcome: 'ANSWERED' }),
        ]));
      }
    } finally {
      vi.unstubAllGlobals();
      resetRunpod();
    }
  },
);

it.each([
  {
    title: 'same model in both fields',
    bodyModel: 'openai/gpt-oss-20b',
    headerModel: 'openai/gpt-oss-20b',
    reported: ['openai/gpt-oss-20b'],
    retry: true,
  },
  {
    title: 'same model with a route echo',
    bodyModel: 'auto/best-coding',
    headerModel: 'openai/gpt-oss-20b',
    reported: ['openai/gpt-oss-20b'],
    retry: false,
  },
  {
    title: 'distinct model',
    bodyModel: 'google/gemini-3.1-flash-lite',
    headerModel: null,
    reported: ['google/gemini-3.1-flash-lite'],
    retry: true,
  },
  {
    title: 'writer model appears in conflicting metadata',
    bodyModel: 'google/gemini-3.1-flash-lite',
    headerModel: 'openai/gpt-oss-20b',
    reported: ['openai/gpt-oss-20b', 'google/gemini-3.1-flash-lite'],
    retry: true,
  },
  {
    title: 'neither conflicting report names the writer',
    bodyModel: 'google/gemini-3.1-flash-lite',
    headerModel: 'openai/gpt-oss-120b',
    reported: ['openai/gpt-oss-120b', 'google/gemini-3.1-flash-lite'],
    retry: true,
  },
  {
    title: 'unknown model',
    bodyModel: 'auto/best-coding',
    headerModel: null,
    reported: [],
    retry: true,
  },
])(
  'distinguishes reported model overlap from the critic route ($title)',
  async ({ bodyModel, headerModel, reported, retry }) => {
    const id = await goal('License our translation memory to German engineering firms', 'Two signed annual licences');
    const writer = 'runpod/openai/gpt-oss-20b';
    const primary = 'auto/best-coding';
    const alternate = 'alternate-coding';
    const writerModel = 'openai/gpt-oss-20b';
    const alternateModel = 'openai/gpt-oss-120b';
    const { resetRunpod } = await import('../server/services/cheap/runpod.ts');
    resetRunpod();
    vi.stubGlobal('fetch', async (url: string, request: RequestInit) => {
      const body = JSON.parse(String(request.body));
      const gpu = url.startsWith('https://pod.test/');
      const reported = gpu ? writerModel : body.model === primary ? bodyModel : alternateModel;
      const header = body.model === primary ? headerModel : reported;
      const prompt = String(body.messages[1].content);
      const ref = /(goal:[a-z0-9_]+:intent)/i.exec(prompt)?.[1] ?? 'none';
      const content = gpu
        ? JSON.stringify({ strategies: LICENSING.map((spec) => strategy(spec, ref)) })
        : '{"findings":[]}';
      return Response.json({ model: reported, choices: [{ message: { content } }] }, {
        headers: gpu || !header ? {} : { 'x-omniroute-model': header, 'x-omniroute-provider': 'groq' },
      });
    });
    try {
      const model = laneObjectiveModel({ config: {
        url: 'http://router.test/v1', key: null, models: [writer, primary],
        dailyBudget: 10, timeoutMs: 1000, fallbackModel: primary, alternateModel: retry ? alternate : null,
        runpod: { url: 'https://pod.test/v1', key: null, model: writerModel, label: writer },
      } })!;
      const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
      const attempts = Array.isArray(reading.calls.attempts) ? reading.calls.attempts : [];
      const critic = attempts.find((attempt) => attempt.role === 'CRITIC');
      const overlap = reported.includes(writerModel);
      expect(critic).toMatchObject({
        requestedModel: primary, servedModel: primary, outcome: overlap ? 'FAILED' : 'ANSWERED',
      });
      expect(critic?.reportedModels).toEqual(reported.length ? reported : undefined);
      expect(attempts.find((attempt) => attempt.role === 'STRATEGIST')).toMatchObject({
        requestedModel: writer, servedModel: writer, reportedModels: [writerModel], outcome: 'ANSWERED',
      });
      if (overlap && retry) {
        expect(reading.calls.attempts).toEqual(expect.arrayContaining([
          expect.objectContaining({
            role: 'CRITIC', requestedModel: alternate, servedModel: alternate, reportedModels: [alternateModel], outcome: 'ANSWERED',
          }),
        ]));
      }
      if (overlap && !retry) {
        expect(reading.verdict).toBe('DEGRADED');
        expect(reading.chosenStrategy).toBeNull();
        expect(reading.critique).toHaveLength(0);
      } else {
        expect(reading.verdict).not.toBe('DEGRADED');
      }
    } finally {
      vi.unstubAllGlobals();
      resetRunpod();
    }
  },
);

it.each(['writer', undefined])(
  'refuses an adapter answer whose served route changed to the writer or was absent (%s)',
  async (firstServed) => {
    const id = await goal('License our translation memory to German engineering firms', 'Two signed annual licences');
    const config = {
      url: 'http://unused', key: null, models: ['writer', 'critic'], dailyBudget: 1,
      timeoutMs: 100, alternateModel: 'alternate-critic',
    };
    const completer: Completer = async (_config, route, _system, prompt, options) => {
      if (route === 'critic') {
        if (firstServed) options?.onServed?.(firstServed);
        return '{"findings":[]}';
      }
      options?.onServed?.(route);
      if (route === 'alternate-critic') return '{"findings":[]}';
      const ref = /(goal:[a-z0-9_]+:intent)/i.exec(prompt)?.[1] ?? 'none';
      return JSON.stringify({ strategies: LICENSING.map((spec) => strategy(spec, ref)) });
    };
    const model = laneObjectiveModel({ config, completer })!;
    const reading = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    expect(reading.verdict).not.toBe('DEGRADED');
    const attempts = (reading.calls.attempts as { role: string; servedModel?: string }[]).filter(({ role }) => role === 'CRITIC');
    expect(attempts).toEqual([
      expect.objectContaining({ requestedModel: 'critic', outcome: 'FAILED' }),
      expect.objectContaining({ requestedModel: 'alternate-critic', servedModel: 'alternate-critic', outcome: 'ANSWERED' }),
    ]);
    expect(attempts[0]?.servedModel).toBe(firstServed);
  },
);

it('records why a critique was refused without storing the reply or approving unjudged strategies', async () => {
  const id = await goal('License our translation memory to German engineering firms', 'Two signed annual licences');
  const marker = 'unpersisted critic content';
  const { model } = lane(LICENSING, (_keys, call) => (call === 1 ? `{"findings":[${marker}` : JSON.stringify({ result: marker })));
  const reading = (await planObjective(id, { now, model, construction: false }))!.reading;

  expect(reading.verdict).toBe('DEGRADED');
  expect(reading.chosenStrategy).toBeNull();
  expect(reading.error).toMatch(/answer refused \(off-shape\)/);
  expect(reading.calls.attempts).toEqual([
    expect.objectContaining({ role: 'STRATEGIST', outcome: 'ANSWERED' }),
    expect.objectContaining({ role: 'CRITIC', outcome: 'REFUSED', refusalCategory: 'INVALID_JSON_OBJECT' }),
    expect.objectContaining({ role: 'CRITIC', outcome: 'REFUSED', refusalCategory: 'NO_FINDINGS_ARRAY' }),
  ]);
  expect(JSON.stringify(reading)).not.toContain(marker);
});

it.each([false, true])(
  'keeps the critic route that recovered observed writer overlap, then checks fresh model identity on revision (writer returns=%s)',
  async (recheckOverlaps) => {
    const id = await goal('License our translation memory to German engineering firms within 60 days', 'Two signed annual licences');
    const config: LaneConfig = {
      url: 'http://unused', key: null, models: ['writer', 'auto/best-coding'], dailyBudget: 1,
      timeoutMs: 100, alternateModel: 'groq/openai/gpt-oss-120b',
    };
    const primary = config.models[1]!;
    const alternate = config.alternateModel!;
    const writerModel = 'openai/gpt-oss-20b';
    const draftCritic = 'openai/gpt-oss-120b';
    let primaryCalls = 0;
    let alternateCalls = 0;
    const complete: Completer = async (_config, route, _system, prompt, options) => {
      options?.onServed?.(route);
      if (route === primary) {
        const initial = ++primaryCalls === 1;
        options?.onReportedModels?.([initial ? writerModel : 'gemini-3-flash-preview']);
        return initial ? '{"findings":[]}' : 'unparseable critique';
      }
      if (route === alternate) {
        const overlaps = ++alternateCalls === 2 && recheckOverlaps;
        options?.onReportedModels?.([overlaps ? writerModel : draftCritic]);
        return '{"findings":[]}';
      }
      options?.onReportedModels?.([writerModel]);
      const ref = /(goal:[a-z0-9_]+:intent)/i.exec(prompt)?.[1] ?? 'none';
      const keys = [...prompt.matchAll(/^- (S\d+) \|/gm)].map((match) => match[1]!);
      return JSON.stringify({ strategies: keys.length
        ? keys.map((key) => strategy({ ...LICENSING[Number(key.slice(1)) - 1]!, brokenDependency: false }, ref, key))
        : LICENSING.map((spec) => strategy(spec, ref)) });
    };
    const model = laneObjectiveModel({ config, completer: complete })!;
    const { reading } = (await planObjective(id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!;
    type Attempt = { role: ObjectiveRole; requestedModel?: string; outcome: string; reportedModels?: string[] };
    const attempts = (reading.calls.attempts as Attempt[]).filter(({ role }) => role === 'CRITIC');
    expect(attempts.map(({ requestedModel, outcome, reportedModels }) => [requestedModel, outcome, reportedModels])).toEqual([
      [primary, 'FAILED', [writerModel]],
      [alternate, 'ANSWERED', [draftCritic]],
      [alternate, recheckOverlaps ? 'FAILED' : 'ANSWERED', [recheckOverlaps ? writerModel : draftCritic]],
      ...(recheckOverlaps ? [[primary, 'REFUSED', ['gemini-3-flash-preview']]] : []),
    ]);
    if (recheckOverlaps) {
      expect(reading.verdict).toBe('DEGRADED');
      expect(reading.chosenStrategy).toBeNull();
      expect(reading.critique).toHaveLength(1);
    } else {
      expect(reading.verdict).not.toBe('DEGRADED');
      expect(reading.critique).toHaveLength(2);
      expect((reading.strategies as Judged[]).find(({ strategy }) => strategy.key === 'S1')?.status).toBe('SURVIVED');
    }
  },
);

it('uses the successful timeout retry for later re-critiques without carrying it into the next reading', async () => {
  const id = await goal('License our translation memory to German engineering firms within 60 days', 'Two signed annual licences');
  const nextId = await goal('License our translation memory to Swiss engineering firms within 60 days', 'Four signed annual licences');
  const config = {
    url: 'http://unused', key: null, models: ['writer', 'critic'], dailyBudget: 1,
    timeoutMs: 100, fallbackModel: 'writer-fallback', alternateModel: 'alternate-critic',
  };
  let primaryCritiques = 0;
  let revisions = 0;
  const complete: Completer = async (_config, route, _system, prompt, options) => {
    if (route === 'critic' && ++primaryCritiques === 2) timesOut();
    options?.onServed?.(route);
    if (route !== 'writer') return '{"findings":[]}';
    const ref = /(goal:[a-z0-9_]+:intent)/i.exec(prompt)?.[1] ?? 'none';
    const keys = [...prompt.matchAll(/^- (S\d+) \|/gm)].map((match) => match[1]!);
    if (!keys.length) return JSON.stringify({ strategies: LICENSING.map((spec) => strategy(spec, ref)) });
    revisions += 1;
    return JSON.stringify({ strategies: keys.map((key) => strategy({
      ...LICENSING[Number(key.slice(1)) - 1]!,
      brokenDependency: revisions === 1,
    }, ref, key)) });
  };
  const model = laneObjectiveModel({ config, completer: complete })!;
  const read = (goalId: string) => planObjective(goalId, { now, model, construction: false, sendNeeds: (async () => []) as never });
  const reading = (await read(id))!.reading;
  type Attempt = { role: ObjectiveRole; requestedModel?: string; outcome: string };
  const attempts = reading.calls.attempts as Attempt[];
  expect(reading.decision.iterations).toHaveLength(3);
  expect((reading.strategies as Judged[]).find(({ strategy }) => strategy.key === 'S1')?.status).toBe('SURVIVED');
  expect(attempts.filter(({ role }) => role === 'CRITIC').map(({ requestedModel, outcome }) => [requestedModel, outcome])).toEqual([
    ['critic', 'ANSWERED'], ['critic', 'FAILED'], ['alternate-critic', 'ANSWERED'], ['alternate-critic', 'ANSWERED'],
  ]);
  expect(attempts.filter(({ role }) => role !== 'CRITIC').every(({ requestedModel }) => requestedModel === 'writer')).toBe(true);

  const next = (await read(nextId))!.reading;
  expect((next.calls.attempts as Attempt[]).find(({ role }) => role === 'CRITIC')?.requestedModel).toBe('critic');
});

it('records bounded completion metadata for an empty independent retry from the original response', async () => {
  const id = await goal('License our translation memory to German engineering firms', 'Two signed annual licences');
  const writer = 'writer-coding';
  const primary = 'auto/best-coding';
  const alternate = 'alternate-coding';
  const writerModel = 'openai/gpt-oss-20b';
  const unpersisted = 'unpersisted reasoning and provider usage details';
  const calls: { route: string; maxTokens: number }[] = [];
  vi.stubGlobal('fetch', async (_url: string, request: RequestInit) => {
    const body = JSON.parse(String(request.body));
    calls.push({ route: body.model, maxTokens: body.max_tokens });
    const ref = /(goal:[a-z0-9_]+:intent)/i.exec(body.messages[1].content)?.[1] ?? 'none';
    if (body.model === writer) {
      return Response.json({
        model: writerModel,
        choices: [{ message: { content: JSON.stringify({ strategies: LICENSING.map((spec) => strategy(spec, ref)) }) } }],
      });
    }
    if (body.model === primary) {
      return Response.json({ model: writerModel, choices: [{ message: { content: '{"findings":[]}' } }] });
    }
    return Response.json({
      model: 'nvidia/nemotron',
      choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: unpersisted } }],
      usage: { completion_tokens: body.max_tokens, provider_details: unpersisted },
    });
  });
  try {
    const model = laneObjectiveModel({ config: {
      url: 'http://router.test/v1', key: null, models: [writer, primary],
      dailyBudget: 10, timeoutMs: 1000, alternateModel: alternate,
    } })!;
    const reading = (await planObjective(id, { now, model, construction: false }))!.reading;
    expect(reading.verdict).toBe('DEGRADED');
    expect(reading.chosenStrategy).toBeNull();
    expect(calls.map(({ route }) => route)).toEqual([writer, primary, alternate]);
    const last = calls[2]!.maxTokens;
    expect(last).toBeGreaterThan(0);
    expect(reading.calls.attempts).toEqual([
      expect.objectContaining({ role: 'STRATEGIST', outcome: 'ANSWERED' }),
      expect.objectContaining({ role: 'CRITIC', outcome: 'FAILED', requestedModel: primary }),
      expect.objectContaining({
        role: 'CRITIC', outcome: 'REFUSED', requestedModel: alternate, refusalCategory: 'EMPTY_ANSWER',
        completion: { maxTokens: last, finishReason: 'length', completionTokens: last, wireResponseFormat: 'json_object' },
      }),
    ]);
    expect(JSON.stringify(reading)).not.toContain(unpersisted);
  } finally {
    vi.unstubAllGlobals();
  }
});
