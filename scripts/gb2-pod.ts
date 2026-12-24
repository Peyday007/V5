/**
 * `npx tsx scripts/gb2-pod.ts up|down` — the temporary GPU V4's GB2 research reasons on.
 *
 * GB2 (Peyday007/V4, INT-RESEARCH-DISCOVERY-ENGINE) needs a capable self-hosted model, and the RunPod account
 * key exists only in this repository's `production` environment. This is `runpod-bench`'s temporary pod
 * (`createPod` / `deletePod`, §108) with a different tenant: its own name prefix, never Brain's pod, always deleted.
 *
 *   up    refuses past the budget, creates one pod, waits until it serves, writes its address and one-run key to
 *         GB2_POD_FILE. A pod that never serves is deleted before this exits.
 *   down  deletes every `gb2-` pod and fails while one is left. One run holds the workflow's concurrency group, so
 *         every `gb2-` pod is this run's or a dead one's.
 *
 * Money: the owner's ceiling for this work is $50 in total (2026-12-24). What has been spent is read from GitHub's
 * record of this workflow's own runs, each counted at the rate ceiling for its whole life, so the count is never
 * below what RunPod billed, and a run starts only when its longest possible life still fits.
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { accountReading } from '../server/services/cheap/runpodAccount.ts';
import { createPod, deletePod, listPods, recipeFor } from '../server/services/cheap/runpodRestore.ts';

export const GB2_PREFIX = 'gb2-';
/** The owner's total for GB2's GPU, 2026-12-24: "Initial incremental RunPod spending ceiling: $50". */
export const GB2_BUDGET_USD = 50;
/**
 * Spent on this work outside this workflow, so its own runs do not show it: cheap-lane runpod-bench 51522614984
 * (2026-12-24), a temporary A100 for 12.3 min, counted at the rate ceiling like every other run.
 */
export const GB2_SPENT_ELSEWHERE_USD = 0.52;
/**
 * The most one GB2 pod may cost per hour. An H100 80 GB lists at $1.99-2.89 (survey 51609718628, 2026-12-24), an A100 at
 * $2.09-2.19. Earlier runs are counted at it too, so raising it only makes the count of what was spent more careful.
 */
export const GB2_MAX_USD_PER_HOUR = 3;
/**
 * The models GB2 may reason on, its own choice among them: V4 names one in `experiments/glass_ball/recipe.txt`, so it can
 * move to the model that passed its evaluation, and back, without a release here. Any other name is refused.
 */
export const GB2_RECIPES = ['gpt-oss-120b-a100', 'mistral-5-nano-h100'] as const;
/** What must be left in the shared account after a run, so GB2 never starves Brain's own pod. */
export const GB2_BALANCE_FLOOR_USD = 40;

export interface RunRecord {
  id: number;
  created_at: string;
  updated_at: string;
  status: string;
}

/** Pure: the most this workflow's earlier runs can have cost. A run still open is counted up to now. */
export function spentCeilingUsd(
  runs: readonly RunRecord[],
  currentRunId: number,
  nowMs: number,
  rate = GB2_MAX_USD_PER_HOUR,
): number {
  let hours = 0;
  for (const run of runs) {
    if (run.id === currentRunId) continue;
    const from = Date.parse(run.created_at);
    const to = run.status === 'completed' ? Date.parse(run.updated_at) : nowMs;
    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      throw new Error(`run ${run.id} has no readable times: its cost is unknown, so no pod is created`);
    }
    hours += Math.max(0, to - from) / 3_600_000;
  }
  return GB2_SPENT_ELSEWHERE_USD + hours * rate;
}

/** Pure: why a run may not start, or null. An unread balance refuses. */
export function refusal(input: {
  spentUsd: number;
  plannedMinutes: number;
  balanceUsd: number | null;
  runAttempt?: number;
}): string | null {
  // A re-run keeps its run id, so what its first attempt spent would not be counted.
  if ((input.runAttempt ?? 1) !== 1) return 'this is a re-run, whose first attempt cannot be counted: dispatch a new run';
  if (!(input.plannedMinutes > 0)) return 'the run has no planned length';
  const planned = (input.plannedMinutes / 60) * GB2_MAX_USD_PER_HOUR;
  if (input.spentUsd + planned > GB2_BUDGET_USD) {
    return `up to $${input.spentUsd.toFixed(2)} is already spent and this run could cost $${planned.toFixed(2)}: past the owner's $${GB2_BUDGET_USD} total`;
  }
  if (input.balanceUsd === null) return 'the RunPod balance could not be read';
  if (input.balanceUsd - planned < GB2_BALANCE_FLOOR_USD) {
    return `the balance is $${input.balanceUsd.toFixed(2)} and this run could cost $${planned.toFixed(2)}: under the $${GB2_BALANCE_FLOOR_USD} kept for Brain's own pod`;
  }
  return null;
}

/** Pure: money running out ends unattended research quietly. Anything else that refuses is a fault, and stays one. */
export function endsQuietly(why: string, scheduled: boolean): boolean {
  return scheduled && (why.includes("past the owner's") || why.includes("kept for Brain's own pod"));
}

/** Pure: the dispatch's recipe, else V4's, else the first; never one outside GB2_RECIPES. */
export function chosenRecipe(dispatched: string | undefined, v4s: string | null): string {
  const key = dispatched?.trim() || v4s?.trim() || GB2_RECIPES[0];
  if (!(GB2_RECIPES as readonly string[]).includes(key)) throw new Error(`"${key.slice(0, 60)}" is not a GB2 model; allowed: ${GB2_RECIPES.join(', ')}`);
  return key;
}

