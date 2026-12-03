/**
 * The engineering survey: whole-system diagnosis by the server itself (release 02, §3).
 *
 *   npx tsx bench/engineering/survey.ts [--systems a,b] [--lane free|gpu] [--commission N] [--concurrency 4]
 *
 * For every existing system (`systems.ts`) it gathers, without being told what is wrong:
 *   - the governing objective, from the documents the owner's words live in;
 *   - the code that implements it (file names);
 *   - production evidence: Brain's own rows (deficiencies, capacity pools, open findings, the engineering it
 *     commissioned — read on the deployed Brain over the operator terminal, read-only) and the forge (each
 *     workflow's recent conclusions and its latest failing job and step);
 * and has a server-side model state the system's material responsibilities, which are fulfilled, partly
 * fulfilled, not fulfilled or never tested, where behaviour diverges, the mechanism, the correction and the
 * evidence that would show it works. Code, not the model, decides which divergences carry evidence, which
 * were already in Brain's records (known) and which the survey found itself (independent).
 *
 * Each divergence becomes an assignment with the full record (`assignment.ts`) and a prediction from the
 * measured route capability. An assignment whose record is incomplete is refused at dispatch, printed as
 * such, and not dispatched. A FACTORY assignment is commissioned through the same door the watch uses
 * (`scripts/engineering-delegate.sh`), bounded by `--commission`; Brain's rules decide what it becomes.
 *
 * The lane is resolved, probed and bounded by `lane.ts`.
 *
 * Prints `ENGINEERING-SURVEY <json>` (one per system, with the lane's endpoint source and served model), `ENGINEERING-ASSIGNMENT <json>` (one per assignment)
 * and `ENGINEERING-SURVEY-SUMMARY <json>`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatFn } from '../../server/services/cheap/modelBench.ts';
import { guardLane, laneFields, resolveLane, routeFailure } from './lane.ts';
import { admit, type AssignmentRecord, type Route } from './assignment.ts';
import { ROUTE_CAPABILITY, SYSTEMS, type SystemSpec } from './systems.ts';

export interface Responsibility {
  responsibility: string;
  status: 'FULFILLED' | 'PARTIAL' | 'NOT_FULFILLED' | 'UNTESTED';
  evidence: string;
  divergence: string;
  mechanism: string;
  correction: string;
  verification: string;
  ownerPaths: string[];
  knownAs: string | null;
}

export interface BrainEvidence {
  deficiencies: { id: string; intervention: string; title: string; observed: string; ownerPaths: string[] }[];
  capacity: unknown;
  inventory: { id: string; status: string; severity: string; capability: string; symptom: string; owner: string | null }[];
  engineering: { candidateId: string; title: string; status: string; factory: unknown }[];
  followUp?: { candidateId: string; title: string; status: string; next: string; sentence: string; factory: { status: string; detail: string | null; prUrl: string | null; deployed: boolean; verified: boolean } | null; decision: string | null; decisionReason: string | null }[];
  /** Factory bins parked for a person, with the reason they stopped. */
  parked?: { id: string; kind: string; title: string; attempts: string; terminalReason: string | null; lastRefusal: string | null; refusals: number; updatedAt: string }[];
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function sh(command: string, env: Record<string, string>, timeoutMs = 600_000): { status: number | null; out: string } {
  const r = spawnSync('bash', ['-lc', command], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...env } });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** Brain's own rows, read on the deployed Brain. The deployed script when it is there, else this checkout's copy. */
export function readBrainEvidence(candidates: string[] = []): BrainEvidence | null {
  const app = /^app = "([^"]+)"/m.exec(readFileSync('fly.toml', 'utf8'))?.[1];
  const token = process.env['FLY_API_TOKEN'];
  if (!app || !token) return null;
  const b64 = Buffer.from(readFileSync('scripts/engineering-survey.ts', 'utf8')).toString('base64');
  // No shell variables: the command passes through two shells, and the outer one would expand them empty.
  const run = 'env BRAIN_DATABASE_POOL_SIZE=2 timeout 900 node --import tsx';
  const ids = candidates.filter((c) => /^imp_[A-Za-z0-9]+$/.test(c)).slice(0, 40).join(',');
  const args = ids ? ` --candidates ${ids}` : '';
  // Detached on the machine, collected by short calls: one ssh session held silent for minutes was dropped
  // ("remote command exited without exit status", watch tick 46987223974), losing the whole read.
  const out = `/tmp/engineering-survey-${(process.env['GITHUB_RUN_ID'] ?? String(Date.now())).replace(/\D/g, '')}.out`;
  const body = `cd /app && if [ -f scripts/engineering-survey.ts ]; then ${run} scripts/engineering-survey.ts${args}; else echo ${b64} | base64 -d > scripts/.engineering-survey-run.ts && ${run} scripts/.engineering-survey-run.ts${args}; rm -f scripts/.engineering-survey-run.ts; fi`;
  const start = `echo ${Buffer.from(body).toString('base64')} | base64 -d > ${out}.sh && (setsid nohup sh ${out}.sh > ${out} 2>&1 < /dev/null &) && echo STARTED`;
  const ssh = (cmd: string, ms: number) => sh(`timeout ${Math.round(ms / 1000)} flyctl ssh console --app "${app}" -C "sh -c '${cmd}'" 2>&1`, { FLY_API_TOKEN: token }, ms + 10_000);
  let started = false;
  for (let i = 0; i < 3 && !started; i += 1) started = /STARTED/.test(ssh(start, 120_000).out);
  let m: RegExpExecArray | null = null;
  let tail = started ? '' : 'could not start the read';
  for (let waited = 0; started && !m && waited < 960_000; waited += 30_000) {
    spawnSync('sleep', ['30']);
    const r = ssh(`grep -h SURVEY-EVIDENCE ${out} || tail -c 300 ${out}`, 90_000);
    m = /SURVEY-EVIDENCE (\{.*\})/.exec(r.out);
    tail = r.out.slice(-300);
  }
  if (!m) {
    console.log(`ENGINEERING-SURVEY-WARNING ${JSON.stringify({ brainEvidence: 'unreadable', tail })}`);
    return null;
  }
  const raw = JSON.parse(m[1]!) as Record<string, unknown>;
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  const unreadable = Object.fromEntries(Object.entries(raw).filter(([, v]) => v && typeof v === 'object' && 'unreadable' in (v as object)).map(([k, v]) => [k, (v as { unreadable: string }).unreadable]));
  if (Object.keys(unreadable).length) console.log(`ENGINEERING-SURVEY-WARNING ${JSON.stringify({ brainEvidence: 'partly unreadable', unreadable })}`);
  return { deficiencies: list(raw['deficiencies']), capacity: raw['capacity'], inventory: list(raw['inventory']), engineering: list(raw['engineering']), followUp: list(raw['followUp']), parked: list(raw['parked']) };
}

