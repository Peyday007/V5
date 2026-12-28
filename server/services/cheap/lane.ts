/**
 * The cheap lane: grunt work done by free models, so Claude only touches what
 * survives.
 *
 * Brain talks to one OpenAI-compatible address — OmniRoute, or anything like
 * it — which stacks free providers and switches when one runs out. What this
 * module adds on top of that switchboard is the part a switchboard cannot do:
 *
 *  1. Only closed, small tasks with a fixed answer shape are sent (`TASKS`).
 *  2. Every answer is validated; anything off-shape is a failed answer, never
 *     a guess at what the model meant.
 *  3. With two models configured, both answer and must agree; a disagreement
 *     is UNSURE, which goes to Claude like a KEEP.
 *  4. Every answer is a row, so the same input is never asked twice and each
 *     model's agreement rate is countable (`laneReading`).
 *  5. A daily budget per task, so one task cannot spend the whole free day.
 *  6. Its output is a sorting signal and never evidence: no gate, card, tier
 *     or ledger reads `cheap_results`.
 *
 * Off unless `BRAIN_CHEAP_LLM_URL` is set. With it unset nothing is sent and
 * every reader behaves exactly as before.
 */
import { createHash } from 'node:crypto';
import { getDb } from '../../db/database.ts';
import { newId, nowIso } from '../../repos/util.ts';
import { DELIVERABLE_KINDS, type DeliverableKind } from '../cash/deliverables/spec.ts';
import { concreteReportedModel } from './reportedModel.ts';
import { isRunpodSlot, routeRunpod, runpodConfig, runpodNotServing, type RunpodConfig } from './runpod.ts';

export interface LaneConfig {
  url: string;
  key: string | null;
  /** One or two model names; two means every answer is cross-checked. */
  models: string[];
  dailyBudget: number;
  timeoutMs: number;
  /** The RunPod GPU, when switched to primary: it holds slot A (`runpod.ts`). */
  runpod?: RunpodConfig | null;
  /** The free model a failed RunPod call is answered by; null when OmniRoute is not set. */
  fallbackModel?: string | null;
  /**
   * A second configured free model (`BRAIN_CHEAP_LLM_MODELS`'s second entry) that
   * is neither slot's model nor the GPU's fallback, or null. With the GPU in
   * primary mode it holds no slot; it checks a claim when both slots are answered
   * by the model that produced it (`checkingRoute` in the free lane).
   */
  alternateModel?: string | null;
}

/**
 * Read per call, so setting or removing the secret needs no restart.
 *
 * With the RunPod GPU in primary mode (`BRAIN_RUNPOD_MODE=primary`), its model
 * takes slot A and the first free model moves to slot B, so a claim found on
 * the GPU is still verified by a different model; the free model is also slot
 * A's fallback. The lane is on when either address is set.
 */
export function laneConfig(env: NodeJS.ProcessEnv = process.env): LaneConfig | null {
  const url = env['BRAIN_CHEAP_LLM_URL']?.trim() || null;
  const runpod = runpodConfig(env);
  if (!url && !runpod) return null;
  const configured = (env['BRAIN_CHEAP_LLM_MODELS'] ?? 'auto')
    .split(',')
    .map((one) => one.trim())
    .filter(Boolean)
    .slice(0, 2);
  const free = configured.length > 0 ? configured : ['auto'];
  const budget = Number(env['BRAIN_CHEAP_LLM_DAILY_BUDGET'] ?? 20000);
  const models = runpod ? [runpod.label, ...(url ? [free[0]!] : [])] : free;
  return {
    url: (url ?? runpod!.url).replace(/\/+$/, ''),
    key: (url ? env['BRAIN_CHEAP_LLM_KEY']?.trim() : runpod!.key) || null,
    models,
    dailyBudget: Number.isFinite(budget) && budget > 0 ? Math.trunc(budget) : 20000,
    timeoutMs: 30_000,
    runpod,
    fallbackModel: runpod && url ? free[0]! : null,
    alternateModel: runpod && url && free[1] && free[1] !== free[0] && !isRunpodSlot(free[1]) ? free[1] : null,
  };
}

