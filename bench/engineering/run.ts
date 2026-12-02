/**
 * Runs the engineering incubation suite against a server-side model.
 *
 *   npx tsx bench/engineering/run.ts --lane gpu|free [--cases id,id] [--group dev|holdout|brain] [--parallel 2] [--attempts 3]
 *
 * Lanes read the repository secrets the cheap-lane workflow already uses:
 *   gpu  — RUNPOD_VLLM_URL, RUNPOD_VLLM_KEY, RUNPOD_VLLM_MODEL (the pod the standing §121 authorization runs)
 *   free — the switchboard https://northline-cheap.fly.dev/v1 with OMNIROUTE_API_KEY, route ENG_FREE_MODEL or auto/best-coding
 *
 * Prints one `ENGINEERING-RESULT <json>` line per case and an
 * `ENGINEERING-SUMMARY <json>` line, and writes them to --out.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { chatFor, type BenchEndpoint } from '../../server/services/cheap/modelBench.ts';
import { runAgent, type AgentRun } from './agent.ts';
import { ALL_CASES, materialize } from './workspace.ts';
import { summarize } from './summary.ts';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

export function endpointFor(lane: string): BenchEndpoint {
  if (lane === 'gpu') {
    const url = process.env['RUNPOD_VLLM_URL']?.trim();
    if (!url) throw new Error('RUNPOD_VLLM_URL is not set');
    const base = /\/v1\/?$/.test(url) ? url : `${url.replace(/\/+$/, '')}/v1`;
    return { label: 'gpu', url: base, key: process.env['RUNPOD_VLLM_KEY']?.trim() || null, model: process.env['RUNPOD_VLLM_MODEL']?.trim() || 'openai/gpt-oss-20b', usdPerHour: 0.22 };
  }
  if (lane === 'free') {
    const key = process.env['OMNIROUTE_API_KEY']?.trim();
    if (!key) throw new Error('OMNIROUTE_API_KEY is not set');
    return { label: 'free', url: process.env['ENG_FREE_URL']?.trim() || 'https://northline-cheap.fly.dev/v1', key, model: process.env['ENG_FREE_MODEL']?.trim() || 'auto/best-coding', usdPerHour: null };
  }
  throw new Error(`unknown lane ${lane}`);
}

async function main(): Promise<void> {
  const lane = arg('lane') ?? 'gpu';
  const endpoint = endpointFor(lane);
  if (lane === 'gpu') {
    // The pod's served model is what it says it serves, not what a secret last recorded.
    try {
      const res = await fetch(`${endpoint.url}/models`, { headers: endpoint.key ? { authorization: `Bearer ${endpoint.key}` } : {}, signal: AbortSignal.timeout(30_000) });
      const served = ((await res.json()) as { data?: { id?: string }[] }).data?.[0]?.id;
      if (served) endpoint.model = served;
    } catch (e) {
      console.log(`ENGINEERING-NOTE could not list the pod's models: ${(e as Error).message}`);
    }
  }
  const ids = arg('cases')?.split(',').filter(Boolean);
  const group = arg('group');
  const parallel = Math.max(1, Number(arg('parallel') ?? 2));
  const attempts = Math.max(1, Number(arg('attempts') ?? 3));
  const cases = ALL_CASES.filter((c) => (ids ? ids.includes(c.id) : group ? c.group === group : c.group === 'dev'));
  const chat = chatFor(endpoint, fetch, 300_000);
  console.log(`ENGINEERING-RUN lane=${lane} model=${endpoint.model} cases=${cases.length} parallel=${parallel} attempts=${attempts}`);
  const results: AgentRun[] = [];
  const queue = [...cases];
  await Promise.all(
    Array.from({ length: parallel }, async () => {
      for (let c = queue.shift(); c; c = queue.shift()) {
        const dir = materialize(c);
        try {
          const run = await runAgent(c, dir, chat, { maxAttempts: attempts, log: (l) => console.log(`[${c.id}]${l}`) });
          results.push(run);
          console.log(`ENGINEERING-RESULT ${JSON.stringify({ lane, model: endpoint.model, group: c.group, category: c.category, ...run })}`);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    }),
  );
  const summary = summarize(results, cases, { lane, model: endpoint.model, usdPerHour: endpoint.usdPerHour });
  console.log(`ENGINEERING-SUMMARY ${JSON.stringify(summary)}`);
  const out = arg('out');
  if (out) writeFileSync(out, JSON.stringify({ summary, results }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
