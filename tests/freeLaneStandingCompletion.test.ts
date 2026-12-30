import { describe, expect, it, vi } from 'vitest';
import { ask, citedExcerpt, renderNumberedSources, standingExtractionSchema, chargedFailureDetail, classifyItemFailure, refundedReleasesSoFar, refundsFailure } from '../server/services/freeLane/worker.ts';
import { httpCompleter, type Completer, type CompletionMetadata, type LaneConfig } from '../server/services/cheap/lane.ts';

import { standingCompletionSummary } from '../scripts/standing-completion-summary.ts';

const config: LaneConfig = { url: 'http://unused.invalid', key: null, models: ['groq/openai/gpt-oss-120b'], dailyBudget: 1, timeoutMs: 1000 };
const model = config.models[0]!;
const phase = 'standing claims extraction' as const;

describe('standing completion facts (controlled transport; no provider)', () => {
  it('reports only bounded facts about provider throws and preserves the existing call limit', async () => {
    const call = vi.fn<Completer>().mockRejectedValue(new Error('cheap lane HTTP 429 private text'));
    const calls: unknown[] = [];
    expect(await ask(call, config, model, 'brief', undefined, {
      standingResearchPhase: phase,
      onStandingAttempt: (attempt) => calls.push({
        ...attempt, itemCallOrdinal: calls.length + 1, failure: { ...attempt.failure, message: 'private text' },
      }),
    })).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
    expect(standingCompletionSummary({ total: 1, calls })).toEqual({
      total: 1,
      calls: [{ phase, askAttempt: 1, result: 'thrown', itemCallOrdinal: 1,
        failure: { category: 'provider availability', httpStatus: 429 } }],
    });
    expect(standingCompletionSummary({ total: 1, calls: [{
      phase, askAttempt: 1, result: 'thrown', itemCallOrdinal: 1,
      failure: { category: 'unexpected response text', httpStatus: 429 },
    }] })).toEqual({
      total: 1, calls: [{ phase, askAttempt: 1, result: 'thrown', itemCallOrdinal: 1 }],
    });
  });

  it.each([200, 400, 422])('constrains only the existing retry after the observed Groq exhaustion (%i)', async (status) => {
    const source = 'S1.1 The dated announcement is open. S2.3 An independent source confirms the date.';
    const original = `Brief and full claim schema. ${source.repeat(245)}`;
    const expected = { claims: [{ source: 1, sentences: [1], evidence_lane: 'demand_signal' }] };
    const wireFormats: unknown[] = [];
    const sent: { max_tokens: number; response_format?: unknown; messages: { content: string }[] }[] = [];
    vi.stubEnv('BRAIN_CHEAP_LLM_WINDOW_TOKENS', '8000');
    vi.stubGlobal('fetch', async (_url: string, request: RequestInit) => {
      sent.push(JSON.parse(String(request.body)));
      if (sent.length === 1) {
        return Response.json({ choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { completion_tokens: 4096 } });
      }
      if (status !== 200) return new Response(null, { status });
      return Response.json({ choices: [{ message: { content: JSON.stringify(expected) }, finish_reason: 'stop' }] });
    });
    try {
      const result = await ask(httpCompleter, config, model, original, undefined, {
        standingResearchPhase: phase,
        onStandingAttempt: (attempt) => wireFormats.push(attempt.metadata?.wireResponseFormat),
      });
      expect(result).toEqual(status === 200 ? expected : null);
      expect(sent).toHaveLength(2);
      expect(wireFormats).toEqual(['plain', status === 200 ? 'json_object' : undefined]);
      expect(sent.map((one) => one.max_tokens)).toEqual([8000, 8000]);
      expect(sent[0]?.response_format).toBeUndefined();
      expect(sent[1]?.response_format).toEqual({ type: 'json_object' });
      expect(sent[1]?.messages[1]?.content).toContain(original);
      expect(sent[1]?.messages[1]?.content).toContain('return at most ONE claim');
      expect(sent[1]?.messages[1]?.content).toContain('required unresolved lane');
      expect(sent[1]?.messages[1]?.content).toContain('not proof that omitted claims or other lanes are absent or satisfied');
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('retains separate metadata for empty then valid, with exactly the old two attempts', async () => {
    const seen: unknown[] = []; const failures: string[] = []; let calls = 0;
    const transport: Completer = async (_c, _m, _s, p, opts) => {
      expect(p).not.toContain('return at most ONE claim');
      ++calls;
      if (calls === 1) {
        opts?.onCompletionMetadata?.({ maxTokens: 1500, finishReason: 'length', completionTokens: 1500 });
        return '';
      }
      opts?.onCompletionMetadata?.({ maxTokens: 1500, finishReason: 'stop', completionTokens: 12 });
      return '{"claims":[]}';
    };
    expect(await ask(transport, config, model, 'controlled', (why) => failures.push(why), { standingResearchPhase: phase, onStandingAttempt: (v) => seen.push(v) })).toEqual({ claims: [] });
    expect(calls).toBe(2);
    expect(failures).toEqual(['no JSON in a 0-character reply: empty']);
    expect(seen).toEqual([
      { phase, askAttempt: 1, result: 'empty', metadata: { maxTokens: 1500, finishReason: 'length', completionTokens: 1500 } },
      { phase, askAttempt: 2, result: 'nonempty', metadata: { maxTokens: 1500, finishReason: 'stop', completionTokens: 12 } },
    ]);
  });

  it.each<{
    label: string;
    phase?: NonNullable<Parameters<typeof ask>[5]>['standingResearchPhase'];
    reasons: CompletionMetadata['finishReason'][];
    retryChanges: boolean;
    firstThrows?: boolean;
  }>([
    { label: 'length', phase, reasons: ['length'], retryChanges: true },
    { label: 'missing metadata', phase, reasons: [], retryChanges: false },
    { label: 'ambiguous metadata', phase, reasons: ['length', 'length'], retryChanges: false },
    { label: 'normal stop', phase, reasons: ['stop'], retryChanges: false },
    { label: 'transport throw', phase, reasons: ['length'], retryChanges: false, firstThrows: true },
    { label: 'source discovery', phase: 'standing source discovery' as const, reasons: ['length'], retryChanges: false },
    { label: 'non-standing', phase: undefined, reasons: ['length'], retryChanges: false },
  ])('keeps the existing two-call bound with $label', async ({ phase, reasons, retryChanges, firstThrows }) => {
    const prompts: string[] = [];
    const original = 'Existing brief and JSON schema. S1.1 Exact source quotation.';
    const transport: Completer = async (_config, _model, _system, prompt, options) => {
      prompts.push(prompt);
      for (const finishReason of reasons) {
        options?.onCompletionMetadata?.({ maxTokens: 8000, completionTokens: 4096, finishReason });
      }
      expect(options?.maxTokens).toBe(8000);
      if (firstThrows && prompts.length === 1) throw new Error('controlled transport failure');
      return '';
    };
    expect(await ask(transport, config, model, original, undefined, {
      standingResearchPhase: phase,
      onStandingAttempt: () => undefined,
    })).toBeNull();
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toBe(original);
    if (retryChanges) {
      expect(prompts[1]).toContain(original);
      expect(prompts[1]).toContain('Return the JSON object directly');
    } else {
      expect(prompts[1]).toBe(original);
    }
  });

  it('replays two capped empty extraction replies without adding a call or inventing an answer', async () => {
    const prompts: string[] = [];
    const strict: (boolean | undefined)[] = [];
    const failures: string[] = [];
    const original = 'Required lane and original scope. [S1.1] Original evidence sentence. Full claim schema.';
    const transport: Completer = async (_c, _m, _s, p, opts) => {
      prompts.push(p);
      strict.push(opts?.strictJson);
      opts?.onCompletionMetadata?.({ maxTokens: 8000, completionTokens: 4096, finishReason: 'length' });
      return '';
    };
    expect(await ask(transport, config, model, original, (why) => failures.push(why), {
      standingResearchPhase: phase, onStandingAttempt: () => undefined,
    })).toBeNull();
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toBe(original);
    expect(prompts[1]).toContain(original);
    expect(prompts[1]).toContain('return at most ONE claim');
    expect(prompts[1]).toContain('If none is supported, return {"claims":[]}');
    expect(strict).toEqual([undefined, true]);
    expect(failures).toEqual(Array(2).fill('no JSON in a 0-character reply: empty'));
  });

  it('replays the actual gen9 terminal 0-character outcome without inventing metadata', async () => {
    const seen: unknown[] = []; let why = ''; let calls = 0;
    // Actual final empty text is known. The first response is a controlled matching empty,
    // not a claim about the missing historical provider response.
    const transport: Completer = async () => { ++calls; return ''; };
    expect(await ask(transport, config, model, 'controlled', (v) => { why = v; }, { standingResearchPhase: phase, onStandingAttempt: (v) => seen.push(v) })).toBeNull();
    expect(calls).toBe(2);
    expect(chargedFailureDetail(model, 'RESEARCH_FRAGMENT', why)).toBe('free lane (groq/openai/gpt-oss-120b) produced no answer Brain accepted for this RESEARCH_FRAGMENT [NO_JSON]: no JSON in a 0-character reply: empty');
    const failure = classifyItemFailure({ ok: false, why, workType: 'RESEARCH_FRAGMENT', touched: false, webSearchRefusing: false, searchStarved: false });
    expect(failure.providerFailure).toBe(false);
    expect(refundsFailure({ ...failure, strikes: 1, releasesSoFar: refundedReleasesSoFar({ leaseGeneration: 9, attemptNumber: 2 }) })).toBe(false);
    expect(seen).toEqual([{ phase, askAttempt: 1, result: 'empty' }, { phase, askAttempt: 2, result: 'empty' }]);
  });

  it('ordinary requests receive no metadata callback and diagnostic failures do not change answers', async () => {
    const transport: Completer = async (_c, _m, _s, _p, opts) => {
      expect(opts?.onCompletionMetadata).toBeUndefined();
      return '{"ok":true}';
    };
    expect(await ask(transport, config, model, 'controlled', undefined, { onStandingAttempt: () => { throw new Error('not used'); } })).toEqual({ ok: true });
    expect(await ask(async () => '{"ok":true}', config, model, 'controlled', undefined, { standingResearchPhase: phase, onStandingAttempt: () => { throw new Error('telemetry'); } })).toEqual({ ok: true });
  });
});

describe('standing commercial evidence', () => {
  it('replaces only fields built by the worker and leaves the submission schema intact', () => {
    const properties = {
      source_url: {}, evidence_locator: {}, evidence_excerpt: {}, retrieval_state: {},
      claim: { type: 'string' }, evidence_lane: { enum: ['demand'] }, source_date: { type: 'string' },
    };
    const items = { type: 'object', properties, required: ['claim', 'source_url', 'evidence_lane'] };
    const original = { type: 'array', items };
    const copy = structuredClone(original);
    const compact = standingExtractionSchema(original);
    expect(compact).toEqual({ type: 'array', items: {
      type: 'object', required: ['claim', 'evidence_lane', 'source', 'sentences'],
      properties: {
        claim: properties.claim, evidence_lane: properties.evidence_lane, source_date: properties.source_date,
        source: expect.objectContaining({ type: 'integer', minimum: 1 }),
        sentences: expect.objectContaining({ type: 'array', minItems: 1 }),
      },
    } });
    expect(original).toEqual(copy);
    const changed = { ...original, items: { ...items, properties: { ...properties, source: {} } } };
    expect(standingExtractionSchema(changed)).toBe(changed);
  });

  it('deduplicates only identical full text on the same origin and preserves the cited URL', () => {
    const text = 'A sentence on the page. '.repeat(20);
    const pages = [
      { url: 'https://example.org/a', text }, { url: 'https://example.org/b', text },
      { url: 'https://other.example.org/b', text }, { url: 'https://example.org/c', text: text + ' changed' },
    ];
    const numbered = pages.map(({ url }) => ({ url, sentences: [text.trim()] }));
    const display = renderNumberedSources(pages, numbered);
    expect(display.match(/identical inspected text/g)).toHaveLength(1);
    expect(display).toContain('source=2');
    expect(display).toContain('[S3.1] ' + text.trim());
    expect(display).toContain('[S4.1] ' + text.trim());
    expect(citedExcerpt({ source: 2, sentences: [1] }, numbered)).toMatchObject({ url: pages[1]!.url, excerpt: text.trim() });
    expect(citedExcerpt({ source: 2, sentences: [2] }, numbered)).toBeNull();
  });

  it('returns a confirmed verifier rate limit for cooldown but preserves transient recovery', async () => {
    const limited = vi.fn<Completer>().mockRejectedValue(new Error('cheap lane HTTP 429'));
    const fail = vi.fn();
    const options = { standingVerification: true };
    expect(await ask(limited, config, model, 'verify', fail, options)).toBeNull();
    expect(limited).toHaveBeenCalledTimes(1);
    expect(fail).toHaveBeenCalledWith(expect.stringContaining('provider availability'));
    const transient = vi.fn<Completer>().mockRejectedValueOnce(new Error('cheap lane HTTP 503')).mockResolvedValueOnce('{"ok":true}');
    expect(await ask(transient, config, model, 'verify', undefined, options)).toEqual({ ok: true });
    expect(transient).toHaveBeenCalledTimes(2);
    const ordinary = vi.fn<Completer>().mockRejectedValueOnce(new Error('cheap lane HTTP 429')).mockResolvedValueOnce('{"ok":true}');
    expect(await ask(ordinary, config, model, 'verify')).toEqual({ ok: true });
  });

  it('retains the entire request on a blank verifier retry and never invents a verdict', async () => {
    const call = vi.fn<Completer>().mockResolvedValue('');
    const prompt = 'Check claim A and claim B with their sources and required scope.';
    expect(await ask(call, config, model, prompt, undefined, { standingVerification: true })).toBeNull();
    expect(call).toHaveBeenCalledTimes(2);
    const retry = call.mock.calls[1]![3];
    expect(retry.startsWith(prompt)).toBe(true);
    expect(retry).toContain('Include every requested claim_id');
  });
});