/**
 * The model that answers a call on `slot` now, and why it is not the slot's own.
 *
 * A free slot is its own model. The GPU slot is its own model only while the
 * GPU answers (`runpodNotServing`); otherwise every call on it is answered by
 * `fallbackModel` — which is slot B's model, so the lane's two models are then
 * one. Read per call, like the pause and the breaker it reads.
 */
export function servedRoute(config: LaneConfig, slot: string, now = Date.now()): { model: string; why: string | null } {
  if (!isRunpodSlot(slot)) return { model: slot, why: null };
  const why = runpodNotServing(config.runpod, now);
  if (!why) return { model: slot, why: null };
  return { model: config.fallbackModel ?? slot, why };
}

/**
 * A slot as a reading names it: the slot alone while it answers itself, else
 * `slot → served (why)`, so a lane served by its fallback is never read as GPU work.
 */
export function routeLabel(config: LaneConfig, slot: string, now = Date.now()): string {
  const served = servedRoute(config, slot, now);
  if (!served.why) return slot;
  if (served.model === slot) return `${slot} (${served.why}; no fallback)`;
  return `${slot} → ${served.model} (${served.why})`;
}

export const SCREEN_VERDICTS = ['KEEP', 'DROP', 'UNSURE'] as const;
export type ScreenVerdict = (typeof SCREEN_VERDICTS)[number];
export const CASH_WINDOWS = ['SHORT', 'ONGOING', 'UNKNOWN'] as const;
export type CashWindow = (typeof CASH_WINDOWS)[number];

export interface ScreenOutput {
  verdict: ScreenVerdict;
  /** Whether the money is a short window (weeks) or ongoing. */
  window: CashWindow;
  tags: string[];
  reason: string;
}

export interface ScreenInput {
  title: string;
  mechanism: string | null;
  source: string | null;
  payer: string | null;
  buyingSignal: string | null;
  deadline: string | null;
  price: string | null;
}

/** A raw lead a feed pulled: a post, a rule, a forum thread. */
export interface LeadInput {
  source: string;
  title: string;
  organization: string | null;
  publishedAt: string | null;
  body: string | null;
  url: string;
}

export interface LeadOutput {
  verdict: ScreenVerdict;
  window: CashWindow;
  /** The one deliverable Brain could sell here, a service brokered to a contractor, or NONE. */
  deliverable: DeliverableKind | 'BROKERED_SERVICE' | 'NONE';
  /** What the business needs, in a few words. */
  need: string;
  /** Who would pay, in a few words, or empty when the post does not say. */
  payer: string;
  reason: string;
}

