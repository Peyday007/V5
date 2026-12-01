/**
 * The shared failure memory at pod creation (M-CONFIG-HARDWARE, RECIPE_FITS_CARD): the research lane's GPU is made by
 * one function, `createPod`, for the bench, the diagnosis, the upgrade/authorization and the supervisor's restore. The
 * lesson of the A40 startup failure (cheap-lane 46512048832: an FP8 KV cache on an Ampere card restarted for 40
 * minutes) runs there: a recipe its cards cannot run is refused before any provider call, and the refusal is recorded
 * in the same `failure_events` table both cycles write, where this process holds Brain's database.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkRecipeFitsCard, mechanism } from '../server/domain/failureMemory.ts';
import { AMPERE_GPUS, RECIPES, createPod, type PodRecipe } from '../server/services/cheap/runpodRestore.ts';

const fp8OnAmpere = (): PodRecipe => ({ ...RECIPES['gpt-oss-20b']!, key: 'test-fp8-ampere', gpus: ['NVIDIA A40'], args: [...RECIPES['gpt-oss-20b']!.args, '--kv-cache-dtype', 'fp8'] });

describe('RECIPE_FITS_CARD (pure)', () => {
  it('refuses an FP8 KV cache that may land on an Ampere card, allows it on Ada only, and passes every shipped recipe', () => {
    const bad = checkRecipeFitsCard({ recipeKey: 'x', args: ['--kv-cache-dtype', 'fp8'], gpus: ['NVIDIA A40', 'NVIDIA L40'], ampere: AMPERE_GPUS });
    expect(bad).toMatchObject({ outcome: 'PREVENTED', mechanismId: 'M-CONFIG-HARDWARE', classification: 'CAPABILITY_CONFIGURATION_MISMATCH' });
    expect(bad.detail).toContain('NVIDIA A40');
    expect(checkRecipeFitsCard({ recipeKey: 'x', args: ['--kv-cache-dtype', 'fp8_e4m3'], gpus: ['NVIDIA RTX A5000'], ampere: AMPERE_GPUS }).outcome).toBe('PREVENTED');
    expect(checkRecipeFitsCard({ recipeKey: 'x', args: ['--kv-cache-dtype', 'fp8'], gpus: ['NVIDIA L40'], ampere: AMPERE_GPUS }).outcome).toBe('PASS');
    expect(checkRecipeFitsCard({ recipeKey: 'x', args: ['--max-model-len', '65536'], gpus: ['NVIDIA A40'], ampere: AMPERE_GPUS }).outcome).toBe('PASS');
    for (const r of Object.values(RECIPES)) expect(checkRecipeFitsCard({ recipeKey: r.key, args: r.args, gpus: r.gpus, ampere: AMPERE_GPUS }).outcome, r.key).toBe('PASS');
    expect(mechanism('M-CONFIG-HARDWARE')).toMatchObject({ status: 'PREVENTED' });
  });
});

describe('createPod consults the shared memory before it reaches the provider', () => {
  let dir = '';
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-pod-'));
  });
  afterAll(async () => {
    const { closeDatabase } = await import('../server/db/database.ts');
    await closeDatabase({ drainMs: 50 });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const noProvider = (async () => {
    throw new Error('the provider must not be called');
  }) as unknown as typeof fetch;

  it('without Brain\'s database (a cheap-lane runner) the refusal is still enforced: no provider call, no pod', async () => {
    await expect(createPod({ apiKey: 'k', vllmKey: 'v', recipe: fp8OnAmpere(), name: 'bench-x', maxUsdPerHour: 0.5, fetchImpl: noProvider })).rejects.toThrow(/no fp8e4nv: refused before any pod is created/);
  });

  it('with Brain\'s database (the supervisor) the refusal is a PREVENTED row in failure_events, and a fitting recipe is ALLOWED', async () => {
    const { initDatabase } = await import('../server/db/database.ts');
    await initDatabase({ dbPath: path.join(dir, 'fm.db') });
    await expect(createPod({ apiKey: 'k', vllmKey: 'v', recipe: fp8OnAmpere(), name: 'brain-vllm', maxUsdPerHour: 0.5, fetchImpl: noProvider })).rejects.toThrow(/refused before any pod is created/);
    const { flushChecks, listFailureEvents } = await import('../server/repos/failureMemory.ts');
    const { recipeFitsCard } = await import('../server/services/cheap/runpodRestore.ts');
    expect((await recipeFitsCard(RECIPES['gpt-oss-20b']!, 'brain-vllm')).outcome).toBe('PASS');
    await flushChecks();
    const rows = await listFailureEvents({ mechanismIds: ['M-CONFIG-HARDWARE'] });
    const prevented = rows.filter((r) => r.kind === 'PREVENTED');
    expect(prevented).toHaveLength(1);
    expect(prevented[0]).toMatchObject({ cycle: 'RESEARCH', entryPoint: 'ASSIGNMENT', checkId: 'RECIPE_FITS_CARD', goalId: null, classification: 'CAPABILITY_CONFIGURATION_MISMATCH' });
    expect(rows.some((r) => r.kind === 'CHECKED')).toBe(true);
    expect(rows.some((r) => r.kind === 'ALLOWED')).toBe(true);
  });
});
