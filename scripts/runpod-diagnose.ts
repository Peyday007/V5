/**
 * `npx tsx scripts/runpod-diagnose.ts --recipe <key>` — why a recipe's pod never serves (§108).
 *
 * RunPod's API returns no container logs, and a pod that crash-loops (2026-11-16: gpt-oss-120b
 * on an H100, uptime never above 6 s for an hour, three times) leaves nothing to read. This starts
 * the recipe's exact image, GPU and vLLM arguments on a temporary pod, but under a shell that
 * writes vLLM's output to a file and, when vLLM exits, serves that file on the pod's port. It reads
 * the file, prints its tail, and deletes the pod. Bounded: 25 minutes, the price ceiling, and the
 * benchmark prefix the sweeper deletes if this run is cancelled. Prints no secret.
 */
import { randomBytes } from 'node:crypto';
import { BENCH_PREFIX, DEFAULT_MAX_USD_PER_HOUR, createViaGraphql, deletePod, graphql, podSpec, podUrl, recipeFor } from '../server/services/cheap/runpodRestore.ts';

const arg = (name: string): string | null => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? (process.argv[at + 1] ?? '') : null;
};
const has = (name: string): boolean => process.argv.includes(`--${name}`);
const apiKey = process.env['RUNPOD_API_KEY']?.trim() ?? '';
const ceiling = Number(process.env['RUNPOD_MAX_USD_PER_HOUR']) > 0 ? Number(process.env['RUNPOD_MAX_USD_PER_HOUR']) : DEFAULT_MAX_USD_PER_HOUR;
const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

async function main(): Promise<void> {
  if (!apiKey) throw new Error('RUNPOD_API_KEY is required');
  const recipe = recipeFor(arg('recipe'));
  const key = randomBytes(16).toString('hex');
  let made: { id: string; cost: number } | null = null;
  for (const cloud of recipe.clouds) {
    const spec = podSpec(key, undefined, cloud, recipe, `${BENCH_PREFIX}diag-${recipe.key}`) as Record<string, unknown>;
    const image = arg('image');
    if (image) spec['imageName'] = image;
    // --import-only: does vLLM import on this image and card at all (the 2026-11-16 defect), seconds not minutes.
    const entry = has('import-only') ? 'python3 -c "import vllm, torch; from vllm.engine.arg_utils import EngineArgs; print(\'IMPORT OK\', vllm.__version__, torch.__version__, torch.version.cuda)"; true' : (spec['dockerEntrypoint'] as string[]).map(quote).join(' ');
    const args = has('import-only') ? '' : (spec['dockerStartCmd'] as string[]).map(quote).join(' ');
    const script =
      `( echo "IMAGE ${image ?? recipe.image}"; nvidia-smi 2>&1 | head -15; which vllm python3 2>&1; ` +
      `${entry} ${args}; echo "EXIT=$?" ) > /tmp/vllm.log 2>&1; ` +
      'cd /tmp && (python3 -m http.server 8000 || python -m http.server 8000)';
    spec['dockerEntrypoint'] = ['bash', '-c', script];
    spec['dockerStartCmd'] = [];
    const res = await fetch('https://rest.runpod.io/v1/pods', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(spec),
      signal: AbortSignal.timeout(60_000),
    }).catch((error: unknown) => {
      // RunPod's REST host is unreachable from GitHub's runners (since 2026-11-16; runs 46409556355 and 46487362292
      // ended "fetch failed" with no pod). GraphQL answers, but it has no entrypoint override, so the log file
      // cannot be captured: the recipe runs as itself and its runtime is sampled instead.
      console.log(`REST unreachable (${error instanceof Error ? error.message : String(error)}): sampling the recipe's runtime through GraphQL`);
      return null;
    });
    if (!res) {
      if (has('import-only')) throw new Error('--import-only needs the REST host (an entrypoint override); it is unreachable');
      return await sampleViaGraphql(recipe, key, cloud);
    }
    const text = await res.text();
    if (!res.ok) {
      console.log(`REFUSED ${cloud}: HTTP ${res.status} ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
      continue;
    }
    const pod = JSON.parse(text) as { id: string; costPerHr?: number | string; adjustedCostPerHr?: number | string; gpu?: { displayName?: string } };
    const cost = Number(pod.adjustedCostPerHr ?? pod.costPerHr);
    if (!Number.isFinite(cost) || cost > ceiling + 1e-9) {
      console.log(`PRICED ${cloud} at ${cost}/h, over ${ceiling}; deleted (HTTP ${await deletePod(apiKey, pod.id)})`);
      continue;
    }
    console.log(`DIAG pod ${pod.id} on ${cloud} at $${cost}/h (${pod.gpu?.displayName ?? '?'})`);
    made = { id: pod.id, cost };
    break;
  }
  if (!made) throw new Error('no diagnostic pod could be created');
  const started = Date.now();
  try {
    while (Date.now() - started < 25 * 60_000) {
      await new Promise((resolve) => setTimeout(resolve, 30_000));
      const res = await fetch(`https://${made.id}-8000.proxy.runpod.net/vllm.log`, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
      if (res?.ok) {
        const log = await res.text();
        console.log(`LOG after ${Math.round((Date.now() - started) / 60_000)} min (${log.length} bytes), last 120 lines:`);
        for (const line of log.split('\n').slice(-120)) console.log(`| ${line.slice(0, 400)}`);
        return;
      }
    }
    console.log('NO LOG in 25 min: vLLM is still running (it did not exit) or the container never started');
  } finally {
    console.log(`DELETED ${made.id} (HTTP ${await deletePod(apiKey, made.id)}) after ~$${((made.cost * (Date.now() - started)) / 3_600_000).toFixed(2)}`);
  }
}