/** The closed set of tasks the lane runs. Each new one is reviewed code. */
export const TASKS = {
  SCREEN_OPENING: {
    system:
      'You sort business openings for a very small operation that wants cash fast. It sells ' +
      'digital work by email (documents, spreadsheets, data work, simple websites, research), and it ' +
      'also sells and coordinates services that independent contractors or suppliers perform for ' +
      'businesses or households (brokering, referring or subcontracting them online). The owner does ' +
      'no physical work himself. It has little money to spend up front. Answer ONLY with a JSON object.',
    prompt(input: ScreenInput): string {
      return [
        'Is this opening worth a closer look by a stronger analyst?',
        'KEEP: somebody plausibly pays, soon, for something this operation could deliver.',
        'DROP: obviously not — nobody pays, needs a licence, big capital, the owner himself would have to do physical work, or it is closed. Physical work an independent contractor would do while this operation sells and coordinates it is fine; small prices that many buyers pay repeatedly are fine.',
        'UNSURE: you cannot tell.',
        'window: SHORT if the money is a window of weeks (a deadline, an event, a new rule); ONGOING if it repeats; UNKNOWN otherwise.',
        '',
        `Title: ${input.title}`,
        `Kind: ${input.mechanism ?? 'unknown'}`,
        `Who pays: ${input.payer ?? 'unknown'}`,
        `Evidence of buying: ${input.buyingSignal ?? 'unknown'}`,
        `Price: ${input.price ?? 'unknown'}`,
        `Deadline: ${input.deadline ?? 'unknown'}`,
        `Source: ${input.source ?? 'unknown'}`,
        '',
        'Reply exactly: {"verdict":"KEEP|DROP|UNSURE","window":"SHORT|ONGOING|UNKNOWN","tags":["up to 5 short tags"],"reason":"one sentence"}',
      ].join('\n');
    },
  },
  SCREEN_LEAD: {
    system:
      'You read raw public posts for a very small online operation that wants cash fast. It sells ' +
      'finished digital work by email to businesses: documents, spreadsheets, data work, simple ' +
      'websites, small scripts, presentations, graphics. It also sells and coordinates, online, ' +
      'services that independent contractors perform for businesses or households (cleaning, ' +
      'moving, repairs, installs and the like): it brokers, refers or subcontracts the job and never ' +
      'does the physical work itself. It does no employment and no licensed work. Answer ONLY with a JSON object.',
    prompt(input: LeadInput): string {
      return [
        'Does this post show a business or household that would plausibly pay this operation, soon, for one finished piece of digital work or for a service an independent contractor would perform while this operation arranges it?',
        'KEEP: yes, there is a clear need it could deliver as a file or site, or a service job it could broker to a contractor (deliverable BROKERED_SERVICE). A business event that creates such a need within weeks also counts: a rule or deadline it must meet soon, a location about to open, a tool it relies on shutting down, a competitor closing, or an event it is rushing to prepare for. The operation wants cash fast, so a need with no near deadline is UNSURE at best.',
        'DROP: no — nothing anybody would pay for, needs a licence, the operator would have to do physical work himself, a full-time hire only, or spam. A small job is not a reason to drop.',
        'UNSURE: you cannot tell.',
        'window: SHORT if there is a deadline, a new rule or an event within weeks; ONGOING if the need repeats; UNKNOWN otherwise.',
        `deliverable: one of ${[...DELIVERABLE_KINDS, 'BROKERED_SERVICE', 'NONE'].join(', ')}.`,
        '',
        `Source: ${input.source}`,
        `Title: ${input.title}`,
        `Organization: ${input.organization ?? 'unknown'}`,
        `Published: ${input.publishedAt ?? 'unknown'}`,
        `Text: ${(input.body ?? '').slice(0, 1500)}`,
        '',
        'Reply exactly: {"verdict":"KEEP|DROP|UNSURE","window":"SHORT|ONGOING|UNKNOWN","deliverable":"KIND","need":"a few words","payer":"a few words or empty","reason":"one sentence"}',
      ].join('\n');
    },
  },
} as const;
export type TaskKind = keyof typeof TASKS;

/** Validate one answer. Anything off-shape is refused, never repaired. */
export function parseScreen(text: string): ScreenOutput | null {
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) return null;
  let value: unknown;
  try {
    value = JSON.parse(match[0]);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const allowed = new Set(['verdict', 'window', 'tags', 'reason']);
  if (Object.keys(record).some((key) => !allowed.has(key))) return null;
  const verdict = record['verdict'];
  const window = record['window'] ?? 'UNKNOWN';
  if (typeof verdict !== 'string' || !(SCREEN_VERDICTS as readonly string[]).includes(verdict)) return null;
  if (typeof window !== 'string' || !(CASH_WINDOWS as readonly string[]).includes(window)) return null;
  const tags = Array.isArray(record['tags'])
    ? record['tags'].filter((tag): tag is string => typeof tag === 'string').map((tag) => tag.slice(0, 40)).slice(0, 5)
    : [];
  const reason = typeof record['reason'] === 'string' ? record['reason'].slice(0, 300) : '';
  return { verdict: verdict as ScreenVerdict, window: window as CashWindow, tags, reason };
}

