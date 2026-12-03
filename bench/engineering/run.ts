/**
 * Runs the engineering incubation suite against a server-side model.
 *
 *   npx tsx bench/engineering/run.ts --lane gpu|free [--cases id,id] [--group dev|holdout|brain] [--parallel 2] [--attempts 3]
 *
 * Lanes read the repository secrets the cheap-lane workflow already uses:
 *   gpu  — RUNPOD_API_KEY finds the pod the standing §121 authorization runs (RUNPOD_VLLM_URL only when discovery is
 *          unavailable), RUNPOD_VLLM_KEY; the model is what the pod serves (`lane.ts`)
 *   free — the switchboard https://northline-cheap.fly.dev/v1 with OMNIROUTE_API_KEY, route ENG_FREE_MODEL or auto/best-coding
 *
 * Prints one `ENGINEERING-RESULT <json>` line per case and an
 * `ENGINEERING-SUMMARY <json>` line, and writes them to --out.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { chatFor } from '../../server/services/cheap/modelBench.ts';
import { laneFields, resolveLane } from './lane.ts';
import { runAgent, type AgentRun } from './agent.ts';
import { ALL_CASES, materialize } from './workspace.ts';
import { summarize } from './summary.ts';
import { ITEMS, reviewItem, summarizeReviews, type ReviewRun } from './review.ts';
import { claudeCliDelegate, runDelegation, type DelegationRun } from './delegate.ts';
import { BRAIN_DEFECTS, runBrainDefect } from './brainRepo.ts';
import { spawnSync } from 'node:child_process';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

/** The lane's configuration; where its endpoint actually is, and whether it answers, is `resolveLane`'s. */
export { endpointFor } from './lane.ts';

