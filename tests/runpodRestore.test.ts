import { describe, expect, it } from 'vitest';
import { POD_GPUS, POD_NAME, ensurePod, podSpec } from '../server/services/cheap/runpodRestore.ts';

type Call = { method: string; url: string; body?: Record<string, unknown> };

function runpod(pods: unknown[], createdCost: number[]) {
  const calls: Call[] = [];
  let made = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    // RunPod's GPU price list (GraphQL) unread here: creation keeps the recipe's order.
    if (String(url).includes('graphql')) return new Response(JSON.stringify({ errors: [{ message: 'not in this test' }] }), { status: 200 });
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === 'GET') return new Response(JSON.stringify(pods), { status: 200 });
    if (method === 'POST') {
      const cost = createdCost[made++];
      if (cost === undefined) return new Response('{"error":"no GPUs available"}', { status: 500 });
      return new Response(JSON.stringify({ id: `new${made}`, desiredStatus: 'RUNNING', costPerHr: cost }), { status: 201 });
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe('GPU pod recovery', () => {
  it('uses the pod the old address names, and creates nothing', async () => {
    const { calls, fetchImpl } = runpod([{ id: 'abc123', desiredStatus: 'EXITED', costPerHr: 0.24 }], []);
    const pod = await ensurePod({ apiKey: 'k', vllmKey: 'v', oldUrl: 'https://abc123-8000.proxy.runpod.net/v1', fetchImpl });
    expect(pod).toMatchObject({ podId: 'abc123', created: false, url: 'https://abc123-8000.proxy.runpod.net/v1' });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('recreates a deleted pod from the recipe, with no paid volume', async () => {
    const { calls, fetchImpl } = runpod([], [0.24]);
    const pod = await ensurePod({ apiKey: 'k', vllmKey: 'v', oldUrl: 'https://gone99-8000.proxy.runpod.net', fetchImpl });
    expect(pod).toMatchObject({ podId: 'new1', created: true, costPerHr: 0.24 });
    const body = calls.find((c) => c.method === 'POST')!.body!;
    expect(body).toMatchObject({ name: POD_NAME, gpuTypeIds: POD_GPUS, volumeInGb: 0, interruptible: false, ports: ['8000/http'] });
    expect(body['dockerStartCmd']).toContain('--api-key');
  });

  it('deletes a pod priced over the ceiling and never keeps a dearer one', async () => {
    const { calls, fetchImpl } = runpod([], [0.4, 0.5]);
    await expect(ensurePod({ apiKey: 'k', vllmKey: 'v', fetchImpl })).rejects.toThrow(/over the 0.24\/h ceiling/);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url)).toEqual([
      'https://rest.runpod.io/v1/pods/new1',
      'https://rest.runpod.io/v1/pods/new2',
    ]);
  });

  it('serves the model production ran with research-sized context', () => {
    const cmd = podSpec('v')['dockerStartCmd'] as string[];
    expect(cmd[cmd.indexOf('--max-model-len') + 1]).toBe('32768');
    expect(cmd[cmd.indexOf('--model') + 1]).toBe('Qwen/Qwen3-4B');
  });
});

describe('recipes, benchmark pods and the account (§108)', () => {
  it('every recipe after the legacy one names its tool-call parser and serves 64K or more', async () => {
    const { RECIPES, podSpec } = await import('../server/services/cheap/runpodRestore.ts');
    for (const recipe of Object.values(RECIPES)) {
      if (recipe.key === 'qwen3-4b-legacy') continue;
      const cmd = podSpec('v', undefined, 'COMMUNITY', recipe)['dockerStartCmd'] as string[];
      expect(cmd).toContain('--enable-auto-tool-choice');
      expect(cmd[cmd.indexOf('--tool-call-parser') + 1]).toBeTruthy();
      // Only the last fallback before a revert stays at the native 32K; it is never what the operator needs.
      if (recipe.key !== 'qwen3-4b-tools-32k') expect(Number(cmd[cmd.indexOf('--max-model-len') + 1])).toBeGreaterThanOrEqual(65536);
      expect(cmd[cmd.indexOf('--served-model-name') + 1]).toBe(recipe.served);
    }
  });

  it('the 48 GB director recipe serves Qwen3-32B-AWQ with hermes tools, qwen3 reasoning, 64K by YaRN and a bf16 KV cache on an A6000 or A40 (Ampere has no fp8e4nv)', async () => {
    const { RECIPES, podSpec, ACTIVE_RECIPE } = await import('../server/services/cheap/runpodRestore.ts');
    const recipe = RECIPES['qwen3-32b-awq-48']!;
    expect(recipe).toMatchObject({ model: 'Qwen/Qwen3-32B-AWQ', minGpuGb: 48, gpus: ['NVIDIA RTX A6000', 'NVIDIA A40', 'NVIDIA L40', 'NVIDIA L40S', 'NVIDIA RTX 6000 Ada Generation'] });
    const cmd = podSpec('v', undefined, 'COMMUNITY', recipe)['dockerStartCmd'] as string[];
    expect(cmd[cmd.indexOf('--max-model-len') + 1]).toBe('65536');
    expect(cmd[cmd.indexOf('--tool-call-parser') + 1]).toBe('hermes');
    expect(cmd[cmd.indexOf('--reasoning-parser') + 1]).toBe('qwen3');
    // cheap-lane 46512048832: an FP8 KV cache on an A40 crash-looped on `fp8e4nv not supported in this architecture`.
    expect(cmd).not.toContain('--kv-cache-dtype');
    expect(JSON.parse(cmd[cmd.indexOf('--rope-scaling') + 1]!)).toEqual({ rope_type: 'yarn', factor: 2.0, original_max_position_embeddings: 32768 });
    // A challenger only: production's recipe and the price defaults are unchanged.
    expect(ACTIVE_RECIPE).toBe('qwen3-4b-awq-tools');
  });

  it('cheap-lane passes both RunPod ceilings from repository variables to bench and upgrade', async () => {
    const { readFileSync } = await import('node:fs');
    const yml = readFileSync('.github/workflows/cheap-lane.yml', 'utf8');
    expect(yml).toContain('RUNPOD_MAX_USD_PER_HOUR: ${{ inputs.max_usd_per_hour || vars.RUNPOD_MAX_USD_PER_HOUR }}');
    expect(yml).toContain('RUNPOD_MAX_TOTAL_USD_PER_HOUR: ${{ vars.RUNPOD_MAX_TOTAL_USD_PER_HOUR }}');
    // A dispatch's own ceiling is that dispatch's only: the hourly schedule passes no input.
    expect(yml).toMatch(/RUNPOD_MAX_TOTAL_USD_PER_HOUR=\$\(awk -v c="\$ceil_in"/);
  });

  it('runpod-stop takes the GPU out of the lane before it stops the pod, so the Brain cannot start it again', async () => {
    const { readFileSync } = await import('node:fs');
    const yml = readFileSync('.github/workflows/cheap-lane.yml', 'utf8');
    const branch = yml.slice(yml.indexOf('            runpod-stop)'), yml.indexOf('            runpod-survey)'));
    const off = branch.indexOf('BRAIN_RUNPOD_MODE=off');
    const stop = branch.indexOf('npx tsx scripts/runpod-stop.ts');
    expect(off).toBeGreaterThan(0);
    expect(stop).toBeGreaterThan(off);
    // And runpod-connect names runpod-start for a stopped pod, before a probe that can only read its 404.
    const connect = yml.slice(yml.indexOf('            runpod-connect)'), yml.indexOf('            runpod-disconnect)'));
    expect(connect.indexOf('Dispatch runpod-start')).toBeGreaterThan(0);
    expect(connect.indexOf('Dispatch runpod-start')).toBeLessThan(connect.indexOf('probe ||'));
  });

  it('the 80 GB recipe is a challenger above every default ceiling, with tool calls and 128K', async () => {
    const { RECIPES, podSpec, DEFAULT_MAX_USD_PER_HOUR } = await import('../server/services/cheap/runpodRestore.ts');
    const recipe = RECIPES['gpt-oss-120b-80']!;
    expect(recipe.minGpuGb).toBe(80);
    expect(recipe.gpus.every((g) => /H100|H200|A100/.test(g))).toBe(true);
    const cmd = podSpec('k', undefined, 'SECURE', recipe)['dockerStartCmd'] as string[];
    expect(cmd[cmd.indexOf('--tool-call-parser') + 1]).toBe('openai');
    expect(cmd[cmd.indexOf('--max-model-len') + 1]).toBe('131072');
    expect(DEFAULT_MAX_USD_PER_HOUR).toBe(0.24);
    // The 2026 image starts through `vllm serve <model>`; the 2025 one keeps the module path.
    const spec = podSpec('k', undefined, 'SECURE', recipe);
    expect(spec['dockerEntrypoint']).toEqual(['vllm', 'serve']);
    expect(cmd[0]).toBe('openai/gpt-oss-120b');
    expect(cmd).not.toContain('--model');
    expect(podSpec('k')['dockerEntrypoint']).toEqual(['python3', '-m', 'vllm.entrypoints.openai.api_server']);
  });

  it('sweeps only benchmark pods older than the bound', async () => {
    const { sweepBenchPods } = await import('../server/services/cheap/runpodRestore.ts');
    const now = Date.parse('2026-11-12T20:00:00Z');
    const pods = [
      { id: 'old', name: 'brain-bench-x', createdAt: '2026-11-12T18:00:00Z' },
      { id: 'young', name: 'brain-bench-y', createdAt: '2026-11-12T19:30:00Z' },
      { id: 'prod', name: 'brain-vllm', createdAt: '2026-11-01T00:00:00Z' },
    ];
    const { calls, fetchImpl } = runpod(pods, []);
    expect(await sweepBenchPods('k', now, fetchImpl)).toEqual(['old']);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url)).toEqual(['https://rest.runpod.io/v1/pods/old']);
  });

  it('reads the runway from RunPod, and an unknown is unknown', async () => {
    const { accountReading, runway } = await import('../server/services/cheap/runpodAccount.ts');
    const fetchImpl = (async () => new Response(JSON.stringify({ data: { myself: { clientBalance: 15.48, currentSpendPerHr: 0.196 } } }))) as typeof fetch;
    const r = await accountReading('k', fetchImpl);
    expect(Math.round(r.runwayHours!)).toBe(79);
    expect(runway(10, 0)).toBeNull();
    expect(runway(null, 0.2)).toBeNull();
  });

  it('keeps incomplete account telemetry unknown while preserving an explicit zero', async () => {
    const { accountReading } = await import('../server/services/cheap/runpodAccount.ts');
    const fetchImpl = async () => Response.json({
      data: { myself: { clientBalance: null, currentSpendPerHr: '0' } },
    });
    expect(await accountReading('k', fetchImpl)).toEqual({
      balance: null,
      spendPerHour: 0,
      runwayHours: null,
      error: 'RunPod account billing telemetry is incomplete',
    });
  });
});