/** Validate one lead answer. Anything off-shape is refused, never repaired. */
export function parseLead(text: string): LeadOutput | null {
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) return null;
  let value: unknown;
  try {
    value = JSON.parse(match[0]);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const allowed = new Set(['verdict', 'window', 'deliverable', 'need', 'payer', 'reason']);
  if (Object.keys(record).some((key) => !allowed.has(key))) return null;
  const verdict = record['verdict'];
  const window = record['window'] ?? 'UNKNOWN';
  const deliverable = record['deliverable'] ?? 'NONE';
  if (typeof verdict !== 'string' || !(SCREEN_VERDICTS as readonly string[]).includes(verdict)) return null;
  if (typeof window !== 'string' || !(CASH_WINDOWS as readonly string[]).includes(window)) return null;
  if (typeof deliverable !== 'string' || ![...DELIVERABLE_KINDS, 'BROKERED_SERVICE', 'NONE'].includes(deliverable)) return null;
  const words = (key: string, max: number) =>
    typeof record[key] === 'string' ? (record[key] as string).trim().slice(0, max) : '';
  return {
    verdict: verdict as ScreenVerdict,
    window: window as CashWindow,
    deliverable: deliverable as DeliverableKind | 'BROKERED_SERVICE' | 'NONE',
    need: words('need', 160),
    payer: words('payer', 120),
    reason: words('reason', 300),
  };
}

/**
 * Two lead answers into one. A KEEP needs both models to keep it and to agree
 * on the deliverable; anything else that is not a shared DROP is UNSURE.
 */
export function combineLeads(answers: (LeadOutput | null)[]): LeadOutput | null {
  const good = answers.filter((one): one is LeadOutput => one !== null);
  if (good.length === 0) return null;
  if (good.length === 1) return good[0]!;
  const [a, b] = good as [LeadOutput, LeadOutput];
  if (a.verdict === b.verdict && (a.verdict !== 'KEEP' || a.deliverable === b.deliverable)) {
    return { ...a, window: a.window === b.window ? a.window : 'UNKNOWN' };
  }
  return { ...a, verdict: 'UNSURE', window: 'UNKNOWN', reason: 'The two models disagreed.' };
}

/** Two answers into one: agreement keeps the verdict, disagreement is UNSURE. */
export function combine(answers: (ScreenOutput | null)[]): ScreenOutput | null {
  const good = answers.filter((one): one is ScreenOutput => one !== null);
  if (good.length === 0) return null;
  if (good.length === 1) return good[0]!;
  const [a, b] = good as [ScreenOutput, ScreenOutput];
  if (a.verdict === b.verdict) {
    return {
      verdict: a.verdict,
      window: a.window === b.window ? a.window : 'UNKNOWN',
      tags: [...new Set([...a.tags, ...b.tags])].slice(0, 5),
      reason: a.reason,
    };
  }
  return { verdict: 'UNSURE', window: 'UNKNOWN', tags: a.tags, reason: 'The two models disagreed.' };
}

export function inputHash(kind: TaskKind, input: unknown): string {
  return createHash('sha256').update(`${kind}\n${JSON.stringify(input)}`).digest('hex');
}

/** The HTTP call. Injected in tests; nothing else in the lane touches the network. */
export interface CompletionMetadata {
  maxTokens: number;
  finishReason?: 'stop' | 'length' | 'content_filter' | 'tool_calls' | 'function_call';
  completionTokens?: number;
  wireResponseFormat?: 'plain' | 'json_object';
}

export type Completer = (
  config: LaneConfig,
  model: string,
  system: string,
  prompt: string,
  /**
   * `json`: ask for a JSON object (`response_format`); a provider that refuses the field is asked once without it.
   * `strictJson`: do not repeat a rejected JSON request without its response format.
   * `onServed`: reports the route that answered, including the GPU slot fallback.
   * `onReportedModels`: reports candidate model IDs, including conflicting observations.
   * `onCompletionMetadata`: numeric budget and allowlisted finish metadata from an OpenAI-compatible response.
   */
  options?: { maxTokens?: number; json?: boolean; strictJson?: boolean; onServed?: (model: string) => void; onReportedModels?: (models: string[]) => void; onCompletionMetadata?: (metadata: CompletionMetadata) => void },
) => Promise<string>;

