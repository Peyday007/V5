import { describe, expect, it } from 'vitest';
import { ask, chargedFailureDetail, classifyItemFailure, refundedReleasesSoFar, refundsFailure } from '../server/services/freeLane/worker.ts';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';

const config: LaneConfig = { url: 'http://unused.invalid', key: null, models: ['groq/openai/gpt-oss-120b'], dailyBudget: 1, timeoutMs: 1000 };
const model = config.models[0]!;
const phase = 'standing claims extraction' as const;

describe('standing completion facts (controlled transport; no provider)', () => {
  it('retains separate metadata for empty then valid, with exactly the old two attempts', async () => {
    const seen: unknown[] = []; const failures: string[] = []; let calls = 0;
    const transport: Completer = async (_c, _m, _s, _p, opts) => {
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