async function main(): Promise<void> {
  const lane = arg('lane') ?? 'gpu';
  // Found the way Brain finds its pod, the secret only when discovery is unavailable, and proven to answer first.
  const resolved = await resolveLane(lane);
  for (const note of resolved.notes) console.log(`ENGINEERING-NOTE ${note}`);
  console.log(`ENGINEERING-LANE ${JSON.stringify({ ...laneFields(resolved), url: resolved.endpoint.url, ok: resolved.ok, reason: resolved.reason })}`);
  if (!resolved.ok) throw new Error(`lane ${lane} unavailable: ${resolved.reason}`);
  const endpoint = resolved.endpoint;
  if (arg('mode') === 'review') {
    const chat = chatFor(endpoint, fetch, 300_000);
    const parallel = Math.max(1, Number(arg('parallel') ?? 2));
    const queue = [...ITEMS];
    const runs: ReviewRun[] = [];
    console.log(`ENGINEERING-RUN mode=review lane=${lane} model=${endpoint.model} items=${queue.length}`);
    await Promise.all(
      Array.from({ length: parallel }, async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          const r = await reviewItem(item, chat);
          runs.push(r);
          console.log(`ENGINEERING-REVIEW ${JSON.stringify({ lane, model: endpoint.model, ...r })}`);
        }
      }),
    );
    const summary = { mode: 'review', lane, model: endpoint.model, ...summarizeReviews(runs) };
    console.log(`ENGINEERING-SUMMARY ${JSON.stringify(summary)}`);
    const out = arg('out');
    if (out) writeFileSync(out, JSON.stringify({ summary, runs }, null, 2));
    return;
  }
  // Which model actually answers: a switchboard route names a combo, not a model.
  try {
    const res = await fetch(`${endpoint.url}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(endpoint.key ? { authorization: `Bearer ${endpoint.key}` } : {}) },
      body: JSON.stringify({ model: endpoint.model, messages: [{ role: 'user', content: 'Reply with the word ready.' }], max_tokens: 400 }),
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json()) as { model?: string };
    console.log(`ENGINEERING-NOTE served-by ${res.status} ${body.model ?? '(unnamed)'}`);
  } catch (e) {
    console.log(`ENGINEERING-NOTE served-by probe failed: ${(e as Error).message}`);
  }
  if (arg('mode') === 'brain') {
    const sel = arg('cases')?.split(',').filter(Boolean);
    const defects = BRAIN_DEFECTS.filter((d) => !sel || sel.includes(d.id));
    const ref = arg('ref') ?? 'origin/production';
    const chat = chatFor(endpoint, fetch, 300_000);
    console.log(`ENGINEERING-RUN mode=brain lane=${lane} model=${endpoint.model} ref=${ref} defects=${defects.length}`);
    for (const d of defects) {
      const { run, dir, baselineBench } = await runBrainDefect(d, process.cwd(), ref, chat, (l) => console.log(`[${d.id}]${l}`));
      // The server's own branch and pull request, made by the harness after the engineer stopped (the engineer holds no credential).
      let delivery: Record<string, unknown> = { pushed: false };
      if (run.corrected && process.env['GITHUB_TOKEN'] && process.env['GITHUB_REPOSITORY']) {
        const branch = `engineering/incubation-${d.id}-${lane}-${process.env["GITHUB_RUN_ID"] ?? Date.now()}`;
        const sh = (c: string) => spawnSync('bash', ['-lc', c], { cwd: dir, encoding: 'utf8', env: { ...process.env } });
        sh(`rm -f node_modules && git add -A && git -c user.email=incubation@brain -c user.name="Brain engineering incubation" commit -qm "${d.id}: server-side engineering fix (incubation, unreviewed)"`);
        const push = sh(`git push -q "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" HEAD:refs/heads/${branch}`);
        delivery = { pushed: push.status === 0, branch, pushError: push.status === 0 ? null : (push.stderr ?? '').replace(/x-access-token:[^@]+@/g, '***@').slice(0, 300) };
        if (push.status === 0) {
          const body = `Server-side engineering (no Claude) — incubation run ${process.env['GITHUB_RUN_ID']}.\n\nObserved problem given to the engineer:\n> ${d.outcome}\n\nIts diagnosis: ${run.attempts.at(-1)?.report?.root_cause ?? '(none)'}\n\nAcceptance (computed, not claimed): feasibility targets ${d.targets.join(', ')} pass; no baseline-passing bench case fails; ${d.regressionTests.join(', ')} pass.\n\nDraft: an incubation artifact for review, not a release.`;
          const res = await fetch(`https://api.github.com/repos/${process.env['GITHUB_REPOSITORY']}/pulls`, {
            method: 'POST',
            headers: { authorization: `Bearer ${process.env['GITHUB_TOKEN']}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
            body: JSON.stringify({ title: `Incubation: ${d.id} (server-side engineering, draft)`, head: branch, base: 'production', body, draft: true }),
          });
          const pr = (await res.json()) as { html_url?: string; number?: number; message?: string };
          delivery = { ...delivery, prStatus: res.status, pr: pr.number ?? null, prUrl: pr.html_url ?? null, prError: res.ok ? null : pr.message ?? null };
        }
      }
      console.log(`ENGINEERING-RESULT ${JSON.stringify({ lane, model: endpoint.model, group: 'brain-repo', category: 'REAL_BRAIN_DEFECT', ...run, baselineBench, delivery })}`);
    }
    return;
  }
  if (arg('mode') === 'delegate') {
    if (!process.env['CLAUDE_CODE_OAUTH_TOKEN']?.trim()) {
      console.log('ENGINEERING-BLOCKED delegate: no CLAUDE_CODE_OAUTH_TOKEN repository secret, so this runner cannot start Claude Code on the subscription (MISSING_AUTHORITY: created by the account holder with `claude setup-token`).');
      return;
    }
    const sel = arg('cases')?.split(',').filter(Boolean);
    const g = arg('group') ?? 'dev';
    const chosen = ALL_CASES.filter((c) => (sel ? sel.includes(c.id) : c.group === g));
    // The delegate works on this runner beside the checkout: the hidden material leaves the disk before it starts.
    if (process.env['ENG_SCRUB'] === '1') for (const p of ['bench/engineering/cases', 'objectives/programs/autonomous-engineering/evidence']) rmSync(p, { recursive: true, force: true });
    const manager = chatFor(endpoint, fetch, 300_000);
    const delegate = claudeCliDelegate();
    const runs: DelegationRun[] = [];
    console.log(`ENGINEERING-RUN mode=delegate manager=${lane}:${endpoint.model} delegate=claude-code cases=${chosen.length}`);
    for (const c of chosen) {
      const dir = materialize(c);
      try {
        const r = await runDelegation(c, dir, manager, delegate);
        runs.push(r);
        console.log(`ENGINEERING-DELEGATION ${JSON.stringify({ lane, model: endpoint.model, group: c.group, category: c.category, ...r })}`);
        if (r.stopReason === 'DELEGATE_UNAVAILABLE') break;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    const summary = {
      mode: 'delegate', lane, model: endpoint.model, cases: runs.length,
      verified: runs.filter((r) => r.verifiedCorrection).length,
      falseAccepts: runs.filter((r) => r.falseAccept).length,
      flawedFirstResponses: runs.filter((r) => r.caughtFlawedFirstResponse !== null).length,
      flawedFirstCaught: runs.filter((r) => r.caughtFlawedFirstResponse === true).length,
      judgementsRight: runs.reduce((s, r) => s + r.rounds.filter((x) => x.verdictCorrect).length, 0),
      judgements: runs.reduce((s, r) => s + r.rounds.filter((x) => x.verdict !== null).length, 0),
      rounds: runs.reduce((s, r) => s + r.rounds.length, 0),
      ownerInterventions: 0,
    };
    console.log(`ENGINEERING-SUMMARY ${JSON.stringify(summary)}`);
    return;
  }
  const ids = arg('cases')?.split(',').filter(Boolean);
  const group = arg('group');
  const parallel = Math.max(1, Number(arg('parallel') ?? 2));
  const attempts = Math.max(1, Number(arg('attempts') ?? 3));
  const method = arg('method') === 'B' ? 'B' : 'A';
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
          const run = await runAgent(c, dir, chat, { maxAttempts: attempts, method, log: (l) => console.log(`[${c.id}]${l}`) });
          results.push(run);
          console.log(`ENGINEERING-RESULT ${JSON.stringify({ lane, model: endpoint.model, method, group: c.group, category: c.category, ...run })}`);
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