export const httpCompleter: Completer = async (config, model, system, prompt, options) => {
  if (config.runpod && isRunpodSlot(model)) {
    return routeRunpod(config, system, prompt, { ...options, maxTokens: options?.maxTokens ?? 2000 }, (backup) =>
      openAiCompleter({ ...config, runpod: null }, backup, system, prompt, options),
    );
  }
  return openAiCompleter(config, model, system, prompt, options);
};

/**
 * The answer budget a request can carry and still fit the smallest free window.
 *
 * A provider on a token-per-minute free tier counts a request as its prompt
 * *plus* `max_tokens`, and refuses one larger than the whole minute outright.
 * Production, 2026-11-06 03:02Z: Groq's gpt-oss-120b (TPM 8 000) answered
 * every free-lane research call 413 "Request too large … Requested 8027",
 * because each asked for `max_tokens: 8000` on top of its prompt — so the one
 * free provider still answering (Cerebras's day was spent, NVIDIA cooling down)
 * could take none of Brain's research. When the prompt leaves room for a
 * useful answer inside the window, the budget is shrunk to fit; a prompt too
 * long for that keeps the budget it asked for, and the combo's larger windows
 * take it as before. Tokens are estimated at three characters each, which
 * overcounts English and so errs toward fitting.
 */
export const FREE_WINDOW_TOKENS = 8_000;
export const MIN_ANSWER_TOKENS = 1_500;

export function fitMaxTokens(system: string, prompt: string, requested: number, windowTokens = FREE_WINDOW_TOKENS): number {
  const promptTokens = Math.ceil((system.length + prompt.length) / 3) + 64;
  const room = windowTokens - promptTokens;
  if (promptTokens + requested <= windowTokens) return requested;
  if (room < MIN_ANSWER_TOKENS) return requested;
  return room;
}

function windowTokens(): number {
  const raw = Number(process.env['BRAIN_CHEAP_LLM_WINDOW_TOKENS'] ?? '');
  return Number.isFinite(raw) && raw >= 2_000 ? raw : FREE_WINDOW_TOKENS;
}

