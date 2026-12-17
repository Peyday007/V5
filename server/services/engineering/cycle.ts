/**
 * Brain's engineering cycle, measured and kept as evidence (§115).
 *
 * The forge already records every stage of the cycle — workflow runs, their
 * jobs and steps, merged pull requests and their commits — so this reads them
 * (`domain/engineeringCycle.ts` does the arithmetic) and stores each reading as
 * one append-only `engineering_evidence` row, property ENGINEERING_CYCLE,
 * source CI. Nothing here is a second store, scheduler or optimizer:
 *
 *   - the operator's deficiency detector (`throughputDeficiencies`, director.ts)
 *     reads the newest reading and names the limiting stage when it moved or
 *     holds the threshold share of the critical path;
 *   - §87's loop commissions, baselines and judges a correction on
 *     ENGINEERING_CYCLE_HOURS_MEDIAN, which `scoreboard.readMetric` reads from
 *     these rows, and keeps or reverts it on the measured before and after.
 *
 * Production reads the forge without a token (sixty reads an hour shared with
 * Factory), and one 72-hour measurement costs a hundred or more, so the reading
 * is taken from a terminal — `npm run engineering -- cycle` — through the forge
 * with BRAIN_FORGE_TOKEN, or from the forge's own JSON fetched with `gh api`
 * (`--input DIR`), and recorded with `--record`.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  bottleneckChange,
  measureThroughput,
  executionFailures,
  executionRecoveries,
  releaseFailures,
  releaseRecoveries,
  type BottleneckChange,
  type CycleReading,
  type CycleSources,
  type ForgeCommit,
  type ForgeJob,
  type ForgePull,
  type ForgeRun,
  type ImprovementMark,
  type ReleaseFailure,
  type TrialRecordSummary,
} from '../../domain/engineeringCycle.ts';
import { evidenceMetadata, recordEvidence } from '../../repos/engineering.ts';
import {
  listClosedPullRequestsPage,
  listPullRequestCommits,
  listRunJobs,
  listWorkflowRunsPage,
  type ForgeRepository,
} from '../factory/forge.ts';
import { plannerCycleReading, type PlannerCycleReading } from '../factory/planner.ts';

export const CYCLE_PROPERTY = 'ENGINEERING_CYCLE';

/**
 * The DEVELOPMENT-stage target the Factory planner is judged against, in minutes:
 * the 185 min the operator's RECURRING_OPERATIONAL_FAILURE deficiency
 * (b0a030f31d243bc1) set when it measured 335 min. Every reading — taken now or
 * read back — is compared with it through `plannerCycleReading`, so the
 * comparison is made where the reading is, never left to whoever looks.
 */
export const PLANNER_DEVELOPMENT_TARGET_MINUTES = 185;

export interface StoredCycle {
  id: string;
  createdAt: string;
  reading: CycleReading;
  change: BottleneckChange;
  /**
   * The Factory campaigns' DEVELOPMENT share against PLANNER_DEVELOPMENT_TARGET_MINUTES,
   * derived from `reading` on every read (a reading stored before origins were read is
   * NOT_MEASURED, never a pass or a fail).
   */
  planner: PlannerCycleReading;
}

/** The newest stored readings, newest first. */
export async function storedCycles(options: { repository?: string; limit?: number } = {}): Promise<StoredCycle[]> {
  const rows = await evidenceMetadata(CYCLE_PROPERTY, options);
  return rows
    .filter((row) => row.metadata['reading'] && row.metadata['change'])
    .map((row) => ({
      id: row.id,
      createdAt: row.createdAt,
      reading: row.metadata['reading'] as CycleReading,
      change: row.metadata['change'] as BottleneckChange,
      planner: plannerCycleReading(row.metadata['reading'] as CycleReading, PLANNER_DEVELOPMENT_TARGET_MINUTES),
    }));
}

/**
 * Improvements whose measurement moved: an evolution experiment ADOPTed on its
 * suite, or an improvement candidate KEPT on its metric. Never a pull request.
 */
export async function verifiedImprovements(): Promise<ImprovementMark[]> {
  const { listExperiments } = await import('../../repos/evolution.ts');
  const { listCandidates } = await import('../../repos/improvement.ts');
  const out: ImprovementMark[] = [];
  for (const e of await listExperiments({ limit: 500 }).catch(() => [])) {
    if (e.verdict === 'ADOPT' && e.decidedAt) out.push({ ref: e.id, kind: 'EVOLUTION_ADOPT', at: e.decidedAt });
  }
  for (const c of await listCandidates().catch(() => [])) {
    if (c.decision === 'KEPT') out.push({ ref: c.id, kind: 'IMPROVEMENT_KEPT', at: c.updatedAt });
  }
  return out;
}

