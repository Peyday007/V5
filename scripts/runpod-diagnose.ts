/**
 * `npx tsx scripts/runpod-diagnose.ts --recipe <key> [--minutes 40]` — why a recipe's pod does not serve, and how long
 * it takes when it does (§108).
 *
 * RunPod retired REST API v1 on 2026-11-15 (`rest.runpod.io` no longer resolves), and the old version of this script
 * created its pod only there, so it failed with "fetch failed" before creating anything (run 46409556355). It also
 * served vLLM's log only once vLLM exited, so a pod still downloading weights — the shape of every cheap card that
 * "never served" (A5000 40 min on 2026-11-12, A40 30 min on 2026-11-30) — printed nothing.
 *
 * Now: the recipe's real pod is created by `createPod` (REST, falling back to GraphQL — the path the bench and the
 * supervisor use), and every minute this reads the pod's own container and system log through REST API v2
 * (`GET https://api.runpod.io/v2/pods/{id}/logs`, server-sent events) and probes vLLM's `/v1/models`. It prints each
 * new log line with its minute, the minute vLLM first answered, and the cost; then deletes the pod. Bounded by
 * `--minutes` (default 40), the price ceiling, and the benchmark prefix the sweeper deletes if this run is cancelled.
 * Prints no secret.
 */
import { randomBytes } from 'node:crypto';
import { BENCH_PREFIX, DEFAULT_MAX_USD_PER_HOUR, createPod, deletePod, recipeFor } from '../server/services/cheap/runpodRestore.ts';

const arg = (name: string): string | null => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? (process.argv[at + 1] ?? '') : null;
};
const apiKey = process.env['RUNPOD_API_KEY']?.trim() ?? '';
const ceiling = Number(process.env['RUNPOD_MAX_USD_PER_HOUR']) > 0 ? Number(process.env['RUNPOD_MAX_USD_PER_HOUR']) : DEFAULT_MAX_USD_PER_HOUR;
const V2 = 'https://api.runpod.io/v2';

/** The pod's last log lines from one source, read from the v2 SSE stream for a few seconds. */
export async function podLogTail(podId: string, source: 'container' | 'system', tail = 200): Promise<Array<{ ts: string; line: string }>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  const out: Array<{ ts: string; line: string }> = [];
  try {
    const res = await fetch(`${V2}/pods/${encodeURIComponent(podId)}/logs?source=${source}&tail=${tail}`, {
      headers: { authorization: `Bearer ${apiKey}`, accept: 'text/event-stream' },
      signal: controller.signal,
    });
    if (!res.ok || !res.body) return [{ ts: '', line: `(logs HTTP ${res.status})` }];
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let at: number;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const raw = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (!raw.startsWith('data:')) continue;
        try {
          const ev = JSON.parse(raw.slice(5).trim()) as { ts?: string; line?: string };
          out.push({ ts: ev.ts ?? '', line: ev.line ?? '' });
        } catch {
          out.push({ ts: '', line: raw.slice(5).trim() });
        }
      }
    }
  } catch {
    // The stream is held open by design; the abort ends the read.
  } finally {
    clearTimeout(timer);
  }
  return out;
}

async function main(): Promise<void> {
  if (!apiKey) throw new Error('RUNPOD_API_KEY is required');
  const recipe = recipeFor(arg('recipe'));
  const minutes = Math.min(60, Math.max(5, Number(arg('minutes') ?? 40) || 40));
  const vllmKey = randomBytes(16).toString('hex');
  const made = await createPod({ apiKey, vllmKey, recipe, name: `${BENCH_PREFIX}diag-${recipe.key}`, maxUsdPerHour: ceiling });
  for (const line of made.log) console.log(line);
  const started = Date.now();
  const seen = new Set<string>();
  let readyAt: number | null = null;
  try {
    while (Date.now() - started < minutes * 60_000) {
      await new Promise((resolve) => setTimeout(resolve, 60_000));
      const minute = Math.round((Date.now() - started) / 60_000);
      for (const source of ['system', 'container'] as const) {
        for (const { ts, line } of await podLogTail(made.podId, source)) {
          const key = `${source}|${ts}|${line}`;
          if (seen.has(key)) continue;
          seen.add(key);
          console.log(`[${minute}m ${source}] ${line.slice(0, 300)}`);
        }
      }
      const models = await fetch(`${made.url}/models`, { headers: { authorization: `Bearer ${vllmKey}` }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (models?.ok) {
        readyAt = Date.now();
        console.log(`READY after ${minute} min: vLLM answered /v1/models`);
        break;
      }
      console.log(`[${minute}m] not ready (${models ? `HTTP ${models.status}` : 'no answer'})`);
    }
    if (readyAt === null) console.log(`NOT READY after ${minutes} min — the log lines above say where it stopped`);
  } finally {
    const hours = (Date.now() - started) / 3_600_000;
    console.log(`DELETED ${made.podId} (HTTP ${await deletePod(apiKey, made.podId)}) after ~$${((made.costPerHr ?? 0) * hours).toFixed(2)} at $${made.costPerHr}/h`);
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