/** The plain OpenAI-compatible call to OmniRoute (or anything like it). */
const openAiCompleter: Completer = async (config, model, system, prompt, options) => {
  const started = Date.now();
  const maxTokens = fitMaxTokens(system, prompt, options?.maxTokens ?? 2000, windowTokens());
  const request = (json: boolean) => fetch(`${config.url}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(config.key ? { authorization: `Bearer ${config.key}` } : {}),
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      // Reasoning models (gpt-oss) spend tokens thinking before they answer;
      // a small budget left them with no answer at all. Low effort, more room.
      max_tokens: maxTokens,
      reasoning_effort: 'low',
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(Math.max(1, config.timeoutMs - (Date.now() - started))),
  });
  let requestsJson = !!options?.json;
  let response = await request(requestsJson);
  // Not every model behind an OpenAI-compatible router takes `response_format`; one that refuses it is asked plainly.
  if (options?.json && !options.strictJson && (response.status === 400 || response.status === 422)) {
    await response.body?.cancel().catch(() => undefined);
    requestsJson = false;
    response = await request(requestsJson);
  }
  if (!response.ok) throw new Error(`cheap lane HTTP ${response.status}`);
  const body = (await response.json()) as {
    model?: unknown;
    choices?: { message?: { content?: string }; finish_reason?: unknown }[];
    usage?: { completion_tokens?: unknown };
  };
  options?.onServed?.(model);
  if (options?.onReportedModels) {
    const header = concreteReportedModel(response.headers.get('x-omniroute-model'));
    // The response body can echo the route alias. Keep distinct observations so an overlap is never hidden by a conflict.
    const bodyModel = body.model === model ? undefined : concreteReportedModel(body.model);
    const reported = [...new Set([header, bodyModel].filter((name) => name !== undefined))];
    if (reported.length) options.onReportedModels(reported);
  }
  if (options?.onCompletionMetadata) {
    const finishReason = body.choices?.[0]?.finish_reason;
    const completionTokens = body.usage?.completion_tokens;
    const metadata: CompletionMetadata = { maxTokens, wireResponseFormat: requestsJson ? 'json_object' : 'plain' };
    if (finishReason === 'stop' || finishReason === 'length' || finishReason === 'content_filter' ||
        finishReason === 'tool_calls' || finishReason === 'function_call') metadata.finishReason = finishReason;
    if (typeof completionTokens === 'number' && Number.isSafeInteger(completionTokens) && completionTokens >= 0) {
      metadata.completionTokens = completionTokens;
    }
    options.onCompletionMetadata(metadata);
  }
  return body.choices?.[0]?.message?.content ?? '';
};

interface ResultRow {
  model: string;
  ok: number;
  output: string | null;
}

async function usedToday(kind: TaskKind, now: Date): Promise<number> {
  const day = now.toISOString().slice(0, 10);
  const row = await getDb().get<{ n: number | string }>(
    'SELECT COUNT(*) AS n FROM cheap_results WHERE kind = ? AND created_at >= ?',
    [kind, `${day}T00:00:00.000Z`],
  );
  return Number(row?.n ?? 0);
}

/** How each model has answered this task recently: the lane's own feedback. */
export const HEALTH_WINDOW_MS = 15 * 60_000;
/** A model failing this often, on enough answers, is skipped until it ages out of the window. */
export const DOWN_FAILURE_RATE = 0.8;
export const DOWN_MIN_SAMPLE = 10;

export interface ModelHealth {
  total: number;
  failed: number;
}

export async function modelHealth(kind: TaskKind, now: Date = new Date()): Promise<Map<string, ModelHealth>> {
  const since = new Date(now.getTime() - HEALTH_WINDOW_MS).toISOString();
  const rows = await getDb().all<{ model: string; total: number | string; failed: number | string }>(
    `SELECT model, COUNT(*) AS total, SUM(CASE WHEN ok = 1 THEN 0 ELSE 1 END) AS failed
       FROM cheap_results WHERE kind = ? AND created_at >= ? GROUP BY model`,
    [kind, since],
  );
  return new Map(rows.map((row) => [row.model, { total: Number(row.total), failed: Number(row.failed ?? 0) }]));
}

export function isDown(health: ModelHealth | undefined): boolean {
  return !!health && health.total >= DOWN_MIN_SAMPLE && health.failed / health.total >= DOWN_FAILURE_RATE;
}

/**
 * Run one closed task on one input, cached and budgeted per kind. Null when
 * the lane is off, the budget is spent, or no model gave a valid answer — and
 * null means "no signal", never a refusal.
 */
async function runTask<I, O>(
  kind: TaskKind,
  subjectId: string,
  input: I,
  prompt: (input: I) => string,
  parse: (text: string) => O | null,
  merge: (answers: (O | null)[]) => O | null,
  options: LaneOptions,
): Promise<O | null> {
  const config = options.config === undefined ? laneConfig() : options.config;
  if (!config) return null;
  const hash = inputHash(kind, input);
  const db = getDb();
  const cached = await db.all<ResultRow>(
    'SELECT model, ok, output FROM cheap_results WHERE kind = ? AND input_hash = ?',
    [kind, hash],
  );
  const answers: (O | null)[] = [];
  const now = options.now ?? new Date();
  const health = options.health ?? (await modelHealth(kind, now));
  for (const model of config.models) {
    const hit = cached.find((row) => row.model === model);
    if (hit) {
      answers.push(hit.ok && hit.output ? parse(hit.output) : null);
      continue;
    }
    // A model that keeps failing is skipped, not asked: no answer, no spent call.
    if (isDown(health.get(model))) continue;
    if ((await usedToday(kind, now)) >= config.dailyBudget) return merge(answers);
    let text = '';
    let error: string | null = null;
    try {
      text = await (options.completer ?? httpCompleter)(config, model, TASKS[kind].system, prompt(input));
    } catch (caught) {
      error = caught instanceof Error ? caught.message.slice(0, 300) : 'failed';
    }
    const parsed = error ? null : parse(text);
    await db.run(
      `INSERT INTO cheap_results (id, kind, input_hash, subject_id, model, ok, output, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (kind, input_hash, model) DO NOTHING`,
      [
        newId('chp'),
        kind,
        hash,
        subjectId,
        model,
        parsed ? 1 : 0,
        parsed ? JSON.stringify(parsed) : null,
        error ?? (parsed ? null : `off-shape answer: ${text.slice(0, 200)}`),
        nowIso(),
      ],
    );
    answers.push(parsed);
  }
  return merge(answers);
}

/** Screen one opening. Null means "no signal", never DROP. */
export interface LaneOptions {
  config?: LaneConfig | null;
  completer?: Completer;
  now?: Date;
  health?: Map<string, ModelHealth>;
}

export async function screenOpening(
  subjectId: string,
  input: ScreenInput,
  options: LaneOptions = {},
): Promise<ScreenOutput | null> {
  return runTask('SCREEN_OPENING', subjectId, input, (one) => TASKS.SCREEN_OPENING.prompt(one), parseScreen, combine, options);
}

/** Screen one raw lead a feed pulled. Null means "no signal", never DROP. */
export async function screenLead(
  subjectId: string,
  input: LeadInput,
  options: LaneOptions = {},
): Promise<LeadOutput | null> {
  return runTask('SCREEN_LEAD', subjectId, input, (one) => TASKS.SCREEN_LEAD.prompt(one), parseLead, combineLeads, options);
}


/** The latest screen of each subject, for a reader ordering work. */
export async function latestScreens(subjectIds: string[]): Promise<Map<string, ScreenOutput>> {
  const out = new Map<string, ScreenOutput>();
  if (subjectIds.length === 0) return out;
  const rows = await getDb().all<{ subject_id: string; model: string; ok: number; output: string | null }>(
    `SELECT subject_id, model, ok, output FROM cheap_results
      WHERE kind = 'SCREEN_OPENING' AND subject_id IN (${subjectIds.map(() => '?').join(',')})
      ORDER BY created_at DESC`,
    subjectIds,
  );
  const bySubject = new Map<string, (ScreenOutput | null)[]>();
  const seen = new Set<string>();
  for (const row of rows) {
    const key = `${row.subject_id}\n${row.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    bySubject.set(row.subject_id, [
      ...(bySubject.get(row.subject_id) ?? []),
      row.ok && row.output ? parseScreen(row.output) : null,
    ]);
  }
  for (const [subject, answers] of bySubject) {
    const combined = combine(answers);
    if (combined) out.set(subject, combined);
  }
  return out;
}

/** What the lane did today, and how often its models agreed: the scoreboard's input. */
export async function laneReading(now: Date = new Date()): Promise<{
  enabled: boolean;
  today: number;
  budget: number | null;
  verdicts: Record<ScreenVerdict, number>;
  failed: number;
}> {
  const config = laneConfig();
  const day = now.toISOString().slice(0, 10);
  const rows = await getDb().all<{ ok: number; output: string | null }>(
    "SELECT ok, output FROM cheap_results WHERE kind = 'SCREEN_OPENING' AND created_at >= ?",
    [`${day}T00:00:00.000Z`],
  );
  const verdicts: Record<ScreenVerdict, number> = { KEEP: 0, DROP: 0, UNSURE: 0 };
  let failed = 0;
  for (const row of rows) {
    const parsed = row.ok && row.output ? parseScreen(row.output) : null;
    if (parsed) verdicts[parsed.verdict] += 1;
    else failed += 1;
  }
  return { enabled: config !== null, today: rows.length, budget: config?.dailyBudget ?? null, verdicts, failed };
}