const isDeploy = (run: ForgeRun, canonicalBranch: string): boolean => run.name === 'Deploy' && run.head_branch === canonicalBranch;

/** Read the forge for a window: runs since `from`, Deploy jobs, merged pull requests and their commits. */
export async function fetchCycleSources(
  repository: ForgeRepository,
  canonicalBranch: string,
  window: { from: string; to: string },
): Promise<CycleSources> {
  const runs: ForgeRun[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const reply = await listWorkflowRunsPage(repository, window.from, page);
    if (!reply.ok || !reply.body) throw new Error(`workflow runs: ${reply.reason}`);
    runs.push(...(reply.body.runs as ForgeRun[]));
    if (reply.body.runs.length < 100) break;
  }
  const jobs: Record<string, ForgeJob[]> = {};
  for (const run of runs.filter((r) => isDeploy(r, canonicalBranch) && r.status === 'completed')) {
    const reply = await listRunJobs(repository, run.id);
    if (!reply.ok || !reply.body) throw new Error(`jobs of run ${run.id}: ${reply.reason}`);
    jobs[String(run.id)] = reply.body as ForgeJob[];
  }
  const pulls: ForgePull[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const reply = await listClosedPullRequestsPage(repository, page);
    if (!reply.ok || !reply.body) throw new Error(`pull requests: ${reply.reason}`);
    const rows = reply.body as (ForgePull & { updated_at?: string })[];
    pulls.push(...rows.filter((p) => p.merged_at && p.merged_at >= window.from && p.merged_at <= window.to));
    // Sorted by update: once a page is entirely older than the window, nothing later is in it.
    if (rows.length < 100 || rows.every((p) => (p.updated_at ?? '') < window.from)) break;
  }
  const commits: Record<string, ForgeCommit[]> = {};
  for (const pr of pulls) {
    const reply = await listPullRequestCommits(repository, pr.number);
    if (reply.ok && reply.body) commits[String(pr.number)] = reply.body as ForgeCommit[];
  }
  return { repository: repository.slug, canonicalBranch, runs, jobs, pulls, commits };
}

/**
 * The same sources from the forge's own JSON on disk, as `gh api` writes it:
 * `runs*.json` (pages of `actions/runs`, or one array), `pulls*.json` / `merged.json`
 * (arrays of pull requests), `jobs/<run id>.json` and `commits/<number>.json`.
 */
export function loadCycleSources(dir: string, repository: string, canonicalBranch: string): CycleSources {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(dir, file), 'utf8'));
  const files = readdirSync(dir);
  const byId = new Map<number, ForgeRun>();
  for (const file of files.filter((f) => /^runs.*\.json$/.test(f))) {
    const body = read(file) as { workflow_runs?: ForgeRun[] } | ForgeRun[];
    for (const run of Array.isArray(body) ? body : (body.workflow_runs ?? [])) byId.set(run.id, run);
  }
  const byNumber = new Map<number, ForgePull>();
  for (const file of files.filter((f) => /^(pulls.*|merged)\.json$/.test(f))) {
    for (const pr of read(file) as ForgePull[]) byNumber.set(pr.number, pr);
  }
  const keyed = <T>(sub: string, pick: (body: unknown) => T): Record<string, T> => {
    const out: Record<string, T> = {};
    if (!existsSync(join(dir, sub))) return out;
    for (const file of readdirSync(join(dir, sub)).filter((f) => f.endsWith('.json'))) {
      out[file.replace(/\.json$/, '')] = pick(read(join(sub, file)));
    }
    return out;
  };
  return {
    repository,
    canonicalBranch,
    runs: [...byId.values()],
    pulls: [...byNumber.values()],
    jobs: keyed('jobs', (body) => (Array.isArray(body) ? body : ((body as { jobs?: ForgeJob[] }).jobs ?? [])) as ForgeJob[]),
    commits: keyed('commits', (body) => (Array.isArray(body) ? body : []) as ForgeCommit[]),
  };
}

/** Who a scheduled reading is recorded by: Brain's own schedule, not a person (engineering-cycle.yml). */
export const SCHEDULED_RECORDER = 'engineering:cycle-schedule';

/**
 * One CycleSources JSON on a stream — what engineering-cycle.yml collects with `gh api`
 * and sends to the machine. The repository and canonical branch are the caller's, not
 * the payload's; every list is held to its shape so a short payload measures nothing
 * rather than throwing half way.
 */