/**
 * The recipe as it serves, through GraphQL, sampled every 30 s for 25 minutes: uptime (a reset is a restart, i.e. a
 * crash loop), GPU memory (near 0 while weights download, rising while they load), container CPU and memory, and
 * whether vLLM answers /v1/models with the key. That separates "never started", "crash-looping", "still downloading",
 * "loading" and "serving" without the log. Deletes the pod at the end, within the price ceiling.
 */
async function sampleViaGraphql(recipe: ReturnType<typeof recipeFor>, key: string, cloud: 'SECURE' | 'COMMUNITY'): Promise<void> {
  const spec = podSpec(key, undefined, cloud, recipe, `${BENCH_PREFIX}diag-${recipe.key}`, {}) as Record<string, unknown>;
  const made = await createViaGraphql(apiKey, spec, recipe);
  if (!made.pod) throw new Error(`no diagnostic pod through GraphQL: ${made.refusals.join('; ')}`);
  const pod = made.pod as { id: string; costPerHr?: number | string; adjustedCostPerHr?: number | string };
  const cost = Number(pod.adjustedCostPerHr ?? pod.costPerHr);
  if (!Number.isFinite(cost) || cost > ceiling + 1e-9) {
    console.log(`PRICED ${cloud} at ${cost}/h, over ${ceiling}; deleted (HTTP ${await deletePod(apiKey, pod.id)})`);
    throw new Error('the only pod RunPod offered was over the ceiling');
  }
  console.log(`DIAG pod ${pod.id} on ${cloud} at $${cost}/h via GraphQL (recipe ${recipe.key}, ${recipe.model}, ${recipe.image})`);
  const started = Date.now();
  let lastUptime = -1;
  let restarts = 0;
  try {
    while (Date.now() - started < 25 * 60_000) {
      await new Promise((resolve) => setTimeout(resolve, 30_000));
      const r = await graphql(apiKey, `query { pod(input: { podId: ${JSON.stringify(pod.id)} }) { desiredStatus lastStatusChange runtime { uptimeInSeconds gpus { gpuUtilPercent memoryUtilPercent } container { cpuPercent memoryPercent } } } }`).catch((e: Error) => ({ ok: false, data: null, error: e.message }));
      const p = (r.data?.['pod'] ?? null) as { desiredStatus?: string; lastStatusChange?: string; runtime?: { uptimeInSeconds?: number; gpus?: { gpuUtilPercent?: number; memoryUtilPercent?: number }[]; container?: { cpuPercent?: number; memoryPercent?: number } } | null } | null;
      const up = Number(p?.runtime?.uptimeInSeconds ?? -1);
      if (up >= 0 && lastUptime >= 0 && up < lastUptime) restarts += 1;
      if (up >= 0) lastUptime = up;
      const models = await fetch(`${podUrl(pod.id)}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) }).then((x) => x.status).catch(() => 0);
      const g = p?.runtime?.gpus?.[0];
      console.log(`SAMPLE t=${Math.round((Date.now() - started) / 1000)}s status=${p?.desiredStatus ?? '?'} uptime=${up < 0 ? 'none' : `${up}s`} restarts=${restarts} gpuMem=${g?.memoryUtilPercent ?? '?'}% gpuUtil=${g?.gpuUtilPercent ?? '?'}% cpu=${p?.runtime?.container?.cpuPercent ?? '?'}% mem=${p?.runtime?.container?.memoryPercent ?? '?'}% /v1/models=${models}${r.ok ? '' : ` (graphql: ${r.error})`}`);
      if (models === 200) {
        console.log(`SERVING after ${Math.round((Date.now() - started) / 60_000)} min: the recipe starts and serves on this card`);
        return;
      }
    }
    console.log(`NOT SERVING in 25 min: restarts=${restarts}, last uptime ${lastUptime < 0 ? 'none (the container never started)' : `${lastUptime}s`} — read the samples: uptime resets = crash loop; uptime rising with GPU memory near 0 = still downloading weights; GPU memory rising = loading`);
  } finally {
    console.log(`DELETED ${pod.id} (HTTP ${await deletePod(apiKey, pod.id)}) after ~$${((cost * (Date.now() - started)) / 3_600_000).toFixed(2)}`);
  }
}

main().catch((error: unknown) => {
  console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