interface WorkflowHealth {
  name: string;
  runs: number;
  failures: number;
  last: string | null;
  latestFailure: { url: string; at: string; failedJobs: string[] } | null;
}

/** Each workflow's recent conclusions on the canonical branch, and its latest failure's failing jobs and steps. */
export async function readWorkflows(names: string[], repo: string, token: string, fetchImpl: typeof fetch = fetch): Promise<WorkflowHealth[]> {
  if (!repo || !token || names.length === 0) return [];
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' };
  const res = await fetchImpl(`https://api.github.com/repos/${repo}/actions/runs?branch=production&status=completed&per_page=100`, { headers, signal: AbortSignal.timeout(30_000) }).catch(() => null);
  if (!res?.ok) return [];
  const runs = ((await res.json()) as { workflow_runs?: { id: number; name: string; conclusion: string | null; html_url: string; created_at: string }[] }).workflow_runs ?? [];
  const out: WorkflowHealth[] = [];
  for (const name of names) {
    const mine = runs.filter((r) => r.name === name).slice(0, 12);
    const fail = mine.find((r) => r.conclusion === 'failure');
    let failedJobs: string[] = [];
    if (fail) {
      const jobs = await fetchImpl(`https://api.github.com/repos/${repo}/actions/runs/${fail.id}/jobs?per_page=50`, { headers, signal: AbortSignal.timeout(30_000) }).catch(() => null);
      if (jobs?.ok) {
        const body = (await jobs.json()) as { jobs?: { name: string; conclusion: string | null; steps?: { name: string; conclusion: string | null }[] }[] };
        failedJobs = (body.jobs ?? []).filter((j) => j.conclusion === 'failure').map((j) => `${j.name}: ${(j.steps ?? []).filter((s) => s.conclusion === 'failure').map((s) => s.name).join(', ')}`);
      }
    }
    out.push({ name, runs: mine.length, failures: mine.filter((r) => r.conclusion === 'failure').length, last: mine[0]?.conclusion ?? null, latestFailure: fail ? { url: fail.html_url, at: fail.created_at, failedJobs } : null });
  }
  return out;
}

/** The governing objective's text: each document (or `file#N` architecture section), most authoritative first, bounded. */
export function objectiveText(spec: SystemSpec, root = '.', max = 14_000): string {
  const parts: string[] = [];
  for (const ref of spec.objectives) {
    const [file, section] = ref.split('#');
    const path = join(root, file!);
    if (!existsSync(path)) continue;
    let body = readFileSync(path, 'utf8');
    if (section) {
      const start = body.indexOf(`\n## ${section}. `);
      if (start < 0) continue;
      const end = body.indexOf('\n## ', start + 5);
      body = body.slice(start, end < 0 ? undefined : end);
    }
    parts.push(`=== ${ref} ===\n${body.trim()}`);
  }
  return parts.join('\n\n').slice(0, max);
}

/** The implementation's file names (the model names owner paths from these, not from memory). */
export function codeIndex(spec: SystemSpec, root = '.', max = 120): string[] {
  const out: string[] = [];
  const walk = (p: string): void => {
    if (out.length >= max || !existsSync(join(root, p))) return;
    if (statSync(join(root, p)).isFile()) {
      out.push(p);
      return;
    }
    for (const e of readdirSync(join(root, p)).sort()) if (!e.startsWith('.') || p === '.claude') walk(`${p}/${e}`);
  };
  for (const c of spec.code) walk(c);
  return out;
}

/** The Brain records that bear on a system, by its keywords. */
export function relevantRecords(spec: SystemSpec, brain: BrainEvidence | null): { deficiencies: BrainEvidence['deficiencies']; inventory: BrainEvidence['inventory']; engineering: BrainEvidence['engineering'] } {
  if (!brain) return { deficiencies: [], inventory: [], engineering: [] };
  const hit = (s: string) => spec.keywords.test(s);
  return {
    deficiencies: brain.deficiencies.filter((d) => hit(`${d.title} ${d.observed} ${d.ownerPaths.join(' ')}`) || d.ownerPaths.some((p) => spec.code.some((c) => p.startsWith(c)))).slice(0, 12),
    inventory: brain.inventory.filter((i) => hit(`${i.capability} ${i.symptom}`)).slice(0, 12),
    engineering: brain.engineering.filter((e) => hit(e.title)).slice(0, 8),
  };
}

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z]{4,}/g) ?? []);
function overlap(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n += 1;
  return n / Math.min(x.size, y.size);
}

/**
 * Whether Brain's records already named a divergence — decided by code, not the model's say-so: a record id
 * cited in it, or a record whose text it substantially repeats. Anything else the survey found itself.
 */
export function knownAs(r: Pick<Responsibility, 'divergence' | 'evidence' | 'knownAs'>, records: ReturnType<typeof relevantRecords>, all: BrainEvidence | null): string | null {
  const text = `${r.divergence} ${r.evidence}`;
  const ids = [...(all?.deficiencies ?? []).map((d) => d.id), ...(all?.inventory ?? []).map((i) => i.id), ...(all?.engineering ?? []).map((e) => e.candidateId)];
  const cited = ids.find((id) => text.includes(id));
  if (cited) return cited;
  for (const d of records.deficiencies) if (overlap(r.divergence, `${d.title} ${d.observed}`) >= 0.45) return d.id;
  for (const i of records.inventory) if (overlap(r.divergence, `${i.capability} ${i.symptom}`) >= 0.45) return i.id;
  return null;
}

/**
 * Whether a stated piece of evidence is grounded in what the survey actually supplied — decided by code. The
 * model's first survey (2026-12-02, free lane, no Brain rows reachable) marked 152 responsibilities NOT_FULFILLED
 * or PARTIAL on "no evidence provided" or on the objective's own text: absence of evidence read as a defect. A
 * divergence counts only when its evidence cites something the inputs contain — a record id, a workflow's
 * failure count, or a passage of the supplied production evidence. The governing objective is not production
 * evidence and is not in the corpus.
 */
