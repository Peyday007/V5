/**
 * The engineering harness's model lane (bench/engineering/lane.ts): found the way Brain finds its pod, proven before
 * work, and bounded by a per-call deadline and a circuit breaker. Every request goes to a fake fetch; nothing here
 * reaches RunPod or a GPU.
 */
import { describe, expect, it } from 'vitest';
import { guardLane, resolveLane } from '../bench/engineering/lane.ts';

const STALE = 'https://stalepod111-8000.proxy.runpod.net';
const LIVE = 'https://livepod222-8000.proxy.runpod.net/v1';

type Handler = (url: string, init: RequestInit | undefined) => Promise<Response> | Response;

function fakeFetch(handler: Handler) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    return handler(url, init);
  }) as typeof fetch;
  return { impl, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const reply = { model: 'openai/gpt-oss-20b', choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ id: 'c1', function: { name: 'report_system', arguments: '{"purpose":"p","responsibilities":[]}' } }] } }] };

/** RunPod lists Brain's live pod under a new id; the secret's old pod is gone and its proxy answers 404. */
const world: Handler = (url) => {
  if (url === 'https://rest.runpod.io/v1/pods') return json([{ id: 'livepod222', name: 'brain-vllm', desiredStatus: 'RUNNING', costPerHr: 0.22, dockerStartCmd: ['--served-model-name', 'openai/gpt-oss-20b'] }]);
  if (url.startsWith(STALE)) return new Response('', { status: 404 });
  if (url === `${LIVE}/models`) return json({ data: [{ id: 'openai/gpt-oss-20b' }] });
  if (url === `${LIVE}/chat/completions`) return json(reply);
  return new Response('unexpected', { status: 500 });
};

const env = { RUNPOD_VLLM_URL: STALE, RUNPOD_VLLM_KEY: 'vllm-key', RUNPOD_VLLM_MODEL: 'stale/model', RUNPOD_API_KEY: 'account-key' };
const ask = [{ role: 'user', content: 'survey' }];

describe('engineering lane: where the GPU is', () => {
  it('a stale secret address (404) is replaced by the pod RunPod lists, proven on /v1/models before any work', async () => {
    const f = fakeFetch(world);
    const resolved = await resolveLane('gpu', { env, fetchImpl: f.impl });
    expect(resolved.ok).toBe(true);
    expect(resolved.source).toBe('runpod-api');
    expect(resolved.endpoint.url).toBe(LIVE);
    // The model the calls name is what the pod serves, not what the secret last recorded.
    expect(resolved.servedModel).toBe('openai/gpt-oss-20b');
    expect(resolved.endpoint.model).toBe('openai/gpt-oss-20b');

    const guard = guardLane(resolved, { callDeadlineMs: 5_000, fetchImpl: f.impl, log: () => undefined });
    const r = await guard.chat(ask, [{}], 100, 'report_system');
    expect(r.error).toBeNull();
    expect(f.calls.some((u) => u.startsWith(STALE))).toBe(false);
    const probe = f.calls.indexOf(`${LIVE}/models`);
    const work = f.calls.indexOf(`${LIVE}/chat/completions`);
    expect(probe).toBeGreaterThanOrEqual(0);
    expect(probe).toBeLessThan(work);
  });

  it('the secret is used only when discovery is unavailable, and an address that does not serve gets no work', async () => {
    const f = fakeFetch(world);
    const { RUNPOD_API_KEY: _drop, ...noKey } = env;
    const resolved = await resolveLane('gpu', { env: noKey, fetchImpl: f.impl });
    expect(resolved.source).toBe('secret');
    expect(resolved.ok).toBe(false);
    expect(resolved.reason).toMatch(/404/);
    const lines: string[] = [];
    const guard = guardLane(resolved, { callDeadlineMs: 5_000, fetchImpl: f.impl, log: (l) => lines.push(l) });
    const r = await guard.chat(ask);
    expect(r.error).toMatch(/circuit open: lane unavailable/);
    expect(f.calls.filter((u) => u.endsWith('/chat/completions'))).toHaveLength(0);
    expect(lines.join('\n')).toMatch(/ENGINEERING-LANE .*"breaker":"OPEN"/);
  });
});