export async function readCycleSources(stream: AsyncIterable<Buffer | string>, repository: string, canonicalBranch: string): Promise<CycleSources> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Partial<CycleSources>;
  const record = <T>(value: unknown): Record<string, T[]> =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => Array.isArray(v))) as Record<string, T[]>
      : {};
  return {
    repository,
    canonicalBranch,
    runs: Array.isArray(body.runs) ? body.runs : [],
    pulls: Array.isArray(body.pulls) ? body.pulls : [],
    jobs: record<ForgeJob>(body.jobs),
    commits: record<ForgeCommit>(body.commits),
    // The claim trial's records, shape-checked: a malformed row is dropped, never half-read.
    trial: (Array.isArray(body.trial) ? body.trial : []).filter((t): t is TrialRecordSummary =>
      !!t && typeof t.claimId === 'string' && typeof t.sessionId === 'string' && typeof t.claimedAt === 'string' && (t.claimWord === 'DONE' || t.claimWord === 'BLOCKED') &&
      (t.assignment === undefined || typeof t.assignment === 'string') &&
      (t.verdict === null || (!!t.verdict && typeof t.verdict.word === 'string' && typeof t.verdict.at === 'string' && typeof t.verdict.illegitimateBlocks === 'number')) &&
      (t.label === null || (!!t.label && typeof t.label.label === 'string' && typeof t.label.at === 'string')) &&
      (t.ownerAt === undefined || t.ownerAt === null || (Array.isArray(t.ownerAt) && t.ownerAt.every((a: unknown) => typeof a === 'string'))))
      .map((t) => (t.ownerAt === null ? (({ ownerAt: _o, ...rest }) => rest)(t) : t)),
  };
}

/**
 * Measure a window, compare it with the newest stored reading, and — when `record` —
 * store it. The comparison is what the deficiency detector reads.
 */