export function grounded(evidence: string, corpus: string): boolean {
  if (!evidence.trim()) return false;
  const norm = (t: string) => t.toLowerCase().replace(/\s+/g, ' ');
  const c = norm(corpus);
  const ids = evidence.match(/\b(?:dfx|imp|evr|eev|gpr|opr|orc|bin|cop|wst|trig)_[A-Za-z0-9_-]{4,}|\b[A-Z]{2,}(?:-[A-Z0-9]+){1,4}\b|\b\d{8,}\b/g) ?? [];
  if (ids.some((id) => c.includes(id.toLowerCase()))) return true;
  // A workflow's failure count as the survey supplied it ("Deploy 4/11", "4 failures in 11 runs", "4 of 11").
  const ev = evidence.toLowerCase();
  for (const m of corpus.matchAll(/"summary":"([^"]+) (\d+)\/(\d+)"/g)) {
    const [name, f, n] = [m[1]!.toLowerCase(), m[2]!, m[3]!];
    if (ev.includes(name) && [`${f}/${n}`, `${f} failures in ${n}`, `${f} failure in ${n}`, `${f} of ${n}`, `${f} out of ${n}`].some((x) => ev.includes(x))) return true;
  }
  // A passage of the supplied evidence, quoted — prose, not structure: a window counts only if it carries at least
  // four words, so quoting an empty field or a null back ({"deficiencies":[]} — the third survey run) is not evidence.
  const e = norm(evidence);
  for (let i = 0; i + 40 <= e.length; i += 20) {
    const w = e.slice(i, i + 40);
    if ((w.match(/[a-z]{3,}/g) ?? []).length >= 4 && c.includes(w)) return true;
  }
  return false;
}

const REPORT_TOOL = {
  type: 'function',
  function: {
    name: 'report_system',
    description: "Report the system's governing purpose and every material responsibility with its status.",
    parameters: {
      type: 'object',
      properties: {
        purpose: { type: 'string', description: 'What the system is supposed to accomplish, from its governing objective.' },
        responsibilities: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              responsibility: { type: 'string', description: 'One material responsibility, stated as an observable outcome.' },
              status: { type: 'string', enum: ['FULFILLED', 'PARTIAL', 'NOT_FULFILLED', 'UNTESTED'] },
              evidence: { type: 'string', description: 'The production evidence the status rests on, quoting it (ids, numbers, workflow names). UNTESTED when none bears on it.' },
              divergence: { type: 'string', description: 'Where actual behaviour departs from the responsibility; empty when FULFILLED.' },
              mechanism: { type: 'string', description: 'The underlying mechanism that causes the divergence, or "unknown".' },
              correction: { type: 'string', description: 'The engineering change that would correct it.' },
              verification: { type: 'string', description: 'The observable evidence that would establish the correction works.' },
              owner_paths: { type: 'array', items: { type: 'string' }, description: 'Files from the implementation list that own the behaviour.' },
              known_as: { type: 'string', description: 'The id of a Brain record that already names this divergence, or empty.' },
            },
            required: ['responsibility', 'status', 'evidence'],
          },
        },
      },
      required: ['purpose', 'responsibilities'],
    },
  },
};

export function promptFor(spec: SystemSpec, objective: string, files: string[], records: ReturnType<typeof relevantRecords>, workflows: WorkflowHealth[], capacity: unknown): string {
  return [
    `You are the engineering lead responsible for Brain's "${spec.name}". Nobody will tell you what is wrong with it: establish it from the evidence below.`,
    'Read the governing objective and list the system\'s complete MATERIAL responsibilities (6 to 14), each as an observable outcome. For each, decide from the production evidence whether it is FULFILLED, PARTIAL, NOT_FULFILLED or UNTESTED (no evidence bears on it — say so rather than guessing). For anything not FULFILLED state the divergence, its underlying mechanism (or "unknown"), the correction, the evidence that would prove the correction works, and the owner files from the implementation list. Cite record ids, numbers and workflow names exactly; never invent evidence. Call report_system once.',
    `\nGOVERNING OBJECTIVE:\n${objective}`,
    `\nIMPLEMENTATION FILES (${files.length}):\n${files.join('\n')}`,
    `\nBRAIN'S OWN RECORDS THAT BEAR ON IT (deficiencies its detectors raised, open findings, commissioned engineering):\n${JSON.stringify(records).slice(0, 7000)}`,
    `\nWORKFLOWS ON THE CANONICAL BRANCH (last runs):\n${JSON.stringify(workflows).slice(0, 2500)}`,
    `\nCAPACITY POOLS (measured):\n${JSON.stringify(capacity).slice(0, 2000)}`,
  ].join('\n');
}

/** The model's report, normalized; a responsibility without evidence or with an unknown status is dropped. */
export function parseReport(args: Record<string, unknown> | null): { purpose: string; responsibilities: Responsibility[] } | null {
  if (!args || typeof args['purpose'] !== 'string' || !Array.isArray(args['responsibilities'])) return null;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const out: Responsibility[] = [];
  for (const raw of args['responsibilities'] as Record<string, unknown>[]) {
    const status = str(raw['status']).toUpperCase();
    if (!['FULFILLED', 'PARTIAL', 'NOT_FULFILLED', 'UNTESTED'].includes(status) || !str(raw['responsibility'])) continue;
    out.push({
      responsibility: str(raw['responsibility']).slice(0, 400),
      status: status as Responsibility['status'],
      evidence: str(raw['evidence']).slice(0, 800),
      divergence: str(raw['divergence']).slice(0, 800),
      mechanism: str(raw['mechanism']).slice(0, 600),
      correction: str(raw['correction']).slice(0, 600),
      verification: str(raw['verification']).slice(0, 500),
      ownerPaths: Array.isArray(raw['owner_paths']) ? (raw['owner_paths'] as unknown[]).filter((p): p is string => typeof p === 'string').slice(0, 8) : [],
      knownAs: str(raw['known_as']) || null,
    });
  }
  return { purpose: str(args['purpose']).slice(0, 800), responsibilities: out };
}

/** The route an engineering divergence takes: an experiment when its mechanism or owner is not known, else Factory. */
export function routeOf(r: Responsibility, files: string[]): Route {
  const owned = r.ownerPaths.filter((p) => files.includes(p) || existsSync(p));
  if (r.status === 'UNTESTED') return 'EXPERIMENT';
  if (!owned.length || !r.mechanism || /^unknown/i.test(r.mechanism)) return 'EXPERIMENT';
  return 'FACTORY';
}