/**
 * RunPod's REST host unreachable (production 2026-11-16 ~21:30Z): every REST request throws,
 * GraphQL answers. Listing, creating and retiring a pod go through GraphQL, shaped as before.
 */
describe('pod lifecycle through GraphQL when REST throws', () => {
  type Gql = { query: string };
  function restDown(answer: (query: string) => unknown) {
    const gql: Gql[] = [];
    let restCalls = 0;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (String(url).startsWith('https://rest.runpod.io/')) {
        restCalls++;
        throw new TypeError('fetch failed');
      }
      expect(url).toBe('https://api.runpod.io/graphql');
      const { query } = JSON.parse(String(init?.body)) as Gql;
      gql.push({ query });
      return new Response(JSON.stringify(answer(query)), { status: 200 });
    }) as typeof fetch;
    return { gql, fetchImpl, restCalls: () => restCalls };
  }

  it('lists pods with the served model read from dockerArgs', async () => {
    const { listPods, podServedModel } = await import('../server/services/cheap/runpodRestore.ts');
    const { gql, fetchImpl, restCalls } = restDown(() => ({
      data: { myself: { pods: [{ id: 'p1', name: 'brain-vllm', desiredStatus: 'RUNNING', costPerHr: 0.2, adjustedCostPerHr: 0.19, imageName: 'img', gpuCount: 1, dockerArgs: "Qwen/X --served-model-name Qwen/X --rope-scaling '{\"a\":1}'", machine: { gpuDisplayName: 'RTX A5000' } }] } },
    }));
    const pods = await listPods('k', fetchImpl);
    expect(restCalls()).toBe(1);
    expect(gql[0]!.query).toContain('myself { pods {');
    expect(pods[0]).toMatchObject({ id: 'p1', name: 'brain-vllm', desiredStatus: 'RUNNING', adjustedCostPerHr: 0.19, gpu: { displayName: 'RTX A5000' } });
    expect(podServedModel(pods[0]!)).toBe('Qwen/X');
    expect(pods[0]!.dockerStartCmd).toEqual(['Qwen/X', '--served-model-name', 'Qwen/X', '--rope-scaling', '{"a":1}']);
  });

  it('a GraphQL error is not an empty account', async () => {
    const { listPods } = await import('../server/services/cheap/runpodRestore.ts');
    const { fetchImpl } = restDown(() => ({ errors: [{ message: 'Unauthorized' }] }));
    await expect(listPods('k', fetchImpl)).rejects.toThrow(/fetch failed/);
  });

  it('retires a pod with podTerminate', async () => {
    const { deletePod } = await import('../server/services/cheap/runpodRestore.ts');
    const { gql, fetchImpl } = restDown(() => ({ data: { podTerminate: null } }));
    expect(await deletePod('k', 'p9', fetchImpl)).toBe(200);
    expect(gql[0]!.query).toBe('mutation { podTerminate(input: { podId: "p9" }) }');
  });

  it('creates on the first GPU that has stock, with the start command as dockerArgs for the image entrypoint', async () => {
    const { createPod, RECIPES, podSpec, splitDockerArgs } = await import('../server/services/cheap/runpodRestore.ts');
    const recipe = RECIPES['qwen3-32b-awq-48']!;
    const { gql, fetchImpl } = restDown((q) =>
      q.includes('"NVIDIA RTX A6000"')
        ? { data: { podFindAndDeployOnDemand: null }, errors: [{ message: 'There are no longer any instances available with the requested specifications.' }] }
        : { data: { podFindAndDeployOnDemand: { id: 'g1', desiredStatus: 'RUNNING', costPerHr: 0.35, machine: { gpuDisplayName: 'A40' } } } },
    );
    const pod = await createPod({ apiKey: 'k', vllmKey: 'secret', recipe, name: 'brain-vllm', maxUsdPerHour: 0.4, fetchImpl });
    expect(pod).toMatchObject({ podId: 'g1', created: true, costPerHr: 0.35, url: 'https://g1-8000.proxy.runpod.net/v1' });
    const made = gql.filter((g) => g.query.includes('podFindAndDeployOnDemand'));
    expect(made).toHaveLength(2);
    const q = made[1]!.query;
    expect(q).toContain('podFindAndDeployOnDemand(input: { cloudType: COMMUNITY, gpuCount: 1, gpuTypeId: "NVIDIA A40", name: "brain-vllm", imageName: "vllm/vllm-openai:v0.11.0"');
    expect(q).toContain('volumeInGb: 0, ports: "8000/http"');
    expect(q).toContain('minCudaVersion: "12.8"');
    // `--model <name>` works under either entrypoint the image may ship (production 2026-11-17 00:31Z:
    // a positional-model pod crash-looped), followed by REST's start command.
    const args = JSON.parse(/dockerArgs: ("(?:[^"\\]|\\.)*")/.exec(q)![1]!) as string;
    const expected = podSpec('secret', undefined, 'COMMUNITY', recipe, 'brain-vllm')['dockerStartCmd'] as string[];
    expect(splitDockerArgs(args)).toEqual(['--model', ...expected]);
    expect(splitDockerArgs(args).slice(0, 2)).toEqual(['--model', 'Qwen/Qwen3-32B-AWQ']);
    expect(args).toContain('--api-key secret');
  });

  it('keeps the legacy image on its module entrypoint form', async () => {
    const { createPod, RECIPES, splitDockerArgs } = await import('../server/services/cheap/runpodRestore.ts');
    const { gql, fetchImpl } = restDown(() => ({ data: { podFindAndDeployOnDemand: { id: 'g2', desiredStatus: 'RUNNING', costPerHr: 0.2 } } }));
    await createPod({ apiKey: 'k', vllmKey: 'v', recipe: RECIPES['qwen3-4b-awq-tools']!, name: 'brain-vllm', maxUsdPerHour: 0.24, fetchImpl });
    const args = JSON.parse(/dockerArgs: ("(?:[^"\\]|\\.)*")/.exec(gql.find((g) => g.query.includes('podFindAndDeployOnDemand'))!.query)![1]!) as string;
    const cmd = splitDockerArgs(args);
    expect(cmd.slice(0, 2)).toEqual(['--model', 'Qwen/Qwen3-4B-AWQ']);
    expect(JSON.parse(cmd[cmd.indexOf('--rope-scaling') + 1]!)).toMatchObject({ rope_type: 'yarn' });
  });

  it('deletes a GraphQL pod priced over the ceiling at once, and keeps none', async () => {
    const { ensurePod } = await import('../server/services/cheap/runpodRestore.ts');
    const { gql, fetchImpl } = restDown((q) =>
      q.startsWith('query') ? { data: { myself: { pods: [] } } }
      : q.includes('podTerminate') ? { data: { podTerminate: null } }
      : { data: { podFindAndDeployOnDemand: { id: `dear${gql.length}`, desiredStatus: 'RUNNING', costPerHr: 0.5 } } },
    );
    await expect(ensurePod({ apiKey: 'k', vllmKey: 'v', fetchImpl })).rejects.toThrow(/over the 0.24\/h ceiling; deleted \(HTTP 200\)/);
    const created = gql.filter((g) => g.query.includes('podFindAndDeployOnDemand')).length;
    const terminated = gql.filter((g) => g.query.includes('podTerminate')).length;
    expect(created).toBe(2); // one per cloud: a priced-over pod ends that cloud, as on REST
    expect(terminated).toBe(created);
  });

  it('tries GPUs by RunPod\'s list price within the ceiling, cheapest first, and never creates one listed above it', async () => {
    const { createPod, creationPlan, RECIPES } = await import('../server/services/cheap/runpodRestore.ts');
    const recipe = RECIPES['gpt-oss-120b-big']!;
    const gpuTypes = [
      { id: 'NVIDIA B200', securePrice: 7.99, communityPrice: 0 },
      { id: 'NVIDIA H200', securePrice: 5.29, communityPrice: 4.99 },
    ];
    // Production 2026-11-18 00:55Z: B200 in stock first in the recipe; at $5.50 it was created and deleted, H200 never asked for.
    const { gql, fetchImpl } = restDown((q) =>
      q.includes('gpuTypes') ? { data: { gpuTypes } }
      : q.includes('"NVIDIA B200"') ? { data: { podFindAndDeployOnDemand: { id: 'b200', desiredStatus: 'RUNNING', costPerHr: 7.99 } } }
      : q.includes('cloudType: COMMUNITY') ? { data: { podFindAndDeployOnDemand: null }, errors: [{ message: 'There are no longer any instances available with the requested specifications.' }] }
      : { data: { podFindAndDeployOnDemand: { id: 'h200', desiredStatus: 'RUNNING', costPerHr: 5.29 } } },
    );
    const pod = await createPod({ apiKey: 'k', vllmKey: 'v', recipe, name: 'brain-vllm', maxUsdPerHour: 5.5, fetchImpl });
    expect(pod).toMatchObject({ podId: 'h200', costPerHr: 5.29 });
    const made = gql.filter((g) => g.query.includes('podFindAndDeployOnDemand')).map((g) => g.query);
    expect(made).toHaveLength(2); // community H200 ($4.99) first, then secure H200; no B200
    expect(made[0]).toContain('cloudType: COMMUNITY, gpuCount: 1, gpuTypeId: "NVIDIA H200"');
    expect(made[1]).toContain('cloudType: SECURE, gpuCount: 1, gpuTypeId: "NVIDIA H200"');
    expect(gql.some((g) => g.query.includes('podTerminate'))).toBe(false);

    // The owner's fallback: max 8.5 puts the B200 within the ceiling, after the cheaper H200s.
    const prices = new Map(gpuTypes.map((t) => [t.id, { SECURE: t.securePrice || null, COMMUNITY: t.communityPrice || null }]));
    expect(creationPlan(recipe, 8.5, prices).attempts.map((a) => `${a.cloud} ${a.gpus.join()}`)).toEqual([
      'COMMUNITY NVIDIA H200', 'SECURE NVIDIA H200', 'SECURE NVIDIA B200',
    ]);
    expect(creationPlan(recipe, 5.5, prices).skipped).toEqual([
      'SECURE NVIDIA B200: listed at 7.99/h, over the 5.5/h ceiling; not created',
      'COMMUNITY NVIDIA B200: not listed on this cloud; not created',
    ]);
    // Nothing listed within the ceiling: nothing is created, and the refusal says why.
    const none = restDown((q) => (q.includes('gpuTypes') ? { data: { gpuTypes } } : { data: { podFindAndDeployOnDemand: { id: 'x', costPerHr: 9 } } }));
    await expect(createPod({ apiKey: 'k', vllmKey: 'v', recipe, name: 'brain-vllm', maxUsdPerHour: 4, fetchImpl: none.fetchImpl })).rejects.toThrow(/H200: listed at 4.99\/h, over the 4\/h ceiling; not created/);
    expect(none.gql.some((g) => g.query.includes('podFindAndDeployOnDemand'))).toBe(false);
  });

  it('never sweeps a bench pod whose age GraphQL cannot tell', async () => {
    const { sweepBenchPods } = await import('../server/services/cheap/runpodRestore.ts');
    const { gql, fetchImpl } = restDown(() => ({ data: { myself: { pods: [{ id: 'b1', name: 'brain-bench-x', desiredStatus: 'RUNNING' }] } } }));
    expect(await sweepBenchPods('k', Date.now(), fetchImpl)).toEqual([]);
    expect(gql.some((g) => g.query.includes('podTerminate'))).toBe(false);
  });
});