export async function measureAndRecord(
  sources: CycleSources,
  window: { from: string; to: string },
  options: { record: boolean; recordedById?: string; recordedByType?: 'OPERATOR' | 'BRAIN' },
): Promise<{
  reading: CycleReading;
  change: BottleneckChange;
  planner: PlannerCycleReading;
  recorded: string | null;
  failuresReported: number;
  failuresCleared: number;
}> {
  const reading = measureThroughput(sources, window, await verifiedImprovements());
  // The planner's share of DEVELOPMENT against its target, made here so every reading carries the verdict.
  const planner = plannerCycleReading(reading, PLANNER_DEVELOPMENT_TARGET_MINUTES);
  const previous = (await storedCycles({ repository: sources.repository, limit: 1 }))[0]?.reading ?? null;
  const change = bottleneckChange(previous, reading);
  let recorded: string | null = null;
  let failuresReported = 0;
  let failuresCleared = 0;
  if (options.record) {
    recorded = await recordEvidence({
      repository: sources.repository,
      propertyKey: CYCLE_PROPERTY,
      status: 'PROVEN',
      source: 'CI',
      evidenceRef:
        `forge workflow runs ${window.from}..${window.to}: ${reading.verified} verified cycle(s), ${reading.releases.dispatched} Deploy run(s)` +
        // The Factory campaigns' share of DEVELOPMENT, which the planner is judged on, against its target.
        `; planner ${planner.state}${planner.withinTarget === null ? '' : planner.withinTarget ? ' within target' : ' over target'}: ${planner.detail}`,
      recordedByType: options.recordedByType ?? 'OPERATOR',
      recordedById: options.recordedById ?? 'shell',
      metadata: { reading, change, planner },
    });
    // Each failed release this reading fetched enters the failure memory through its one reactive door, so a repeated
    // engineering failure is seen as a repeat (`priorSameInput`) and routed like any other (Release 03). Each run is
    // recorded once, by an OBSERVED event naming the run and attempt, written only after its report was: a reading cut
    // short, or a report that could not be written, is redone by the next reading, and an overlapping one skips it.
    const { reportFailure } = await import('../failureMemory/guard.ts');
    const { executionInvestigations, recordFailureEvent, hasFailureEventFor } = await import('../../repos/failureMemory.ts');
    const releaseOp = (w: ReleaseFailure['workflow']) => (w === 'Deploy' ? 'release:deploy' : 'release:full_gate');
    const releaseCode = (w: ReleaseFailure['workflow']) => (w === 'Deploy' ? 'RELEASE_DEPLOY_FAILED' : 'RELEASE_GATE_FAILED');
    const failures = releaseFailures(sources, null, window.to);
    for (const f of failures) {
      const runRef = `run:${f.runId}:${f.attempt}`;
      if (await hasFailureEventFor('OBSERVED', releaseOp(f.workflow), runRef)) continue;
      const inv = await reportFailure({
        cycle: 'ENGINEERING',
        entryPoint: 'MONITORING',
        goalId: null,
        operation: f.workflow === 'Deploy' ? 'release:deploy' : 'release:full_gate',
        failureCode: f.workflow === 'Deploy' ? 'RELEASE_DEPLOY_FAILED' : 'RELEASE_GATE_FAILED',
        message: `${f.workflow} failed on ${sources.canonicalBranch} at ${f.headSha.slice(0, 12)} (attempt ${f.attempt}): https://github.com/${sources.repository}/actions/runs/${f.runId}`,
        resource: `${sources.repository}@${f.headSha}`,
        workRef: runRef,
      });
      if (!inv) continue;
      await recordFailureEvent({ kind: 'OBSERVED', cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: releaseOp(f.workflow), failureCode: releaseCode(f.workflow), workRef: runRef, evidenceRef: `https://github.com/${sources.repository}/actions/runs/${f.runId}` });
      failuresReported += 1;
    }
    // A later success of the same workflow closes its open failure (VERIFIED, as an execution monitor records a
    // transition that held), so the improvement loop raises only a release left red or red again and again.
    for (const ok of releaseRecoveries(sources, null, window.to)) {
      const operation = releaseOp(ok.workflow);
      const open = (await executionInvestigations('1970-01-01T00:00:00.000Z', [operation]))[0];
      // Compared run to run: an investigation is dated when this reading recorded it, after the runs it describes.
      const lastFailure = failures.filter((f) => f.workflow === ok.workflow).map((f) => f.at).sort().at(-1) ?? null;
      // Only a VERIFIED closes it: a REPAIRED finding waits for exactly this green run to verify the repair held.
      if (!open || (open.verifiedAt && open.verifiedAt >= open.lastAt) || (lastFailure && ok.at <= lastFailure)) continue;
      await recordFailureEvent({
        kind: 'VERIFIED',
        cycle: 'ENGINEERING',
        entryPoint: 'MONITORING',
        goalId: null,
        operation,
        failureCode: ok.workflow === 'Deploy' ? 'RELEASE_DEPLOY_FAILED' : 'RELEASE_GATE_FAILED',
        evidenceRef: `https://github.com/${sources.repository}/actions/runs/${ok.runId}`,
        detail: `${ok.workflow} succeeded on ${sources.canonicalBranch} at ${ok.headSha.slice(0, 12)} after the failure last seen ${open.lastAt}`,
      });
      failuresCleared += 1;
    }
    // The other engineering execution failures (an incomplete or unsupported claim, a stop with a block that was not
    // one, a verifier's false acceptance, a revert on the canonical branch) enter the same door, once each, and clear
    // the same way: a later observation that the session, the verifier or the release lane recovered.
    const execution = executionFailures(sources, window.to);
    const code = (op: string) => `ENGINEERING_${op.replace(/[^a-z]+/gi, '_').toUpperCase()}`;
    for (const f of execution) {
      if (await hasFailureEventFor('OBSERVED', f.operation, f.ref)) continue;
      const inv = await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: f.operation, failureCode: code(f.operation), message: f.detail, resource: sources.repository, workRef: f.ref });
      if (!inv) continue;
      await recordFailureEvent({ kind: 'OBSERVED', cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: f.operation, failureCode: code(f.operation), workRef: f.ref, evidenceRef: f.ref.startsWith('pr:') ? `https://github.com/${sources.repository}/pull/${f.ref.slice(3)}` : `${sources.repository}@engineering-trial-records:claims/${f.ref.slice(6)}` });
      failuresReported += 1;
    }
    for (const ok of executionRecoveries(sources, execution, window.to)) {
      const open = (await executionInvestigations('1970-01-01T00:00:00.000Z', [ok.operation]))[0];
      if (!open || (open.verifiedAt && open.verifiedAt >= open.lastAt)) continue;
      await recordFailureEvent({ kind: 'VERIFIED', cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: ok.operation, failureCode: code(ok.operation), evidenceRef: sources.repository, detail: ok.detail });
      failuresCleared += 1;
    }
  }
  return { reading, change, planner, recorded, failuresReported, failuresCleared };
}