/** The assignment a divergence becomes, with its whole record and a prediction from the route's measured capability. */
export function assignmentOf(spec: SystemSpec, purpose: string, r: Responsibility, files: string[], known: string | null, now = new Date()): AssignmentRecord {
  const route = routeOf(r, files);
  const cap = ROUTE_CAPABILITY[route];
  const id = `asg-${spec.id}-${Buffer.from(r.responsibility).toString('base64url').slice(0, 10)}`;
  const problem = r.divergence || `${r.responsibility}: status ${r.status}, never shown to hold`;
  return {
    id,
    system: spec.name,
    route,
    governingObjective: `${purpose} — responsibility: ${r.responsibility} (from ${spec.objectives.join(', ')})`,
    problem,
    evidence: r.evidence || `No production evidence bears on it (${r.status}): that absence is what the experiment resolves.`,
    intendedOutcome: r.responsibility,
    demonstratedCapabilities: cap.demonstrated,
    unprovenCapabilities: cap.unproven,
    approach: route === 'EXPERIMENT' ? `Establish whether "${r.responsibility}" holds and what owns it before changing code.` : r.correction,
    ownerPaths: r.ownerPaths.filter((p) => files.includes(p) || existsSync(p)),
    responsible: route === 'FACTORY' ? 'Factory (Brain campaign → Claude Code routine workers)' : 'engineering survey experiment (server-side)',
    dependencies: route === 'FACTORY' ? ['Factory line has a free surface', 'release lane (Deploy reaches Fly)'] : [],
    estimatedMinutes: cap.medianMinutes,
    estimatedResources: route === 'FACTORY' ? 'one Factory campaign (Claude Code subscription routines), CI minutes' : 'one runner, free-lane model calls',
    acceptance: r.verification || `Production evidence shows "${r.responsibility}" holds.`,
    verificationMethod: route === 'FACTORY' ? 'the watch judges the campaign branch itself (case, typecheck, transitive tests) and Brain measures the metric after release' : 'a measurement against production rows or workflows, recorded with its numbers',
    progress: 'DISCOVERED by the engineering survey',
    blockers: [],
    results: [],
    discovery: { independent: known === null, knownAs: known },
    prediction: {
      expectsToSolve: cap.expects,
      basis: cap.basis,
      difficulty: route === 'EXPERIMENT' ? 'MEDIUM' : 'HIGH',
      durationMinutes: cap.medianMinutes || 1,
      resources: route === 'FACTORY' ? 'one Factory campaign' : 'one GitHub runner and free-lane calls',
      dependencies: route === 'FACTORY' ? ['release lane'] : [],
      uncertainties: [r.mechanism && !/^unknown/i.test(r.mechanism) ? `the stated mechanism (${r.mechanism.slice(0, 120)}) is the model's, not yet reproduced` : 'the mechanism is unknown', ...cap.unproven.slice(0, 1)],
      madeAt: now.toISOString(),
    },
    ...(route === 'EXPERIMENT'
      ? {
          experiment: {
            unknown: `whether "${r.responsibility}" holds in production, and what owns it`,
            whyItMatters: `it is a material responsibility of the ${spec.name} (${r.status})`,
            experiment: r.verification || `measure "${r.responsibility}" on production rows and workflow runs`,
            expectedMinutes: 60,
            expectedResources: 'one runner and read-only production queries',
            success: 'a measurement that shows it holds, or a reproduced divergence with its owner files',
            failure: 'no measurement can be taken: recorded as UNKNOWN with the reason',
            decisionItChanges: 'whether an engineering assignment is commissioned for it, and to whom',
          },
        }
      : {}),
  };
}

/** The record a follow-up carries through the same gate as a first dispatch: re-commissioning and verifying are transitions too. */
export function followUpRecord(
  o: { candidateId: string; title: string; status: string; next: string; sentence: string; decision?: string | null; decisionReason?: string | null; factory?: { status?: string; detail?: string | null; prUrl?: string | null } | null; measurement?: unknown },
  c: { title?: string; attempts?: number },
  at: 'DISPATCH' | 'VERIFY',
  now = new Date(),
): AssignmentRecord {
  const title = (c.title ?? o.title).slice(0, 160);
  const state = `${o.candidateId}: status ${o.status}, next ${o.next}, factory ${o.factory?.status ?? 'none'}${o.factory?.prUrl ? ` ${o.factory.prUrl}` : ''}, decision ${o.decision ?? 'none'}`;
  return {
    id: `asg-followup-${o.candidateId}`,
    system: 'engineering',
    route: 'FACTORY',
    governingObjective: `The intended outcome of the commissioned assignment "${title}", verified on production by Brain's measurement`,
    problem: at === 'DISPATCH' ? `An earlier attempt (${o.candidateId}) did not achieve it: ${o.sentence}` : `Whether ${o.candidateId} achieved its outcome`,
    evidence: state,
    intendedOutcome: title,
    demonstratedCapabilities: ['Factory campaigns reach merge through routine workers'],
    unprovenCapabilities: ['delegated work reaching a verified production correction'],
    approach: at === 'DISPATCH' ? `A different method than attempt ${c.attempts ?? 1}, using what that attempt showed: ${o.decisionReason ?? o.factory?.detail ?? o.sentence}`.slice(0, 600) : 'Read Brain’s improvement-loop decision and measurement for the candidate',
    responsible: 'Factory (Brain campaign → Claude Code routine workers)',
    dependencies: [],
    estimatedMinutes: 240,
    estimatedResources: 'one Factory campaign, CI minutes',
    acceptance: `Brain reports ${o.candidateId}'s successor RESOLVED: kept and the measured metric improved after deployment.`,
    verificationMethod: 'Brain’s improvement loop measures the metric after deployment (independent of Factory)',
    progress: `follow-up of attempt ${c.attempts ?? 1}`,
    blockers: [],
    results: [],
    discovery: { independent: true, knownAs: null },
    prediction: { expectsToSolve: 'UNCERTAIN', basis: 'no delegated campaign has yet reached a verified production correction', difficulty: 'HIGH', durationMinutes: 240, resources: 'one Factory campaign', dependencies: [], uncertainties: ['whether the next method succeeds where the last did not'], madeAt: now.toISOString() },
    ...(at === 'VERIFY'
      ? {
          outcomeEvidence: o.status === 'RESOLVED' ? `${state}; measurement ${JSON.stringify(o.measurement ?? null).slice(0, 200)}` : '',
          verification: { by: 'Brain improvement loop (post-deploy measurement)', ref: o.candidateId, detail: `decision ${o.decision ?? 'none'}, status ${o.status}` },
        }
      : {}),
  };
}