describe('engineering lane: limits on every call', () => {
  it('a dead route opens the breaker after N consecutive failures and is sent nothing more', async () => {
    const f = fakeFetch((url) => (url.endsWith('/models') ? json({ data: [{ id: 'm' }] }) : new Response('<html>524</html>', { status: 524 })));
    const resolved = await resolveLane('gpu', { env: { RUNPOD_VLLM_URL: LIVE }, fetchImpl: f.impl });
    expect(resolved.ok).toBe(true);
    const lines: string[] = [];
    const guard = guardLane(resolved, { callDeadlineMs: 5_000, breakerAfter: 3, fetchImpl: f.impl, log: (l) => lines.push(l) });
    const results = [];
    for (let i = 0; i < 8; i += 1) results.push(await guard.chat(ask));
    expect(f.calls.filter((u) => u.endsWith('/chat/completions'))).toHaveLength(3);
    expect(results.slice(3).every((r) => /circuit open/.test(r.error ?? ''))).toBe(true);
    expect(guard.open).toBe(true);
    expect(guard.sent).toBe(3);
    expect(guard.skipped).toBe(5);
    expect(lines.filter((l) => l.includes('"breaker":"OPEN"'))).toHaveLength(1);
  });

  it('a route that answers 200 without the forced tool call counts as a route failure', async () => {
    const prose = { model: 'm', choices: [{ finish_reason: 'length', message: { content: 'thinking...' } }] };
    const f = fakeFetch((url) => (url.endsWith('/models') ? json({ data: [{ id: 'm' }] }) : json(prose)));
    const resolved = await resolveLane('gpu', { env: { RUNPOD_VLLM_URL: LIVE }, fetchImpl: f.impl });
    const guard = guardLane(resolved, { callDeadlineMs: 5_000, breakerAfter: 2, fetchImpl: f.impl, log: () => undefined });
    for (let i = 0; i < 4; i += 1) await guard.chat(ask, [{}], 100, 'report_system');
    expect(f.calls.filter((u) => u.endsWith('/chat/completions'))).toHaveLength(2);
    expect(guard.openReason).toMatch(/forced report_system call not returned \(finish length/);
  });

  it('a call that never answers ends at its deadline, even when the transport ignores the abort', async () => {
    const f = fakeFetch((url) => (url.endsWith('/models') ? json({ data: [{ id: 'm' }] }) : new Promise<Response>(() => undefined)));
    const resolved = await resolveLane('gpu', { env: { RUNPOD_VLLM_URL: LIVE }, fetchImpl: f.impl });
    const guard = guardLane(resolved, { callDeadlineMs: 150, fetchImpl: f.impl, log: () => undefined });
    const t0 = Date.now();
    const r = await guard.chat(ask);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(r.error).toMatch(/deadline exceeded/);
  }, 4_000);

  it('the attempts of one logical call share one deadline', async () => {
    const f = fakeFetch((url) => (url.endsWith('/models') ? json({ data: [{ id: 'm' }] }) : new Promise<Response>(() => undefined)));
    const resolved = await resolveLane('gpu', { env: { RUNPOD_VLLM_URL: LIVE }, fetchImpl: f.impl });
    const guard = guardLane(resolved, { callDeadlineMs: 60_000, breakerAfter: 10, fetchImpl: f.impl, log: () => undefined });
    const scoped = guard.scope(150);
    const t0 = Date.now();
    const first = await scoped(ask);
    const second = await scoped(ask);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(first.error).toMatch(/deadline exceeded/);
    expect(second.error).toMatch(/deadline exceeded before the call was sent/);
    expect(f.calls.filter((u) => u.endsWith('/chat/completions'))).toHaveLength(1);
  }, 4_000);
});
