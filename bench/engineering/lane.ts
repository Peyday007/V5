/**
 * A server-side model lane for the engineering harness: where its endpoint is, proof that it answers, and the limits
 * every call through it keeps.
 *
 * Where (`resolveLane`). The GPU lane is found the way Brain finds its own pod — `findPod`, the server's RunPod
 * discovery (`server/services/cheap/runpodRestore.ts`), with RUNPOD_API_KEY — and the RUNPOD_VLLM_URL secret is used
 * only when discovery is unavailable (no key, RunPod unreachable, no live Brain pod listed). Brain's supervisor
 * recreates and migrates its pod under the standing authorization, so a recorded address goes stale: the engineering
 * incubation's first GPU run (46852838521, 2026-12-02 09:37Z) sent every call to the secret's dead pod and got
 * HTTP 404 on all of them. Either way the endpoint must answer `/v1/models` before any work is sent, and what it serves
 * there is the model the calls name; the source and the served model are printed with every call line.
 *
 * Limits (`guardLane`). Every call has an end-to-end deadline (the request is aborted, and the call returns even if
 * the transport ignores the abort), and a circuit breaker stops sending to the lane for the rest of the run after
 * `breakerAfter` consecutive route failures — an HTTP or transport error, a deadline, or a forced tool call the route
 * did not return — and says so once. Without it, the survey's four GPU runs (46966435518, 46967860553, 46968520087,
 * 46969639904) spent 44 system calls, 2 attempts each and 52–209 s per system, on a route that returned no usable
 * report to any of them.
 */
import { chatFor, type BenchEndpoint, type ChatFn, type ChatResult } from '../../server/services/cheap/modelBench.ts';
import { normalizeRunpodUrl, type Fetch } from '../../server/services/cheap/runpod.ts';
import { findPod } from '../../server/services/cheap/runpodRestore.ts';

/** Where a lane's address came from: RunPod's own pod list, the deployment secret, or the free route's configuration. */
export type EndpointSource = 'runpod-api' | 'secret' | 'config';

export interface ResolvedLane {
  lane: string;
  endpoint: BenchEndpoint;
  source: EndpointSource;
  /** What the endpoint said it serves on `/v1/models`; null when the probe did not answer. */
  servedModel: string | null;
  /** False when the lane must not be sent work; `reason` says why. */
  ok: boolean;
  reason: string | null;
  notes: string[];
}

/** The lane's configuration from the environment. The GPU address may be empty when discovery can find the pod. */
export function endpointFor(lane: string, env: NodeJS.ProcessEnv = process.env): BenchEndpoint {
  if (lane === 'gpu') {
    const url = env['RUNPOD_VLLM_URL']?.trim() ?? '';
    if (!url && !env['RUNPOD_API_KEY']?.trim()) throw new Error('neither RUNPOD_VLLM_URL nor RUNPOD_API_KEY is set');
    return { label: 'gpu', url: url ? normalizeRunpodUrl(url) : '', key: env['RUNPOD_VLLM_KEY']?.trim() || null, model: env['RUNPOD_VLLM_MODEL']?.trim() || 'openai/gpt-oss-20b', usdPerHour: 0.22 };
  }
  if (lane === 'free') {
    const key = env['OMNIROUTE_API_KEY']?.trim();
    if (!key) throw new Error('OMNIROUTE_API_KEY is not set');
    return { label: 'free', url: env['ENG_FREE_URL']?.trim() || 'https://northline-cheap.fly.dev/v1', key, model: env['ENG_FREE_MODEL']?.trim() || 'auto/best-coding', usdPerHour: null };
  }
  throw new Error(`unknown lane ${lane}`);
}