/**
 * What earlier survey runs established, kept on the branch `engineering/survey-memory` (one JSON file the harness
 * writes; nothing the model runs holds the token). A responsibility an experiment already resolved is not
 * investigated again for a week; one that could not be determined is retried with a larger budget; an assignment
 * already commissioned is not commissioned twice (§11: a failed attempt informs the next, nothing is repeated).
 */
export interface SurveyMemory {
  experiments: Record<string, { status: string; at: string; tries: number; run: string }>;
  /** The maintained responsibility map (release 03 §4), keyed by `memoryKey`; nothing leaves it by omission. */
  responsibilities?: Record<string, MapEntry>;
  commissioned: Record<string, { at: string; run: string; result: string; candidateId?: string | null; attempts?: number; title?: string; status?: string }>;
}

const MEMORY_BRANCH = 'engineering/survey-memory';

function remote(): string {
  return `https://x-access-token:${process.env['GITHUB_TOKEN'] ?? ''}@github.com/${process.env['GITHUB_REPOSITORY'] ?? ''}`;
}

export function readMemory(): SurveyMemory {
  const empty: SurveyMemory = { experiments: {}, commissioned: {} };
  if (!process.env['GITHUB_TOKEN'] || !process.env['GITHUB_REPOSITORY']) return empty;
  const r = sh(`git fetch -q "${remote()}" ${MEMORY_BRANCH} 2>/dev/null && git show FETCH_HEAD:memory.json`, {}, 120_000);
  try {
    const m = JSON.parse(r.out) as SurveyMemory;
    return { experiments: m.experiments ?? {}, commissioned: m.commissioned ?? {}, responsibilities: m.responsibilities ?? {} };
  } catch {
    return empty;
  }
}

export function writeMemory(m: SurveyMemory): boolean {
  if (!process.env['GITHUB_TOKEN'] || !process.env['GITHUB_REPOSITORY']) return false;
  const dir = `/tmp/survey-memory-${process.pid}`;
  const body = Buffer.from(JSON.stringify(m, null, 1)).toString('base64');
  const r = sh(
    `rm -rf ${dir} && mkdir -p ${dir} && cd ${dir} && git init -q && git checkout -q -b ${MEMORY_BRANCH} && echo ${body} | base64 -d > memory.json && git add memory.json && git -c user.email=incubation@brain -c user.name="Brain engineering survey" commit -qm "survey memory" && git push -q -f "${remote()}" ${MEMORY_BRANCH} 2>&1`,
    {},
    120_000,
  );
  return r.status === 0;
}

/** One row of the responsibility map: what the system must do, what was last shown, and what is being done about it. */
export interface MapEntry {
  system: string;
  responsibility: string;
  status: Responsibility['status'];
  evidence: string;
  ownerPaths: string[];
  firstSeen: string;
  lastSeen: string;
  /** Consecutive survey runs that did not state it. A material one is not dropped: it becomes an experiment. */
  missedRuns: number;
}

/**
 * Coverage by construction (release 03 §4: "A responsibility must not silently disappear because an agent omitted
 * it"). The map keeps every responsibility any run stated. This run's statements update their rows; a row this run
 * did not state is kept, its `missedRuns` counted, and — unless it was last shown FULFILLED — returned as `omitted`, so
 * the caller turns it into an experiment instead of letting the model's omission close it.
 */
export function reconcileMap(
  prev: Record<string, MapEntry>,
  current: { system: string; responsibility: string; status: Responsibility['status']; evidence: string; ownerPaths: string[] }[],
  surveyed: Set<string>,
  now = new Date(),
): { map: Record<string, MapEntry>; omitted: MapEntry[] } {
  const at = now.toISOString();
  const map: Record<string, MapEntry> = {};
  for (const [k, e] of Object.entries(prev)) map[k] = { ...e };
  const seen = new Set<string>();
  for (const c of current) {
    const k = memoryKey(c.system, c.responsibility);
    seen.add(k);
    const before = map[k];
    map[k] = { system: c.system, responsibility: c.responsibility, status: c.status, evidence: c.evidence.slice(0, 400), ownerPaths: c.ownerPaths.slice(0, 8), firstSeen: before?.firstSeen ?? at, lastSeen: at, missedRuns: 0 };
  }
  const omitted: MapEntry[] = [];
  for (const [k, e] of Object.entries(map)) {
    // Only systems this run actually understood can omit anything; a system that failed to parse omitted nothing.
    if (seen.has(k) || !surveyed.has(e.system)) continue;
    e.missedRuns += 1;
    if (e.status !== 'FULFILLED') omitted.push(e);
  }
  return { map, omitted };
}

/** The key a responsibility is remembered under: its system and its words. */
export function memoryKey(system: string, responsibility: string): string {
  return `${system}::${responsibility.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 160)}`;
}

/** Whether an experiment is due: never resolved, resolved more than a week ago, or undetermined fewer than 3 times. */
export function experimentDue(m: SurveyMemory, key: string, now = Date.now()): boolean {
  const e = m.experiments[key];
  if (!e) return true;
  if (e.status === 'NOT_DETERMINABLE') return e.tries < 3;
  return now - Date.parse(e.at) > 7 * 86_400_000;
}

async function surveyOne(spec: SystemSpec, chat: ChatFn, brain: BrainEvidence | null, workflows: WorkflowHealth[], capacity: unknown) {
  const started = Date.now();
  const objective = objectiveText(spec);
  const files = codeIndex(spec);
  const records = relevantRecords(spec, brain);
  const prompt = promptFor(spec, objective, files, records, workflows, capacity);
  let parsed: ReturnType<typeof parseReport> = null;
  let error: string | null = null;
  let served: string | null = null;
  const attempts: { ms: number; why: string | null }[] = [];
  for (let attempt = 0; attempt < 2 && !parsed; attempt += 1) {
    const r = await chat([{ role: 'user', content: prompt }], [REPORT_TOOL], 6000, 'report_system');
    served = r.served ?? served;
    parsed = parseReport(r.toolCalls.find((c) => c.name === 'report_system')?.args ?? null);
    // Why an attempt produced nothing is recorded, never left as a null error (the four GPU runs of 2026-12-02 read
    // `error: null, understood: false` on all 44 systems, and what the route returned instead was not kept).
    error = parsed ? null : (routeFailure(r, 'report_system') ?? 'report_system arguments did not parse as a report');
    attempts.push({ ms: r.ms, why: error });
    // A deadline or an open breaker is not retried: the second attempt would only repeat the refusal.
    if (/^deadline exceeded|circuit open/.test(r.error ?? '')) break;
  }
  // Absences are not evidence: empty lists and nulls are left out of what a claim may quote.
  const corpus = JSON.stringify({ records, workflows: workflows.map((w) => ({ ...w, summary: `${w.name} ${w.failures}/${w.runs}` })), capacity }, (_k, v) => (v === null || (Array.isArray(v) && v.length === 0) ? undefined : v));
  return { spec, objectiveChars: objective.length, objective, files, records, corpus, parsed, error, served, attempts, ms: Date.now() - started };
}