function rented(yes: boolean): void {
  const file = process.env['GITHUB_OUTPUT'];
  if (file) appendFileSync(file, `rented=${yes}\n`);
}

async function workflowRuns(): Promise<RunRecord[]> {
  const repo = process.env['GITHUB_REPOSITORY'];
  const token = process.env['GITHUB_TOKEN'];
  if (!repo || !token) throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are required to count what was spent');
  const all: RunRecord[] = [];
  for (let page = 1; ; page++) {
    const r = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/gb2-research.yml/runs?per_page=100&page=${page}`,
      {
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!r.ok) {
      throw new Error(`GitHub did not list this workflow's runs (HTTP ${r.status}): the spend is unknown, so no pod is created`);
    }
    const rows = ((await r.json()) as { workflow_runs?: RunRecord[] }).workflow_runs ?? [];
    all.push(...rows);
    if (rows.length < 100) return all;
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function serves(url: string, key: string, minutes: number): Promise<boolean> {
  const until = Date.now() + minutes * 60_000;
  while (Date.now() < until) {
    try {
      const r = await fetch(`${url}/models`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (r.ok) return true;
    } catch {
      /* the image or the weights are still loading */
    }
    await pause(20_000);
  }
  return false;
}

async function down(apiKey: string): Promise<void> {
  let left = 'unknown: the pods could not be listed';
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt > 0) await pause(10_000);
    try {
      const pods = (await listPods(apiKey)).filter(
        (p) => p.name?.startsWith(GB2_PREFIX) && p.desiredStatus !== 'TERMINATED',
      );
      if (pods.length === 0) {
        console.log('GB2-DOWN: OK, no gb2- pod is left');
        return;
      }
      left = pods.map((p) => p.id).join(', ');
      for (const p of pods) console.log(`deleted ${p.id} (HTTP ${await deletePod(apiKey, p.id)})`);
    } catch (error) {
      console.log(`attempt ${attempt + 1}: ${(error as Error).message.slice(0, 200)}`);
    }
  }
  throw new Error(`a GB2 pod may still be billing: ${left}`);
}

async function up(apiKey: string): Promise<void> {
  const file = process.env['GB2_POD_FILE'];
  if (!file) throw new Error('GB2_POD_FILE is required');
  await down(apiKey);
  const spentUsd = spentCeilingUsd(await workflowRuns(), Number(process.env['GITHUB_RUN_ID']), Date.now());
  const account = await accountReading(apiKey);
  console.log(
    `BUDGET at most $${spentUsd.toFixed(2)} of $${GB2_BUDGET_USD} spent before this run; balance $${account.balance?.toFixed(2) ?? 'unread'}`,
  );
  const why = refusal({
    spentUsd,
    plannedMinutes: Number(process.env['GB2_MINUTES']),
    balanceUsd: account.balance,
    runAttempt: Number(process.env['GITHUB_RUN_ATTEMPT'] ?? 1),
  });
  if (why && endsQuietly(why, process.env['GB2_SCHEDULED'] === 'true')) {
    console.log(`::notice::GB2 rented nothing: ${why}`);
    rented(false);
    return;
  }
  if (why) throw new Error(why);
  const named = process.env['GB2_RECIPE_FILE'];
  const recipe = recipeFor(chosenRecipe(process.env['GB2_RECIPE'], named && existsSync(named) ? readFileSync(named, 'utf8') : null));
  const key = randomBytes(24).toString('hex');
  console.log(`::add-mask::${key}`);
  const asked = Date.now();
  let pod: Awaited<ReturnType<typeof createPod>> | null = null;
  while (!pod) {
    try {
      pod = await createPod({
        apiKey,
        vllmKey: key,
        recipe,
        name: `${GB2_PREFIX}${recipe.key}`,
        maxUsdPerHour: GB2_MAX_USD_PER_HOUR,
      });
    } catch (error) {
      if (Date.now() - asked > 20 * 60_000) throw error;
      console.log(`no card yet, asking again in 2 min: ${(error as Error).message.slice(0, 300)}`);
      await pause(120_000);
    }
  }
  pod.log.forEach((line) => console.log(line));
  if (!(await serves(pod.url, key, 45))) {
    await down(apiKey);
    throw new Error(`pod ${pod.podId} did not serve within 45 minutes; deleted`);
  }
  writeFileSync(file, `GB2_LLM_URL=${pod.url}\nGB2_LLM_KEY=${key}\nGB2_LLM_MODEL=${recipe.served}\n`, { mode: 0o600 });
  rented(true);
  console.log(
    `READY ${pod.podId} serving ${recipe.served} at $${pod.costPerHr}/h, ${Math.round((Date.now() - asked) / 60_000)} min after it was asked for`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const apiKey = process.env['RUNPOD_API_KEY']?.trim() ?? '';
  const action = process.argv[2];
  const run = action === 'up' ? up : action === 'down' ? down : null;
  (async () => {
    if (!run) throw new Error('usage: gb2-pod.ts up|down');
    if (!apiKey) throw new Error('RUNPOD_API_KEY is required');
    await run(apiKey);
  })().catch((error) => {
    console.log(`::error title=gb2 pod::${(error as Error).message.slice(0, 600)}`);
    process.exit(1);
  });
}