/** One cheap `/v1/models` read: the first model the endpoint serves, or why it did not answer. */
export async function probeModels(endpoint: BenchEndpoint, fetchImpl: Fetch, timeoutMs: number): Promise<{ ok: boolean; model: string | null; detail: string }> {
  try {
    const res = await fetchImpl(`${endpoint.url.replace(/\/+$/, '')}/models`, { headers: endpoint.key ? { authorization: `Bearer ${endpoint.key}` } : {}, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, model: null, detail: `/models HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { data?: { id?: unknown }[] } | null;
    const model = body?.data?.map((m) => m.id).find((id): id is string => typeof id === 'string' && id.length > 0) ?? null;
    return model ? { ok: true, model, detail: `/models serves ${model}` } : { ok: false, model: null, detail: '/models answered with no model' };
  } catch (e) {
    return { ok: false, model: null, detail: `/models ${(e as Error).message.slice(0, 160)}` };
  }
}

/**
 * Where the lane is and whether it answers. Never creates, starts or stops a pod. The free route is probed too, but
 * only advisorily: it is a router whose alias (`auto/best-coding`) is not a listed model, so its probe neither renames
 * the model nor closes the lane.
 */
export async function resolveLane(lane: string, opts: { env?: NodeJS.ProcessEnv; fetchImpl?: Fetch; probeTimeoutMs?: number } = {}): Promise<ResolvedLane> {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const probeMs = opts.probeTimeoutMs ?? 20_000;
  const endpoint = endpointFor(lane, env);
  const notes: string[] = [];
  if (lane !== 'gpu') {
    const probe = await probeModels(endpoint, fetchImpl, probeMs);
    notes.push(`probe: ${probe.detail}`);
    return { lane, endpoint, source: 'config', servedModel: probe.model, ok: true, reason: null, notes };
  }
  let source: EndpointSource = 'secret';
  const apiKey = env['RUNPOD_API_KEY']?.trim();
  if (!apiKey) notes.push('discovery unavailable: RUNPOD_API_KEY is not set; the secret address is used');
  else {
    try {
      const pod = await findPod({ apiKey, oldUrl: endpoint.url || null, fetchImpl });
      if (pod) {
        if (endpoint.url && endpoint.url !== pod.url) notes.push(`the secret's address ${endpoint.url} is not Brain's live pod`);
        endpoint.url = pod.url;
        if (pod.costPerHr !== null) endpoint.usdPerHour = pod.costPerHr;
        source = 'runpod-api';
        notes.push(...pod.log);
      } else notes.push('discovery unavailable: RunPod lists no live Brain pod; the secret address is used');
    } catch (e) {
      notes.push(`discovery unavailable: ${(e as Error).message.slice(0, 160)}; the secret address is used`);
    }
  }
  if (!endpoint.url) return { lane, endpoint, source, servedModel: null, ok: false, reason: 'no address: discovery found no pod and RUNPOD_VLLM_URL is not set', notes };
  const probe = await probeModels(endpoint, fetchImpl, probeMs);
  notes.push(`probe ${endpoint.url}: ${probe.detail}`);
  if (!probe.ok) return { lane, endpoint, source, servedModel: null, ok: false, reason: `the ${source} address does not serve: ${probe.detail}`, notes };
  // The pod's served model is what it says it serves, not what a secret last recorded.
  endpoint.model = probe.model!;
  return { lane, endpoint, source, servedModel: probe.model, ok: true, reason: null, notes };
}

/** What a call line records about the lane it went through. */
export function laneFields(r: ResolvedLane): { lane: string; endpointSource: EndpointSource; servedModel: string | null } {
  return { lane: r.lane, endpointSource: r.source, servedModel: r.servedModel };
}

export interface LaneGuard {
  /** One call, with its own end-to-end deadline. */
  chat: ChatFn;
  /** A ChatFn whose calls share one deadline from now: a logical call made of several attempts. */
  scope(deadlineMs: number): ChatFn;
  readonly open: boolean;
  readonly openReason: string | null;
  /** Requests actually sent, and calls refused because the breaker was open. */
  readonly sent: number;
  readonly skipped: number;
}

/** Why a returned call is a failure of the route, or null. A forced tool call the route did not return is one. */
export function routeFailure(result: ChatResult, toolChoice?: string): string | null {
  if (result.error) return result.error;
  if (toolChoice && !result.toolCalls.some((c) => c.name === toolChoice && c.args)) {
    return `forced ${toolChoice} call not returned (finish ${result.finishReason ?? 'unknown'}, ${result.content.length} chars of prose)`;
  }
  return null;
}

const failed = (error: string, ms = 0): ChatResult => ({ content: '', toolCalls: [], ms, completionTokens: 0, error });

export function guardLane(
  resolved: Pick<ResolvedLane, 'lane' | 'endpoint' | 'ok' | 'reason'>,
  opts: { callDeadlineMs: number; breakerAfter?: number; fetchImpl?: Fetch; log?: (line: string) => void; now?: () => number },
): LaneGuard {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const breakerAfter = Math.max(1, opts.breakerAfter ?? 3);
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((line: string) => console.log(line));
  const state = { consecutive: 0, open: !resolved.ok, openReason: resolved.ok ? null : `lane unavailable: ${resolved.reason}`, sent: 0, skipped: 0 };
  if (state.open) log(`ENGINEERING-LANE ${JSON.stringify({ lane: resolved.lane, breaker: 'OPEN', reason: state.openReason, note: 'no call is sent to this lane in this run' })}`);

  // A deadline is passed once its own timer has fired, whatever the clock says: a timer may fire a
  // millisecond before Date.now() reaches the instant it was set for (CI, 2026-12-05: a scope's second
  // call saw 1 ms "remaining" after the first call's deadline had already fired, and sent a call).
  type Deadline = { at: number; passed: boolean };
  async function call(deadline: Deadline, messages: Parameters<ChatFn>[0], tools?: unknown[], maxTokens?: number, toolChoice?: string): Promise<ChatResult> {
    if (state.open) {
      state.skipped += 1;
      return failed(`lane ${resolved.lane} circuit open: ${state.openReason}`);
    }
    const started = now();
    const remaining = deadline.at - started;
    let result: ChatResult;
    if (deadline.passed || remaining <= 0) result = failed('deadline exceeded before the call was sent');
    else {
      state.sent += 1;
      const ctrl = new AbortController();
      const message = `deadline exceeded: no answer within ${Math.round(remaining / 1000)} s`;
      const timer = setTimeout(() => ctrl.abort(new Error(message)), remaining);
      const bounded: Fetch = (input, init) => fetchImpl(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, ctrl.signal]) : ctrl.signal });
      const expired = new Promise<ChatResult>((resolve) => ctrl.signal.addEventListener('abort', () => { deadline.passed = true; resolve(failed(message, now() - started)); }, { once: true }));
      try {
        result = await Promise.race([chatFor(resolved.endpoint, bounded, remaining)(messages, tools, maxTokens, toolChoice), expired]);
      } finally {
        clearTimeout(timer);
      }
    }
    const failure = routeFailure(result, toolChoice);
    if (!failure) state.consecutive = 0;
    else if (++state.consecutive >= breakerAfter && !state.open) {
      state.open = true;
      state.openReason = `${state.consecutive} consecutive route failures; last: ${failure.slice(0, 200)}`;
      log(`ENGINEERING-LANE ${JSON.stringify({ lane: resolved.lane, breaker: 'OPEN', reason: state.openReason, note: 'no further call is sent to this lane in this run' })}`);
    }
    return result;
  }

  return {
    chat: (messages, tools, maxTokens, toolChoice) => call({ at: now() + opts.callDeadlineMs, passed: false }, messages, tools, maxTokens, toolChoice),
    scope(deadlineMs) {
      const deadline: Deadline = { at: now() + deadlineMs, passed: false };
      return (messages, tools, maxTokens, toolChoice) => call(deadline, messages, tools, maxTokens, toolChoice);
    },
    get open() { return state.open; },
    get openReason() { return state.openReason; },
    get sent() { return state.sent; },
    get skipped() { return state.skipped; },
  };
}