/** At most `n` at a time, in order. */
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  }));
  return out;
}

async function main(): Promise<void> {
  const only = arg('systems')?.split(',');
  const systems = SYSTEMS.filter((s) => !only || only.includes(s.id));
  const lane = arg('lane') ?? 'free';
  // Found the way Brain finds its pod (the secret only when discovery is unavailable), proven on /v1/models before any
  // work, and bounded: one deadline per system (both attempts), a breaker that stops sending to a lane that fails.
  const resolved = await resolveLane(lane);
  for (const note of resolved.notes) console.log(`ENGINEERING-NOTE ${note}`);
  const endpoint = resolved.endpoint;
  const guard = guardLane(resolved, { callDeadlineMs: 300_000, breakerAfter: Math.max(1, Number(arg('breaker') ?? 3)) });
  const systemDeadlineMs = Math.max(10, Number(arg('deadline-s') ?? 240)) * 1000;
  const chat = guard.chat;
  const lanes = laneFields(resolved);
  const started = Date.now();

  const memory = readMemory();
  const brain = readBrainEvidence(Object.values(memory.commissioned).map((c) => c.candidateId ?? '').filter(Boolean));
  const workflows = await readWorkflows([...new Set(systems.flatMap((s) => s.workflows))], process.env['GITHUB_REPOSITORY'] ?? '', process.env['GITHUB_TOKEN'] ?? '');
  console.log(`ENGINEERING-SURVEY-EVIDENCE ${JSON.stringify({ brain: brain ? { deficiencies: brain.deficiencies.length, inventory: brain.inventory.length, engineering: brain.engineering.length } : null, workflows: workflows.map((w) => `${w.name} ${w.failures}/${w.runs} failed, last ${w.last}`) })}`);

  const results = await pool(systems, Math.max(1, Number(arg('concurrency') ?? 4)), (spec) =>
    surveyOne(spec, guard.scope(systemDeadlineMs), brain, workflows.filter((w) => spec.workflows.includes(w.name)), brain?.capacity ?? null),
  );

  const assignments: AssignmentRecord[] = [];
  const totals = { independent: 0, known: 0, ungrounded: 0, untested: 0, fulfilled: 0, merged: 0 };
  for (const r of results) {
    const counts = { FULFILLED: 0, PARTIAL: 0, NOT_FULFILLED: 0, UNTESTED: 0 };
    let independent = 0;
    let known = 0;
    let ungrounded = 0;
    const judged: (Responsibility & { claimed: string })[] = [];
    for (const raw of r.parsed?.responsibilities ?? []) {
      // A status the inputs do not support is not a finding: an unsupported FULFILLED, PARTIAL or NOT_FULFILLED is
      // UNTESTED — an experiment to measure it, never a defect and never a pass.
      // Refused claims are told apart: one that quotes its governing document says what was intended or assessed there
      // (possibly stale), not what was observed; one that matches nothing it was given is unsupported (claim audit
      // 2026-12-02: 18 of 34 refusals were document quotes, several still true). Both stay UNTESTED until an
      // experiment settles them.
      const refused = raw.status !== 'UNTESTED' && !grounded(raw.evidence, r.corpus);
      const resp = refused ? { ...raw, status: 'UNTESTED' as const, divergence: '', mechanism: 'unknown', refusal: grounded(raw.evidence, r.objective) ? 'DOCUMENTED_ONLY' : 'UNSUPPORTED' } : raw;
      if (resp !== raw) ungrounded += 1;
      judged.push({ ...resp, claimed: raw.status });
      counts[resp.status] += 1;
      if (resp.status === 'FULFILLED') continue;
      const k = knownAs(resp, r.records, brain);
      // Only a grounded divergence is a discovery; an UNTESTED responsibility is an experiment.
      if (resp.status !== 'UNTESTED') {
        if (k) known += 1;
        else independent += 1;
      }
      assignments.push(assignmentOf(r.spec, r.parsed!.purpose, resp, r.files, k));
    }
    totals.independent += independent;
    totals.known += known;
    totals.ungrounded += ungrounded;
    totals.untested += counts.UNTESTED;
    totals.fulfilled += counts.FULFILLED;
    console.log(
      `ENGINEERING-SURVEY ${JSON.stringify({ system: r.spec.id, name: r.spec.name, ms: r.ms, ...lanes, model: endpoint.model, served: r.served, understood: !!r.parsed, attempts: r.attempts, error: r.parsed ? null : r.error, purpose: r.parsed?.purpose ?? null, responsibilities: judged, counts, ungrounded, discoveries: { independent, known } })}`,
    );
  }

  // The responsibility map: what this run stated updates it; what it omitted is carried, and a material omission
  // becomes an experiment, so a responsibility leaves only through a disposition, never through a model's silence.
  const stated = results.flatMap((r) => (r.parsed?.responsibilities ?? []).map((x) => ({ system: r.spec.id, responsibility: x.responsibility, status: x.status, evidence: x.evidence ?? '', ownerPaths: x.ownerPaths ?? [] })));
  const { map, omitted } = reconcileMap(memory.responsibilities ?? {}, stated, new Set(results.filter((r) => r.parsed).map((r) => r.spec.id)));
  memory.responsibilities = map;
  for (const e of omitted) {
    const spec = SYSTEMS.find((x) => x.id === e.system);
    if (!spec) continue;
    assignments.push(assignmentOf(spec, `${spec.name} (carried by the responsibility map)`, { responsibility: e.responsibility, status: 'UNTESTED', evidence: `Last stated ${e.lastSeen} as ${e.status}: ${e.evidence}`.slice(0, 600), divergence: '', mechanism: 'unknown', correction: '', verification: '', ownerPaths: e.ownerPaths, knownAs: null }, codeIndex(spec), null));
  }
  const bySys = Object.values(map).reduce<Record<string, Record<string, number>>>((m, e) => {
    const c = (m[e.system] ??= { total: 0, FULFILLED: 0, PARTIAL: 0, NOT_FULFILLED: 0, UNTESTED: 0, omittedThisRun: 0 });
    c.total! += 1;
    c[e.status] = (c[e.status] ?? 0) + 1;
    if (e.missedRuns > 0 && e.status !== 'FULFILLED') c.omittedThisRun! += 1;
    return m;
  }, {});
  console.log(`ENGINEERING-COVERAGE ${JSON.stringify({ responsibilities: Object.keys(map).length, omittedCarried: omitted.length, bySystem: bySys })}`);

  // One problem, one assignment: a Brain record cited by several systems' responsibilities (run 5 tied
  // ENG-RELEASE-LANE to the coordinator, integrations and engineering) becomes a single assignment, owned by the
  // record, with every responsibility it bears on kept on it.
  for (let i = assignments.length - 1; i >= 0; i -= 1) {
    const a = assignments[i]!;
    const key = a.discovery.knownAs;
    if (!key) continue;
    const first = assignments.findIndex((b) => b.discovery.knownAs === key);
    if (first < i) {
      const keep = assignments[first]!;
      assignments[first] = { ...keep, intendedOutcome: `${keep.intendedOutcome}; also: ${a.system}: ${a.intendedOutcome}`.slice(0, 1200) };
      assignments.splice(i, 1);
      totals.merged += 1;
    }
  }

  // Experiments: resolve the unknowns the survey can resolve from the repository itself, a few per tick, spread
  // across systems, concurrently. A divergence the code establishes becomes a grounded engineering assignment.
  const maxInvestigate = Math.max(0, Number(arg('investigate') ?? 0));
  if (maxInvestigate > 0) {
    const { investigate } = await import('./investigate.ts');
    const { settle } = await import('./assignment.ts');
    const experiments = assignments.filter((a) => a.route === 'EXPERIMENT' && experimentDue(memory, memoryKey(a.system, a.intendedOutcome)));
    const bySystem = new Map<string, AssignmentRecord[]>();
    for (const a of experiments) bySystem.set(a.system, [...(bySystem.get(a.system) ?? []), a]);
    const picked: AssignmentRecord[] = [];
    for (let round = 0; picked.length < maxInvestigate && round < 20; round += 1) {
      for (const list of bySystem.values()) if (list[round] && picked.length < maxInvestigate) picked.push(list[round]!);
    }
    const done = await pool(picked, 3, async (a) => {
      const t0 = Date.now();
      const spec = SYSTEMS.find((x) => x.name === a.system)!;
      // An experiment that could not conclude before is retried with a larger budget, not repeated unchanged.
      const before = memory.experiments[memoryKey(a.system, a.intendedOutcome)];
      const c = await investigate(a.intendedOutcome, `${a.governingObjective}\nImplementation: ${codeIndex(spec, '.', 60).join(', ')}`, process.cwd(), chat, 16 + 8 * (before?.tries ?? 0));
      return { a, c, minutes: Math.round((Date.now() - t0) / 6000) / 10 };
    });
    for (const { a, c, minutes } of done) {
      const i = assignments.indexOf(a);
      // An experiment answers a question; it never counts as a correction or as verified behaviour. HOLDS is
      // component evidence (the code implements it and a test exercises it) — whether production fulfils the
      // responsibility is a separate question (release 02, §12: implementation and passing component tests are not
      // system behaviour).
      const outcome = c.status === 'NOT_DETERMINABLE' ? 'BLOCKED' : 'RESOLVED';
      const label = c.status === 'HOLDS' ? 'IMPLEMENTED AND COMPONENT-TESTED (production behaviour not established)' : c.status;
      assignments[i] = settle(a, { outcome, durationMinutes: minutes, evidence: `${label}${c.downgraded ? ` (${c.downgraded})` : ''}: ${c.evidence} tests ${JSON.stringify(c.tests)} citations ${c.citations.join(', ')}`.slice(0, 1500), at: new Date().toISOString() });
      console.log(`ENGINEERING-EXPERIMENT ${JSON.stringify({ id: a.id, system: a.system, responsibility: a.intendedOutcome, minutes, ...c })}`);
      const key = memoryKey(a.system, a.intendedOutcome);
      memory.experiments[key] = { status: c.status, at: new Date().toISOString(), tries: (memory.experiments[key]?.tries ?? 0) + 1, run: process.env['GITHUB_RUN_ID'] ?? 'local' };
      if (c.status === 'DIVERGES' && c.ownerPaths.length && c.mechanism.trim().length >= 20) {
        const spec = SYSTEMS.find((x) => x.name === a.system)!;
        const files = codeIndex(spec);
        assignments.push(
          assignmentOf(spec, a.governingObjective, {
            responsibility: a.intendedOutcome,
            status: 'NOT_FULFILLED',
            evidence: `investigation ${a.id}: ${c.evidence} (tests ${c.tests.map((t) => `${t.file} ${t.passed ? 'passes' : 'FAILS'}`).join('; ') || 'none'}; citations ${c.citations.join(', ')})`,
            divergence: c.evidence,
            mechanism: c.mechanism,
            correction: `Correct the mechanism: ${c.mechanism}`,
            verification: `${a.intendedOutcome} — shown by a test that fails before the change and passes after it`,
            ownerPaths: c.ownerPaths,
            knownAs: null,
          }, [...files, ...c.ownerPaths], null),
        );
      }
    }
  }

  // Follow-up (§11): what was commissioned earlier is read back from Brain — Factory's status, the pull request,
  // the improvement loop's decision — and an attempt that failed or needs another is commissioned again with what
  // was learned, never repeated unchanged. Verified only when Brain's own measurement kept it.
  const { delegate: delegateFollowUp } = await import('./watch.ts');
  for (const b of brain?.parked ?? []) console.log(`ENGINEERING-PARKED ${JSON.stringify(b)}`);
  for (const o of brain?.followUp ?? []) {
    const entry = Object.entries(memory.commissioned).find(([, c]) => c.candidateId === o.candidateId);
    if (!entry) continue;
    const [key, c] = entry;
    const failed = ['NEW_ATTEMPT', 'CHANGE_STRATEGY'].includes(o.next) || o.factory?.status === 'FAILED' || ['REVERTED', 'REJECTED', 'KEPT_NO_EFFECT'].includes(o.decision ?? '');
    // Verified is Brain's own RESOLVED (kept AND the measured metric improved), admitted at VERIFY: a KEPT decision
    // alone can rest on a proxy metric, and a merge or deploy is never it (release 03 §3, bypass inventory).
    const verified = o.status === 'RESOLVED' && admit(followUpRecord(o, c, 'VERIFY'), 'VERIFY').ok;
    let action = 'WAIT';
    let result: unknown = null;
    // A stage parked for a person is not waiting on time: name the bin and why it stopped, so the cause is routed.
    const binId = /\b(bin_[0-9a-f]{20})\b/.exec(o.factory?.detail ?? '')?.[1] ?? null;
    const parkedBin = binId ? (brain?.parked ?? []).find((b) => b.id === binId) ?? null : null;
    if (!verified && !failed && o.next === 'UNBLOCK') action = parkedBin ? 'PARKED' : 'BLOCKED';
    if (verified) action = 'VERIFIED';
    else if (failed && (c.attempts ?? 1) < 3 && process.env['FLY_API_TOKEN'] && !admit(followUpRecord(o, c, 'DISPATCH'), 'DISPATCH').ok) action = 'REFUSED_AT_DISPATCH';
    else if (failed && (c.attempts ?? 1) < 3 && process.env['FLY_API_TOKEN']) {
      action = 'RECOMMISSIONED';
      result = delegateFollowUp({
        caseId: `asg-followup-${o.candidateId}`,
        title: (c.title ?? o.title).slice(0, 160),
        problem: `${c.title ?? o.title}\nAn earlier attempt (${o.candidateId}) did not achieve it: ${o.sentence} ${o.factory?.detail ?? ''} ${o.decisionReason ?? ''}`.slice(0, 3000),
        evidence: `${o.candidateId}: status ${o.status}, next ${o.next}, factory ${o.factory?.status ?? 'none'}${o.factory?.prUrl ? ` ${o.factory.prUrl}` : ''}, decision ${o.decision ?? 'none'}`,
        cause: null,
        ownerPaths: [],
        acceptance: `The earlier attempt's failure (${o.next}) does not recur and the intended outcome holds on production.`,
        attempts: (c.attempts ?? 1) + 1,
        runId: process.env['GITHUB_RUN_ID'] ?? 'local',
      });
      const cid = result && typeof (result as Record<string, unknown>)['candidateId'] === 'string' ? ((result as Record<string, unknown>)['candidateId'] as string) : c.candidateId;
      memory.commissioned[key] = { ...c, candidateId: cid ?? null, attempts: (c.attempts ?? 1) + 1, status: 'RECOMMISSIONED', at: new Date().toISOString() };
    } else if (failed) action = 'EXHAUSTED';
    memory.commissioned[key] = { ...memory.commissioned[key]!, status: action === 'WAIT' ? `${o.status}/${o.next}` : action };
    console.log(`ENGINEERING-FOLLOW-UP ${JSON.stringify({ key, candidateId: o.candidateId, status: o.status, next: o.next, factory: o.factory, decision: o.decision, action, parked: parkedBin, result })}`);
  }

  // Dispatch: the record is the gate. A refused assignment is printed with what it lacks and not dispatched.
  const maxCommission = Math.max(0, Number(arg('commission') ?? 0));
  let commissioned = 0;
  const refused: { id: string; refused: string[] }[] = [];
  const { delegate } = await import('./watch.ts');
  for (const a of assignments) {
    const gate = admit(a, 'DISPATCH');
    if (!gate.ok) {
      refused.push({ id: a.id, refused: gate.refused });
      console.log(`ENGINEERING-ASSIGNMENT ${JSON.stringify({ ...a, progress: 'REFUSED AT DISPATCH: record incomplete', blockers: gate.refused })}`);
      continue;
    }
    let dispatched: unknown = null;
    const ckey = a.discovery.knownAs ?? memoryKey(a.system, a.intendedOutcome);
    if (a.route === 'FACTORY' && commissioned < maxCommission && process.env['FLY_API_TOKEN'] && !memory.commissioned[ckey]) {
      dispatched = delegate({
        caseId: a.id,
        title: `${a.system}: ${a.problem}`.slice(0, 160),
        problem: `${a.problem}\nGoverning objective: ${a.governingObjective}`.slice(0, 3000),
        evidence: a.evidence,
        cause: null,
        ownerPaths: a.ownerPaths ?? [],
        acceptance: a.acceptance,
        attempts: 2,
        runId: process.env['GITHUB_RUN_ID'] ?? 'local',
      });
      commissioned += 1;
      const cid = dispatched && typeof (dispatched as Record<string, unknown>)['candidateId'] === 'string' ? ((dispatched as Record<string, unknown>)['candidateId'] as string) : null;
      memory.commissioned[ckey] = { at: new Date().toISOString(), run: process.env['GITHUB_RUN_ID'] ?? 'local', result: JSON.stringify(dispatched).slice(0, 300), candidateId: cid, attempts: 1, title: `${a.system}: ${a.problem}`.slice(0, 160), status: 'COMMISSIONED' };
    }
    console.log(`ENGINEERING-ASSIGNMENT ${JSON.stringify({ ...a, progress: dispatched ? 'DISPATCHED to Factory' : a.progress, results: dispatched ? [{ outcome: 'PENDING', durationMinutes: null, evidence: JSON.stringify(dispatched).slice(0, 400), at: new Date().toISOString() }] : [] })}`);
  }
  const remembered = writeMemory(memory);
  const understood = results.filter((r) => r.parsed).length;
  console.log(
    `ENGINEERING-SURVEY-SUMMARY ${JSON.stringify({
      systems: results.length,
      understood,
      lane: { ...lanes, sent: guard.sent, skipped: guard.skipped, breaker: guard.open ? `OPEN: ${guard.openReason}` : 'closed' },
      minutes: Math.round((Date.now() - started) / 600) / 100,
      assignments: assignments.length,
      discoveries: totals,
      byRoute: assignments.reduce<Record<string, number>>((m, a) => ((m[a.route] = (m[a.route] ?? 0) + 1), m), {}),
      refusedAtDispatch: refused.length,
      commissioned,
      memory: { remembered, experiments: Object.keys(memory.experiments).length, commissioned: Object.keys(memory.commissioned).length },
    })}`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.log(`ENGINEERING-SURVEY-FAILED ${String((e as Error)?.message ?? e).slice(0, 400)}`);
    process.exit(1);
  });
}
