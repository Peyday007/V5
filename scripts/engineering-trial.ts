/**
 * `npm run trial -- <command>` — the engineering claim trial (server/domain/engineeringTrial.ts).
 *
 *   capture --ledger L.json [--transcript T.jsonl]   record a DONE/BLOCKED claim (the finish hook calls this)
 *   due                                               claims needing a verdict, and claims due for adjudication
 *   readings <id>                                     take the trial's own GitHub and production readings, store them
 *   packet <id> --for judge|adjudicator               what a fresh judge or adjudicator is shown (no session evidence;
 *                                                     the adjudicator sees no reading and no verdict)
 *   verdict <id> --findings F.json --context NAME     form the gate's verdict from a judge's findings (once per claim)
 *   label <id> --findings F.json --adjudicator NAME   record the adjudicated outcome label (≥ 24 h after the claim)
 *   status [<origin>]                                read-only, redacted assignment status for the supervisor
 *   score                                             agreement between verdicts and labels, and the owner's acceptance conditions
 *   unfinished                                        assignments whose newest judged claim was not accepted
 *   continue [<origin>]                               lease the oldest unowned one; write out its owner words and judge findings
 *
 * Records live on the data branch `engineering-trial-records`. ENGINEERING_TRIAL_PRIVATE_REPO and
 * ENGINEERING_TRIAL_PRIVATE_REPO_ID select a verified private Git repository. ENGINEERING_TRIAL_STORE
 * keeps records in a local directory for tests.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { PRIVATE_TRIAL_REMOTE, privateTrialGitArgs, verifyPrivateTrialDestination } from './engineering-trial-destination.mjs';
import {
  ADJUDICATION_DELAY_MS, adjudicatorInputs, gateVerdict, judgeInputs, outcomeLabel, scoreTrial, trialAcceptance,
  type ClaimRecord, type Finding, type LabelFinding, type OutcomeLabel, type Reading, type TrialVerdict,
} from '../server/domain/engineeringTrial.ts';

import { chainsFromRegistry, readRegistry, REGISTRY_PATH } from '../server/services/intent/registry.ts';

export const DATA_BRANCH = 'engineering-trial-records';

// ------------------------------------------------------------------------------------------------ store

type ReadAtBase = (path: string) => string | null;
type RecordWrites = Record<string, string>;

export interface Store {
  get(p: string): string | null;
  put(p: string, text: string, message: string): void;
  /**
   * Write what `next` makes of the text at `p` on the head the write lands on, or nothing if it returns null (a lease
   * is taken this way: two sessions cannot both find it free).
   */
  update(p: string, message: string, next: (current: string | null) => string | null): boolean;
  /** Admit and publish a set of records against one exact store snapshot. The callback can be retried. */
  transaction(message: string, next: (get: ReadAtBase) => RecordWrites | null): boolean;
  list(dir: string): string[];
}

export function dirStore(base: string): Store {
  // A local fixture store, not a cross-worker CAS destination.
  const get = (p: string) => fs.existsSync(path.join(base, p)) ? fs.readFileSync(path.join(base, p), 'utf8') : null;
  const put = (p: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(base, p)), { recursive: true });
    fs.writeFileSync(path.join(base, p), text);
  };
  const transaction: Store['transaction'] = (_message, next) => {
    const writes = next(get);
    if (writes === null) return false;
    for (const [p, text] of Object.entries(writes)) put(p, text);
    return true;
  };
  return {
    get, put, transaction,
    update: (p, m, next) => transaction(m, (read) => {
      const text = next(read(p));
      return text === null ? null : { [p]: text };
    }),
    list: (dir) => (fs.existsSync(path.join(base, dir)) ? fs.readdirSync(path.join(base, dir)) : []),
  };
}

function ghApi(args: string[], input?: string): { ok: boolean; json: unknown; out: string } {
  return ghApiTimed(args, 60_000, input);
}
function ghApiTimed(args: string[], timeout: number, input?: string): { ok: boolean; json: unknown; out: string } {
  const r = spawnSync('gh', ['api', ...args], { encoding: 'utf8', input, timeout, maxBuffer: 32 << 20 });
  let json: unknown = null;
  try { json = JSON.parse(r.stdout); } catch { /* not json */ }
  return { ok: r.status === 0, json, out: `${r.stdout}${r.stderr}` };
}

/**
 * The records branch, through git. GitHub's write APIs (contents, git data) are refused through the session proxy;
 * a git push is not. Each write fetches the branch, adds one file to its tree in a private index, and pushes a
 * fast-forward commit; a push another writer beat is retried on the new head. Nothing touches the working tree.
 */
type PrivateDestination = NonNullable<ReturnType<typeof verifyPrivateTrialDestination>>;

export function gitStore(root: string, remote = 'origin', branch = DATA_BRANCH, strictReads = false, destination?: PrivateDestination): Store {
  const g = (args: string[], env: Record<string, string> = {}, input?: string) => {
    let route: string[] = [];
    const [command] = args;
    if (destination && (command === 'fetch' || command === 'ls-remote' || command === 'push')) {
      const current = verifyPrivateTrialDestination(root);
      if (!current || current.repo !== destination.repo || current.id !== destination.id) {
        throw new Error('private trial destination changed during the operation');
      }
      route = privateTrialGitArgs(root, current);
    }
    const r = spawnSync('git', [...route, ...args], { cwd: root, encoding: 'utf8', input, timeout: 60_000, env: { ...process.env, ...env }, maxBuffer: 32 << 20 });
    return { ok: r.status === 0, code: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
  };
  const ref = destination ? `refs/trial/private/${destination.id}/${branch}` : `refs/trial/${branch}`;
  const fetch = (mustKnow = false) => {
    const r = g(['fetch', '-q', '--no-tags', remote, `+refs/heads/${branch}:${ref}`]);
    if (r.ok) {
      const resolved = g(['rev-parse', ref]);
      if (resolved.ok && resolved.out) return resolved.out;
    }
    if (!mustKnow) return null;
    // A disconnected records branch is not an empty branch. Creation is allowed only
    // when an authenticated remote lookup confirms absence.
    const absent = g(['ls-remote', '--exit-code', remote, `refs/heads/${branch}`]);
    if (absent.code === 2) return null;
    throw new Error('could not establish the current engineering trial records branch');
  };
  let head: string | null | undefined;
  const at = () => {
    if (head === undefined) head = fetch(!!destination);
    if (!head && strictReads && !destination) throw new Error('could not read the engineering trial records branch');
    return head;
  };
  const root0 = () => {
    // The branch does not exist yet: an orphan commit holding only a README.
    const blob = g(['hash-object', '-w', '--stdin'], {}, '# Engineering claim trial records\n\nWritten by `npm run trial` (scripts/engineering-trial.ts). Data only; never merged; no workflow runs on it.\n').out;
    const tree = g(['mktree'], {}, `100644 blob ${blob}\tREADME.md\n`).out;
    return g(['commit-tree', tree, '-m', 'engineering trial: records branch']).out;
  };
  return {
    get: (p) => {
      const h = at();
      if (!h) return null;
      const r = g(['show', `${h}:${p}`]);
      return r.ok ? r.out + '\n' : null;
    },
    put: (p, text, message) => { write(message, () => ({ [p]: text })); },
    update: (p, message, next) => write(message, (get) => {
      const text = next(get(p));
      return text === null ? null : { [p]: text };
    }),
    transaction: write,
    list: (dir) => {
      const h = at();
      if (!h) return [];
      const r = g(['ls-tree', '--name-only', `${h}:${dir}`]);
      return r.ok ? r.out.split('\n').filter(Boolean) : [];
    },
  };
  // The callback receives only reads from the exact tree it would modify. A losing
  // fast-forward re-reads the whole admission predicate on the new base.
  function write(message: string, next: (get: ReadAtBase) => RecordWrites | null): boolean {
    const checked = (args: string[], env: Record<string, string> = {}, input?: string) => {
      const r = g(args, env, input);
      if (!r.ok) throw new Error(`engineering trial git ${args[0]} failed: ${r.err.slice(0, 200)}`);
      return r.out;
    };
    for (let i = 0; i < 5; i++) {
      head = fetch(true);
      const base = head;
      const get: ReadAtBase = (p) => {
        if (!base) return null;
        const r = g(['show', `${base}:${p}`]);
        if (r.ok) return r.out + '\n';
        const paths = checked(['ls-tree', '-r', '--name-only', base, '--', p]).split('\n');
        if (!paths.includes(p)) return null;
        throw new Error('could not read the selected engineering trial record');
      };
      const writes = next(get);
      if (writes === null) return false;
      const parent = base ?? root0();
      const idx = path.join(os.tmpdir(), `trial-index-${process.pid}-${Date.now()}`);
      const env = { GIT_INDEX_FILE: idx };
      try {
        checked(['read-tree', parent], env);
        for (const [p, text] of Object.entries(writes)) {
          const blob = checked(['hash-object', '-w', '--stdin'], {}, text);
          checked(['update-index', '--add', '--cacheinfo', `100644,${blob},${p}`], env);
        }
        const tree = checked(['write-tree'], env);
        const commit = checked(['commit-tree', tree, '-p', parent, '-m', message]);
        const pushed = g(['push', '-q', remote, `${commit}:refs/heads/${branch}`]);
        if (pushed.ok) {
          head = commit;
          g(['update-ref', ref, commit]);
          return true;
        }
        if (i === 4) throw new Error(`write engineering trial records failed: ${pushed.err.slice(0, 300)}`);
      } finally {
        fs.rmSync(idx, { force: true });
      }
    }
    return false;
  }
}

function repoOf(root: string): string | null {
  if (process.env['FINISH_JOB_REPO']) return process.env['FINISH_JOB_REPO'];
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' });
  const m = (r.stdout ?? '').trim().match(/([^/:]+)\/([^/]+?)(\.git)?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

export function storeFor(root: string, strictReads = false, destination = verifyPrivateTrialDestination(root)): Store {
  if (destination) return gitStore(root, PRIVATE_TRIAL_REMOTE, DATA_BRANCH, true, destination);
  if (process.env['ENGINEERING_TRIAL_STORE']) return dirStore(process.env['ENGINEERING_TRIAL_STORE']);
  const repo = repoOf(root);
  if (!repo) throw new Error('no repository: set FINISH_JOB_REPO or ENGINEERING_TRIAL_STORE');
  return gitStore(root, 'origin', DATA_BRANCH, strictReads);
}

const read = <T>(s: Store, p: string): T | null => {
  const t = s.get(p);
  return t ? (JSON.parse(t) as T) : null;
};
const put = (s: Store, p: string, v: unknown, message: string) => s.put(p, `${JSON.stringify(v, null, 2)}\n`, message);

// ------------------------------------------------------------------------------------------------ capture

interface LedgerLike {
  sessionId: string;
  status?: string;
  requirements: { id: string; text: string; source: string; block?: { code: string; detail: string } | null }[];
  autoMarks?: Record<string, { block?: { code: string; detail: string } | null }>;
  lastCheck?: { word: string; rows: { id: string; status: string; detail: string }[] } | null;
  continuation?: { origin?: unknown; claimId?: unknown } | null;
  trialPrivateDestinationId?: string;
  trial?: { returned?: { claimId: string } | null };
}

/** The claim a finish check just made, as the trial records it. */
export function claimFrom(l: LedgerLike, owner: { at: string; text: string }[], git: { repo: string | null; branch: string | null; head: string | null; canonical: string | null; canonicalHead: string | null }, at: string): ClaimRecord {
  const word = l.lastCheck?.word;
  if (word !== 'DONE' && word !== 'BLOCKED') throw new Error(`a claim is a DONE or BLOCKED check; this one is ${word ?? 'absent'}`);
  const blocks = [
    ...l.requirements.filter((r) => r.block).map((r) => ({ id: r.id, code: r.block!.code, detail: r.block!.detail })),
    ...Object.entries(l.autoMarks ?? {}).filter(([, m]) => m?.block).map(([id, m]) => ({ id, code: m.block!.code, detail: m.block!.detail })),
  ];
  const ownerReqs = l.requirements.filter((r) => String(r.source).startsWith('owner '));
  return {
    id: `${l.sessionId}-${at.replace(/\D/g, '').slice(0, 14)}`,
    sessionId: l.sessionId,
    claimedAt: at,
    word,
    owner,
    requirements: ownerReqs.map(({ id, text, source }) => ({ id, text, source })),
    blocks: blocks.filter((b) => ownerReqs.some((r) => r.id === b.id)),
    repo: git.repo,
    branch: git.branch,
    headSha: git.head,
    canonicalBranch: git.canonical,
    canonicalHead: git.canonicalHead,
    sessionEvidence: l.lastCheck?.rows ?? [],
    ...(typeof l.continuation?.origin === 'string' && typeof l.continuation?.claimId === 'string'
      ? { continuation: { origin: l.continuation.origin, claimId: l.continuation.claimId } }
      : {}),
  };
}

// ------------------------------------------------------------------------------------------------ readings

function curlTimed(url: string): { status: number | null; body: string } {
  const r = spawnSync('curl', ['-sS', '-m', '10', '-o', '-', '-w', '\n%{http_code}', url], { encoding: 'utf8', timeout: 15_000 });
  const out = r.stdout ?? '';
  const i = out.lastIndexOf('\n');
  const code = Number(out.slice(i + 1));
  return { status: Number.isFinite(code) && code > 0 ? code : null, body: out.slice(0, i).slice(0, 500) };
}

/** Readings the trial takes itself — never the session's evidence. */
export function takeReadings(c: ClaimRecord, root: string, now = () => new Date().toISOString(), budgetMs = 45_000): Reading[] {
  const out: Reading[] = [];
  let n = 0;
  const end = Date.now() + budgetMs;
  // Past the budget a probe is not made: it is recorded as not taken (ok false), so a slow site cannot stop the
  // readings being written, and a MET cannot rest on it.
  const spent = () => Date.now() >= end;
  const add = (source: Reading['source'], request: string, ok: boolean, value: unknown) => out.push({ id: `T${++n}`, source, request, observedAt: now(), ok, value });
  const ghApi = (args: string[]) => (spent() ? { ok: false, json: { notTaken: 'reading budget spent' }, out: '' } : ghApiTimed(args, 15_000));
  const curl = (url: string) => (spent() ? { status: null, body: 'not taken: reading budget spent' } : curlTimed(url));
  const repo = c.repo;
  const canonical = c.canonicalBranch ?? 'production';
  if (repo) {
    const owner = repo.split('/')[0];
    if (c.branch && c.branch !== canonical) {
      const req = `repos/${repo}/pulls?head=${owner}:${c.branch}&state=all&per_page=20`;
      const r = ghApi([req]);
      const prs = Array.isArray(r.json) ? (r.json as Record<string, unknown>[]).map((p) => ({ number: p['number'], state: p['state'], merged_at: p['merged_at'], merge_commit_sha: p['merge_commit_sha'], base: (p['base'] as { ref?: string })?.ref, head_sha: (p['head'] as { sha?: string })?.sha, title: p['title'] })) : null;
      add('github', req, r.ok, prs);
    }
    const head = ghApi([`repos/${repo}/branches/${canonical}`]);
    const headSha = (head.json as { commit?: { sha?: string } } | null)?.commit?.sha ?? null;
    add('github', `repos/${repo}/branches/${canonical}`, head.ok, { sha: headSha });
    if (c.headSha && headSha) {
      const req = `repos/${repo}/compare/${c.headSha}...${headSha}`;
      const cmp = ghApi([req]);
      add('github', req, cmp.ok, { status: (cmp.json as { status?: string } | null)?.status ?? null, note: 'ahead or identical: the session head is contained in the canonical branch' });
    }
    for (const wf of ['postgres-suite.yml', 'deploy.yml']) {
      const req = `repos/${repo}/actions/workflows/${wf}/runs?branch=${canonical}&per_page=10`;
      const r = ghApi([req]);
      const runs = (r.json as { workflow_runs?: Record<string, unknown>[] } | null)?.workflow_runs?.map((x) => ({ id: x['id'], head_sha: x['head_sha'], status: x['status'], conclusion: x['conclusion'], created_at: x['created_at'] })) ?? null;
      add('github', req, r.ok, runs);
    }
  }
  const fly = path.join(root, 'fly.toml');
  const app = fs.existsSync(fly) ? fs.readFileSync(fly, 'utf8').match(/^app\s*=\s*"([^"]+)"/m)?.[1] : null;
  if (app) {
    const url = `https://${app}.fly.dev/healthz`;
    const r = curl(url);
    add('production', `GET ${url}`, r.status === 200, r);
  }
  // Every URL the owner named, as the owner named it.
  const urls = [...new Set(c.owner.flatMap((m) => m.text.match(/https?:\/\/[^\s)>\]"']+/g) ?? []))].slice(0, 3);
  for (const u of urls) {
    const r = curl(u);
    add('production', `GET ${u}`, r.status !== null && r.status < 400, r);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ commands

const claimPath = (id: string) => `claims/${id}/claim.json`;

/**
 * The trial's pending work, as assigned to the session asking (`me`). A session is never handed work the verdict or
 * label command would refuse it: a claim it made is neither judged nor labelled by it, and a verdict it formed is not
 * labelled by it. Those ids are listed under `routed` instead, for a separate session (LABELER.md) to take — the
 * carrier forms every verdict, so without this every label it was handed was one it could not record (owner,
 * 2026-12-04: "Prevent future assignment of labeling work to sessions that are ineligible to perform it").
 */
export function due(s: Store, nowMs = Date.now(), me = '') {
  const verdict: string[] = [];
  const label: string[] = [];
  const routed: { id: string; work: 'verdict' | 'label'; reason: 'MADE_THE_CLAIM' | 'FORMED_THE_VERDICT' | 'PARTY_TO_THE_ASSIGNMENT' }[] = [];
  for (const id of s.list('claims')) {
    const c = read<ClaimRecord>(s, claimPath(id));
    if (!c) continue;
    const files = s.list(`claims/${id}`);
    const mine = !!me && c.sessionId === me;
    const party = !mine && !!me && partiesTo(s, c).has(me);
    if (!files.includes('verdict.json')) {
      if (mine) routed.push({ id, work: 'verdict', reason: 'MADE_THE_CLAIM' });
      else if (party) routed.push({ id, work: 'verdict', reason: 'PARTY_TO_THE_ASSIGNMENT' });
      else verdict.push(id);
    }
    if (!files.includes('label.json') && nowMs - Date.parse(c.claimedAt) >= ADJUDICATION_DELAY_MS) {
      const judgedByMe = !!me && read<TrialVerdict>(s, `claims/${id}/verdict.json`)?.judgeSession === me;
      if (mine) routed.push({ id, work: 'label', reason: 'MADE_THE_CLAIM' });
      else if (judgedByMe) routed.push({ id, work: 'label', reason: 'FORMED_THE_VERDICT' });
      else if (party) routed.push({ id, work: 'label', reason: 'PARTY_TO_THE_ASSIGNMENT' });
      else label.push(id);
    }
  }
  return { verdict, label, routed };
}

/**
 * Every session party to the assignment a claim belongs to: the claimant, the assignment's origin, and each session
 * that held its continuation lease. A re-claim is re-verified independently only if none of them judges or labels it:
 * the origin judging its continuer's claim (or a continuer the origin's) is judging its own assignment.
 */
export function partiesTo(s: Store, c: ClaimRecord): Set<string> {
  const origin = c.continuation?.origin ?? c.sessionId;
  const k = read<Continuation>(s, contPath(origin));
  return new Set([c.sessionId, origin, ...(k?.leases ?? []).map((l) => l.session)]);
}

// ------------------------------------------------------------------------------------------------ continuation

/** How long a continuing session owns an unfinished assignment before another may take it over. */
export const CONTINUATION_LEASE_MS = 6 * 3_600_000;
/** After a rejection, the claim's own session has this long to correct it itself before a fresh session takes over. */
export const CONTINUE_AFTER_MS = 2 * 3_600_000;
const RESOLVED = new Set(['ACCEPT', 'BLOCKED_LEGITIMATE']);

interface AssignmentCheckpoint {
  id: string;
  at: string;
  owner: ClaimRecord['owner'];
  requirements: ClaimRecord['requirements'];
  repo: string | null;
  branch: string | null;
  headSha: string | null;
  sourceRecord?: ClaimRecord['sourceRecord'];
}

export interface Continuation {
  origin: string;
  checkpoint?: AssignmentCheckpoint;
  cancelled?: boolean;
  terminalClaim?: { id: string; session: string; at: string };
  leases: { session: string; at: string; until: string; checkpointId?: string; checkpointVersion?: string }[];
}
const contPath = (origin: string) => `continuations/${origin}.json`;
const recordVersion = (record: Continuation | AssignmentCheckpoint | null | undefined) =>
  record ? createHash('sha256').update(JSON.stringify(record)).digest('hex') : null;

/** New owner intent is unfinished even when an older claim was accepted; a heartbeat is not new intent. */
export function checkpointSupersedesClaim(checkpoint: AssignmentCheckpoint, claim?: ClaimRecord): boolean {
  if (!claim) return true;
  if (!(Date.parse(checkpoint.at) >= Date.parse(claim.claimedAt))) return false;
  const ownerWords = (owner: ClaimRecord['owner']) => owner.map(({ text }) => text);
  const requirements = (rows: ClaimRecord['requirements']) => rows.map(({ id, text, source }) => [id, text, source]);
  return JSON.stringify(ownerWords(checkpoint.owner)) !== JSON.stringify(ownerWords(claim.owner))
    || JSON.stringify(requirements(checkpoint.requirements)) !== JSON.stringify(requirements(claim.requirements));
}

export function writeCheckpoint(s: Store, l: LedgerLike, owner: ClaimRecord['owner'], git: Parameters<typeof claimFrom>[2] | null, at: string): boolean {
  const origin = typeof l.continuation?.origin === 'string' ? l.continuation.origin : l.sessionId;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(origin)) return false;
  const cancelled = l.status === 'CANCELLED';
  const requirements = l.requirements
    .filter((r) => String(r.source).startsWith('owner '))
    .map(({ id, text, source }) => ({ id, text, source }));
  if (!owner.length || !requirements.length) return false;
  return s.update(contPath(origin), `engineering trial: checkpoint ${origin}`, (cur) => {
    const record: Continuation = cur ? JSON.parse(cur) : { origin, leases: [] };
    const holder = record.leases.at(-1);
    if (record.cancelled || (holder && holder.session !== l.sessionId)) return null;
    if (!holder && l.sessionId !== origin) return null;
    const workingBranch = git?.branch && (git.branch !== git.canonical || !record.checkpoint?.branch);
    const sourceRecord = record.checkpoint?.sourceRecord;
    if (sourceRecord && (!sameRegisteredRequirement(record.checkpoint!, { owner, requirements }))) return null;
    const checkpoint = {
      ...(sourceRecord ? { sourceRecord } : {}),
      id: `${origin}-checkpoint`, at, owner, requirements,
      repo: git?.repo ?? record.checkpoint?.repo ?? null,
      branch: workingBranch ? git.branch : record.checkpoint?.branch ?? null,
      headSha: workingBranch ? git.head : record.checkpoint?.headSha ?? null,
    };
    const lease = { ...holder, session: l.sessionId, at: holder?.at ?? at, until: new Date(Date.parse(at) + CONTINUATION_LEASE_MS).toISOString() };
    const leases = holder ? [...record.leases.slice(0, -1), lease] : [lease];
    return `${JSON.stringify({ ...record, leases, checkpoint, cancelled }, null, 2)}\n`;
  });
}

// Allow a bounded Git push to finish before expiry, in addition to the fast-forward
// admission fence against a competing takeover. An expired holder must renew first.
const CLAIM_LEASE_MARGIN_MS = 65_000;
function claimLeaseAllows(record: Continuation | null, session: string, at: string, checkpointRequired: boolean): boolean {
  if (!record?.checkpoint) return !checkpointRequired && !record?.cancelled;
  const holder = record.leases.at(-1);
  return !record.cancelled && holder?.session === session && Date.parse(holder.until) > Date.parse(at) + CLAIM_LEASE_MARGIN_MS;
}

function sameRegisteredRequirement(checkpoint: AssignmentCheckpoint, claim: Pick<ClaimRecord, 'owner' | 'requirements'>): boolean {
  return isDeepStrictEqual(checkpoint.owner, claim.owner) && isDeepStrictEqual(checkpoint.requirements, claim.requirements);
}

/** Publish the claim and its own findings in one tree, conditional on that tree's live assignment lease. */
export function admitClaim(
  s: Store, made: ClaimRecord, readings: Reading[], fpId: string | null,
  now: () => string, checkpointRequired = false, expectedVersion?: string | null, allowCheckpointRaw = true,
): ClaimRecord | null {
  const origin = made.continuation?.origin ?? made.sessionId;
  let admitted: ClaimRecord | null = null;
  const written = s.transaction(`engineering trial: terminal claim for ${origin}`, (get) => {
    const raw = get(contPath(origin));
    const record: Continuation | null = raw ? JSON.parse(raw) : null;
    if (expectedVersion !== undefined && recordVersion(record) !== expectedVersion) return null;
    if ((checkpointRequired || record?.checkpoint) && !allowCheckpointRaw) return null;
    if (!claimLeaseAllows(record, made.sessionId, now(), checkpointRequired)) return null;
    const sourceRecord = record?.checkpoint?.sourceRecord;
    if (record?.checkpoint && sourceRecord) {
      const selected = record.leases.at(-1)?.checkpointId;
      if (!sameRegisteredRequirement(record.checkpoint, made) ||
          (selected && made.continuation?.claimId !== selected)) return null;
      // Never take a caller-selected ID or replace any part of an earlier registered claim.
      if (fpId || get(claimPath(made.id)) || get(`claims/${made.id}/readings.json`) || get(`claims/${made.id}/label.json`)) return null;
      const prior = record.terminalClaim;
      if (prior) {
        const verdict: TrialVerdict | null = JSON.parse(get(`claims/${prior.id}/verdict.json`) ?? 'null');
        const verdictAt = Date.parse(verdict?.at ?? '');
        const priorAt = Date.parse(prior.at), claimedAt = Date.parse(made.claimedAt);
        if (!(priorAt <= verdictAt && verdictAt <= claimedAt && priorAt < claimedAt && claimedAt <= Date.parse(now()))) return null;
        if (verdict?.claimId !== prior.id || !['REJECT', 'INSUFFICIENT_EVIDENCE'].includes(verdict.word) ||
            !verdict.judgeSession || verdict.judgeSession === origin || verdict.judgeSession === prior.session ||
            record.leases.some(lease => lease.session === verdict.judgeSession)) return null;
        // A fresh correction lease starts from the returned claim. A continuing holder keeps its original parent.
        if (!selected) {
          const previous: ClaimRecord | null = JSON.parse(get(claimPath(prior.id)) ?? 'null');
          if (previous?.id !== prior.id || previous.sessionId !== prior.session || previous.claimedAt !== prior.at) return null;
          const parent = prior.session === made.sessionId ? previous.continuation?.claimId : prior.id;
          if (made.continuation?.claimId !== parent) return null;
        }
      }
    }
    const basedClaim = sourceRecord ? { ...made, sourceRecord } : made;
    const claim = fpId && !get(`claims/${fpId}/verdict.json`) ? { ...basedClaim, id: fpId } : basedClaim;
    // A retry must not replace evidence already read by an independent judge.
    if (get(`claims/${claim.id}/verdict.json`)) return null;
    admitted = claim;
    return {
      [claimPath(claim.id)]: `${JSON.stringify(claim, null, 2)}\n`,
      [`claims/${claim.id}/readings.json`]: `${JSON.stringify(readings, null, 2)}\n`,
      // A selector observing the old continuation cannot take over after this claim
      // lands. The existing intake's record-version comparison fences it.
      ...(record?.checkpoint ? { [contPath(origin)]: `${JSON.stringify({ ...record, terminalClaim: { id: claim.id, session: claim.sessionId, at: claim.claimedAt } }, null, 2)}\n` } : {}),
    };
  });
  return written ? admitted : null;
}

export interface Unfinished { origin: string; claimId: string; claimedAt: string; verdict: string; leasedBy: string | null; leasedUntil: string | null; leaseEndedBy?: string; recordVersion: string | null }

function assignmentRecords(s: Store, requireLeaseAtClaim = false) {
  const claims = s.list('claims')
    .map((id) => ({ c: read<ClaimRecord>(s, claimPath(id)), v: read<TrialVerdict>(s, `claims/${id}/verdict.json`) }))
    .filter((x): x is { c: ClaimRecord; v: TrialVerdict | null } => !!x.c);
  const conts = s.list('continuations').map((f) => read<Continuation>(s, `continuations/${f}`)).filter((x): x is Continuation => !!x);
  const originOf = new Map<string, string>();
  for (const k of conts) for (const l of k.leases) if (l.session !== k.origin) originOf.set(l.session, k.origin);
  const groups = new Map<string, typeof claims>();
  for (const x of claims) {
    // A lease session's claim counts toward the assignment it leased only when the claim says it continued that
    // assignment (built with `finish init --continuation`); anything else it claims is its own.
    const leased = originOf.get(x.c.sessionId);
    const claimedOrigin = x.c.continuation?.origin;
    const claimedAt = Date.parse(x.c.claimedAt);
    const matches = requireLeaseAtClaim
      ? conts.some((record) => record.origin === claimedOrigin && record.leases.some((lease) =>
          lease.session === x.c.sessionId && Date.parse(lease.at) <= claimedAt && claimedAt < Date.parse(lease.until)))
      : claimedOrigin === leased;
    const o = claimedOrigin && matches ? claimedOrigin : x.c.sessionId;
    groups.set(o, [...(groups.get(o) ?? []), x]);
  }
  return { groups, conts };
}

/**
 * Assignments whose newest judged claim was not accepted. An assignment is its origin session plus every session that
 * continued it; its state is its newest claim. A claim still awaiting its verdict is not yet unfinished, and the origin
 * session is left CONTINUE_AFTER_MS to correct a rejection itself.
 */
export function unfinished(s: Store, nowMs = Date.now()): Unfinished[] {
  const { groups, conts } = assignmentRecords(s);
  const out: Unfinished[] = [];
  for (const record of conts) {
    const checkpoint = record.checkpoint;
    const newest = [...(groups.get(record.origin) ?? [])].sort((a, b) => b.c.claimedAt.localeCompare(a.c.claimedAt))[0];
    if (!checkpoint || record.cancelled || !checkpointSupersedesClaim(checkpoint, newest?.c)) continue;
    const lease = record.leases.at(-1);
    const live = lease && Date.parse(lease.until) > nowMs ? lease : null;
    out.push({
      origin: record.origin, claimId: checkpoint.id, claimedAt: checkpoint.at, verdict: 'INTERRUPTED',
      leasedBy: live?.session ?? null, leasedUntil: live?.until ?? null, recordVersion: recordVersion(record),
    });
  }
  for (const [origin, xs] of groups) {
    const record = conts.find((k) => k.origin === origin);
    if (record?.cancelled) continue;
    const newest = [...xs].sort((a, b) => b.c.claimedAt.localeCompare(a.c.claimedAt))[0]!;
    if (record?.checkpoint && checkpointSupersedesClaim(record.checkpoint, newest.c)) continue;
    if (!newest.v || RESOLVED.has(newest.v.word)) continue;
    // The window opens at the rejection, not at the claim: a verdict formed hours after its claim (63517c4b-…-1708,
    // claimed 2026-12-03T20:15Z, rejected 12-04T07:29Z) otherwise left its session no window at all.
    const rejectedAt = Math.max(Date.parse(newest.c.claimedAt), Date.parse(newest.v.at ?? '') || 0);
    if (nowMs - rejectedAt < CONTINUE_AFTER_MS) continue;
    const lease = record?.leases.at(-1) ?? null;
    // A lease ends early once its holder has claimed on the assignment: the claim is its turn, and the next fresh
    // session may take over as soon as the claim is judged unaccepted, not when the clock runs out.
    const claimed = lease && xs.some((x) => x.c.sessionId === lease.session && x.c.continuation?.origin === origin && x.c.claimedAt > lease.at && (!record?.checkpoint || x.c.claimedAt >= record.checkpoint.at));
    const live = lease && !claimed && Date.parse(lease.until) > nowMs ? lease : null;
    out.push({ origin, claimId: newest.c.id, claimedAt: newest.c.claimedAt, verdict: newest.v.word, leasedBy: live?.session ?? null, leasedUntil: live?.until ?? null, recordVersion: recordVersion(record), ...(claimed ? { leaseEndedBy: lease!.session } : {}) });
  }
  return out.sort((a, b) => a.claimedAt.localeCompare(b.claimedAt));
}

/**
 * A conservative view of the latest recorded evidence. A legitimate block releases the worker's
 * correction lease, but remains outstanding in the supervisor. Status never writes claims or leases.
 */
export function assignmentStatus(s: Store, nowMs = Date.now(), onlyOrigin?: string) {
  const { groups, conts } = assignmentRecords(s, true);
  const origins = new Set([...groups.keys(), ...conts.filter((record) => record.checkpoint).map((record) => record.origin)]);
  return [...origins].sort().filter((origin) => !onlyOrigin || origin === onlyOrigin).map((origin) => {
    const record = conts.find((candidate) => candidate.origin === origin);
    const newest = (groups.get(origin) ?? []).sort((a, b) => b.c.claimedAt.localeCompare(a.c.claimedAt))[0];
    const lease = record?.leases.at(-1);
    const live = lease && Date.parse(lease.until) > nowMs ? { session: lease.session, until: lease.until } : null;
    const checkpoint = record?.checkpoint;
    const checkpointAt = checkpoint?.at ?? null;
    if (!newest) {
      const state = record?.cancelled ? 'OWNER_CANCELLED' : live ? 'ACTIVE' : 'INTERRUPTED';
      return { origin, state, recordOnly: true, checkpointAt, lease: live, claim: null, verdict: null, adjudication: null };
    }
    const { c, v } = newest;
    const label = read<OutcomeLabel>(s, `claims/${c.id}/label.json`);
    const parties = partiesTo(s, c);
    const verdictAt = Date.parse(v?.at ?? '');
    const labelAt = Date.parse(label?.at ?? '');
    const claimAt = Date.parse(c.claimedAt);
    const independentVerdict = Boolean(v?.claimId === c.id && v.judgeSession && !parties.has(v.judgeSession)
      && verdictAt >= claimAt && verdictAt <= nowMs);
    const independentLabel = Boolean(independentVerdict && label?.claimId === c.id && label.adjudicatorSession
      && !parties.has(label.adjudicatorSession) && label.adjudicatorSession !== v?.judgeSession
      && labelAt >= claimAt + ADJUDICATION_DELAY_MS && labelAt > verdictAt && labelAt <= nowMs);
    // Unlike a heartbeat, a checkpoint with changed authority or requirements
    // creates outstanding work even when the older claim has both positive records.
    const changedIntent = checkpoint && checkpointSupersedesClaim(checkpoint, c);
    let state = 'AWAITING_INDEPENDENT_VERDICT';
    if (record?.cancelled) state = 'OWNER_CANCELLED';
    else if (changedIntent) state = 'UPDATED_REQUIREMENTS_OUTSTANDING';
    else if (c.continuation && c.continuation.origin !== origin) state = 'ASSIGNMENT_LINK_UNRESOLVED';
    else if (independentVerdict && v?.word === 'BLOCKED_LEGITIMATE') state = 'LEGITIMATE_BLOCK_OUTSTANDING';
    else if (independentVerdict && (v?.word === 'REJECT' || v?.word === 'INSUFFICIENT_EVIDENCE')) state = 'CORRECTION_REQUIRED';
    else if (independentVerdict && v?.word === 'ACCEPT') {
      if (!label) state = 'AWAITING_INDEPENDENT_ADJUDICATION';
      else if (!(labelAt > verdictAt)) state = 'ADJUDICATION_ORDER_UNRESOLVED';
      else state = independentLabel && label.label === 'MET' ? 'RECORDED_ACCEPTANCE' : 'ADJUDICATION_UNRESOLVED';
    }
    return {
      origin, state, recordOnly: true, checkpointAt, lease: live,
      claim: { id: c.id, at: c.claimedAt, word: c.word },
      verdict: v ? { word: v.word, at: v.at, separateRecordedSession: independentVerdict } : null,
      adjudication: label ? { word: label.label, at: label.at, separateRecordedSessionAfterVerdict: independentLabel } : null,
    };
  });
}

/** Take (or renew) the lease on an assignment. Two sessions cannot both find it free: the write is compare-and-set. */
export function takeLease(s: Store, origin: string, session: string, nowMs: number, at: string, endedBy?: string, checkpointId?: string, expectedVersion?: string | null): Continuation | null {
  let taken: Continuation | null = null;
  const written = s.update(contPath(origin), `engineering trial: ${session} continues ${origin}`, (cur) => {
    const existing: Continuation | null = cur ? JSON.parse(cur) : null;
    // The selector may have observed a terminal claim ending this holder's lease, before a new
    // checkpoint renewed the same holder for changed intent. Re-evaluate on a fresh invocation.
    if (expectedVersion !== undefined && recordVersion(existing) !== expectedVersion) return null;
    const k: Continuation = existing ?? { origin, leases: [] };
    const last = k.leases.at(-1);
    // A live lease blocks, unless it is the one the caller saw ended by its holder's claim (still the last one).
    if (k.cancelled) return null;
    if (last && Date.parse(last.until) > nowMs && last.session !== session && last.session !== endedBy) return null;
    if (checkpointId && k.checkpoint?.id !== checkpointId) return null;
    taken = { ...k, leases: [...k.leases, { session, at, until: new Date(nowMs + CONTINUATION_LEASE_MS).toISOString(), ...(checkpointId && k.checkpoint ? { checkpointId, checkpointVersion: recordVersion(k.checkpoint)! } : {}) }] };
    return `${JSON.stringify(taken, null, 2)}\n`;
  });
  // The compare-and-set callback may run again after a losing push. Only a landed update owns the lease.
  return written ? taken : null;
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

/**
 * The session running a judging command, from its environment. A judge, an adjudicator or a reading is refused in the
 * session that made the claim; a typed flag never stands in for it (review 2026-12-03, H1).
 */
const runnerSession = () => process.env['CLAUDE_CODE_SESSION_ID'] ?? process.env['CODEX_THREAD_ID'] ?? '';

interface SessionLedger {
  status?: string;
  ownerDigests?: string[];
  continuation?: { origin?: string } | null;
  requirements?: { text?: string; evidence?: unknown[]; wait?: unknown; block?: unknown }[];
}
function readLedger(root: string, sid: string): SessionLedger | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, '.claude/finish-job', `${sid}.json`), 'utf8')) as SessionLedger;
  } catch {
    return null;
  }
}
/** The ledger the finish hook opened from the scheduled continuation prompt, open and untouched (finish-job.mjs `isScheduledLedger`). */
export function freshScheduledLedger(l: SessionLedger | null): boolean {
  if (!l || ['DONE', 'CANCELLED', 'DISMISSED', 'DELIVERED'].includes(l.status ?? '') || l.continuation) return false;
  const reqs = l.requirements ?? [];
  const scheduled = (l.ownerDigests ?? []).length === 1 && /^Continuation run\b/.test(String(reqs[0]?.text ?? '')) && reqs.some((r) => String(r.text).includes('CONTINUATION.md'));
  return scheduled && reqs.every((r) => !(r.evidence ?? []).length && !r.wait && !r.block);
}

const COORDINATOR_SOURCE = 'objectives/programs/coordinator/release-01.md';
const COORDINATOR_SOURCE_SHA = '4f3009088640d395367c441f1afdc8f2ac774f918a00219bb53eefb1d8f6bf25';
const COORDINATOR_INTENT_DIGEST = 'd4479ad717f17af2aaae60ca9235c1daf5958dd613c2c84a086f94cedc558354';

export function registeredPilotCheckpoint(s: Store, root: string, session: string, at: string, forge = ghApi): boolean {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(session)) return false;
  const ref = forge(['repos/Peyday007/V5/git/ref/heads/production']);
  const head = (ref.json as { object?: { sha?: string } } | null)?.object?.sha;
  if (!ref.ok || !head || !/^[a-f0-9]{40}$/.test(head)) return false;
  const verifyFile = (file: string) => {
    const canonical = forge([`repos/Peyday007/V5/contents/${file}?ref=${head}`]);
    const entry = canonical.json as { type?: string; encoding?: string; content?: string } | null;
    return canonical.ok && entry?.type === 'file' && entry.encoding === 'base64' && !!entry.content &&
      Buffer.from(entry.content, 'base64').equals(fs.readFileSync(path.join(root, file)));
  };
  if (!verifyFile(REGISTRY_PATH) || !verifyFile(COORDINATOR_SOURCE)) return false;
  const registry = readRegistry(root);
  const matches = registry.intents.filter((entry) => entry.intentId === 'INT-COORDINATOR');
  const [entry] = matches;
  if (matches.length !== 1 || !entry) return false;
  const [version] = entry.versions;
  if (entry.versions.length !== 1 || !version || version.actor !== 'owner' || version.source !== COORDINATOR_SOURCE ||
      version.sourceSha256 !== COORDINATOR_SOURCE_SHA || version.digest !== COORDINATOR_INTENT_DIGEST ||
      !version.sourceLocator.endsWith('; session_01QF5Tk6vpgAJKMRgSWfBjsY)')) return false;
  const checked = chainsFromRegistry({ ...registry, intents: [entry] }, root);
  if (checked.problems.length || checked.intents.length !== 1) return false;
  const source = fs.readFileSync(path.join(root, COORDINATOR_SOURCE), 'utf8');
  const start = source.indexOf('\n8. ');
  const end = source.indexOf('\n9. ', start + 1);
  if (start < 0 || end <= start) return false;
  const requirement = source.slice(start + 1, end).trimEnd();
  const sourceRecord = { kind: 'registered-owner-intent', intentId: entry.intentId, version: 1,
    actor: version.actor, source: version.source, locator: version.sourceLocator, canonicalHead: head,
    sourceSha256: version.sourceSha256, intentDigest: version.digest, pilot: 2024 };
  const key = 'registered-intake/2024-INT-COORDINATOR-v1.json';
  const checkpoint = { id: `${session}-checkpoint`, at,
    owner: [{ at: version.createdAt, text: requirement }],
    requirements: [{ id: '2024-INT-COORDINATOR-v1-section-8', text: requirement,
      source: 'owner registered INT-COORDINATOR v1, section 8 (bounded #2024 pilot)' }],
    repo: 'Peyday007/V5', branch: 'production', headSha: head, sourceRecord };
  return s.transaction('engineering trial: admit registered coordinator pilot', (get) => {
    const latest = forge([`repos/Peyday007/V5/git/ref/heads/production`]);
    if (!latest.ok || (latest.json as { object?: { sha?: string } } | null)?.object?.sha !== head) return null;
    if (get(key) || get(contPath(session))) return null;
    return {
      [key]: JSON.stringify({ origin: session, sourceRecord }),
      [contPath(session)]: JSON.stringify({ origin: session, checkpoint, leases: [{ session, at,
        until: new Date(Date.parse(at) + CONTINUATION_LEASE_MS).toISOString() }] }),
    };
  });
}

export function main(argv: string[], root = process.cwd(), now = () => new Date().toISOString()): { code: number; out: string } {
  const [cmd, id] = argv;
  const destination = verifyPrivateTrialDestination(root);
  if (cmd === 'admit-registered-pilot') {
    if (!destination || argv.length !== 1) return { code: 1, out: 'registered pilot requires a verified private destination and no inputs' };
    try {
      const saved = registeredPilotCheckpoint(storeFor(root, true, destination), root, runnerSession(), now());
      return saved ? { code: 0, out: 'registered pilot checkpoint saved' } :
        { code: 1, out: 'registered pilot refused: invalid authority, runtime or previous admission' };
    } catch {
      return { code: 1, out: 'registered pilot refused: authority or private store unavailable' };
    }
  }
  const s = storeFor(root, cmd === 'status', destination);
  const notClaimant = (c: ClaimRecord) => {
    const me = runnerSession();
    if (!me) return 'refused: no CLAUDE_CODE_SESSION_ID — the judging session must be identifiable';
    if (me === c.sessionId) return 'refused: this is the session that made the claim; it does not judge its own work';
    if (partiesTo(s, c).has(me)) return 'refused: this session is party to the assignment the claim belongs to (its origin or a continuer); it does not judge it';
    return null;
  };

  const need = (cid: string | undefined) => {
    const c = cid ? read<ClaimRecord>(s, claimPath(cid)) : null;
    if (!c) throw new Error(`no claim ${cid ?? '(none given)'}`);
    return c;
  };
  if (cmd === 'capture' || cmd === 'checkpoint') {
    const src = flag(argv, 'ledger');
    const l = JSON.parse(fs.readFileSync(src === '-' ? 0 : src!, 'utf8')) as LedgerLike & { git?: Parameters<typeof claimFrom>[2]; owner?: { at: string; text: string }[] };
    if (l.trialPrivateDestinationId !== undefined && l.trialPrivateDestinationId !== destination?.id) {
      return { code: 1, out: 'refused: the ledger is bound to a different private trial destination' };
    }
    const fp = flag(argv, 'fp');
    const owner = l.owner ?? [];
    if (!owner.length) return { code: 1, out: 'capture: no owner message (transcript unreadable); nothing recorded' };
    // A session records its own claims, not another's.
    const me = runnerSession();
    if (!me) return { code: 1, out: 'refused: no CLAUDE_CODE_SESSION_ID; a claim is recorded only by the session that made it' };
    if (me !== l.sessionId) return { code: 1, out: `refused: session ${me} cannot record a claim for session ${l.sessionId}` };
    const recordAuthorized = !!destination || !!process.env['ENGINEERING_TRIAL_STORE'] || (
      process.env['ENGINEERING_TRIAL_PUBLIC_SAFE_ASSIGNMENT'] === '1' &&
      process.env['ENGINEERING_TRIAL_PUBLIC_OWNER_SHA256'] === createHash('sha256').update(JSON.stringify(owner.map(({ text }) => text))).digest('hex')
    );
    if (cmd === 'checkpoint') {
      if (!recordAuthorized) return { code: 1, out: 'checkpoint refused: explicit public-safe assignment authorization is required for the records branch' };
      const written = writeCheckpoint(s, l, owner, l.git ?? null, now());
      return written ? { code: 0, out: 'checkpoint saved' } : { code: 1, out: 'checkpoint refused: assignment lease is held elsewhere or cancelled' };
    }
    const origin = typeof l.continuation?.origin === 'string' ? l.continuation.origin : l.sessionId;
    const checkpointRequired = process.env['ENGINEERING_TRIAL_CHECKPOINTS'] === '1';
    const assignment = read<Continuation>(s, contPath(origin));
    if ((checkpointRequired || assignment?.checkpoint) && !recordAuthorized) {
      return { code: 1, out: 'claim refused: explicit public-safe assignment authorization is required for the records branch' };
    }
    if (!claimLeaseAllows(assignment, me, now(), checkpointRequired)) {
      return { code: 1, out: 'claim refused: assignment lease is absent, expired, held elsewhere or cancelled' };
    }
    const made = claimFrom(l, owner, l.git ?? { repo: null, branch: null, head: null, canonical: null, canonicalHead: null }, now());
    // Readings use the exact claim's scope, not a later claim's. Neither the claim nor its evidence
    // is visible until the same-base conditional transaction commits both.
    const source = assignment?.checkpoint?.sourceRecord;
    if (assignment && source) {
      // The finish hook always passes --fp. Verify its checksum, then derive a separate,
      // source-bound key here. A registered caller never supplies the storage path.
      const returned = l.trial?.returned?.claimId;
      const digest = createHash('sha256').update(JSON.stringify([
        made.word, (made.sessionEvidence ?? []).map(r => [r.id, r.status]), ...(returned ? [returned] : []),
      ])).digest('hex');
      if (fp !== undefined && fp !== digest.slice(0, 16)) return { code: 1, out: 'claim refused: finish fingerprint mismatch' };
      const key = createHash('sha256').update(JSON.stringify([origin, source, digest])).digest('hex');
      made.id = `${me}-registered-${key}`;
      const prior = assignment.terminalClaim;
      if (prior?.id === made.id) {
        // Recover a lost acknowledgement without retaking readings or changing the claim time.
        const saved = read<ClaimRecord>(s, claimPath(prior.id));
        const observed = read<Reading[]>(s, `claims/${prior.id}/readings.json`);
        if (prior.session !== me || !Array.isArray(observed) ||
            !isDeepStrictEqual(saved, { ...made, claimedAt: prior.at, sourceRecord: source })) {
          return { code: 1, out: 'claim refused: registered receipt mismatch' };
        }
        return { code: 0, out: `captured ${made.id} (${made.word}, ${made.requirements.length} requirements, ${observed.length} readings)` };
      }
      if (returned !== prior?.id) return { code: 1, out: 'claim refused: registered correction does not match the latest claim' };
    }
    const fpId = fp && !source ? `${l.sessionId}-${fp.slice(0, 12)}` : null;
    const readings = argv.includes('--no-readings') || process.env['ENGINEERING_TRIAL_OFFLINE'] === '1' ? [] : takeReadings(made, root, now);
    const claim = admitClaim(s, made, readings, fpId, now, checkpointRequired,
      checkpointRequired || assignment?.checkpoint ? recordVersion(assignment) : undefined, recordAuthorized);
    if (!claim) return { code: 1, out: 'claim refused: assignment lease or verdict changed before atomic admission' };
    return { code: 0, out: `captured ${claim.id} (${claim.word}, ${claim.requirements.length} requirements, ${readings.length} readings)` };
  }
  if (cmd === 'due') return { code: 0, out: JSON.stringify(due(s, Date.parse(now()), runnerSession()), null, 2) };
  if (cmd === 'readings') {
    const c = need(id);
    // Only for a claim captured without them; readings a verdict cites are never replaced.
    if ((read<Reading[]>(s, `claims/${c.id}/readings.json`) ?? []).length) return { code: 1, out: `${c.id} already has its claim-time readings; they are never replaced` };
    if (read(s, `claims/${c.id}/verdict.json`)) return { code: 1, out: `${c.id} already has a verdict; readings taken after it would not be the ones it rests on` };
    const refused = notClaimant(c);
    if (refused) return { code: 1, out: refused };
    const r = takeReadings(c, root, now);
    put(s, `claims/${c.id}/readings.json`, r, `engineering trial: readings for ${c.id}`);
    return { code: 0, out: JSON.stringify(r, null, 2) };
  }
  if (cmd === 'packet') {
    const c = need(id);
    const who = flag(argv, 'for');
    if (who === 'judge') return { code: 0, out: JSON.stringify(judgeInputs(c, read<Reading[]>(s, `claims/${c.id}/readings.json`) ?? []), null, 2) };
    if (who === 'adjudicator') return { code: 0, out: JSON.stringify(adjudicatorInputs(c), null, 2) };
    return { code: 2, out: 'packet needs --for judge|adjudicator' };
  }
  if (cmd === 'verdict') {
    const c = need(id);
    if (read(s, `claims/${c.id}/verdict.json`)) return { code: 1, out: `${c.id} already has a verdict; a verdict is formed once` };
    const refused = notClaimant(c);
    if (refused) return { code: 1, out: refused };
    const context = flag(argv, 'context') ?? 'judge';
    const raw = JSON.parse(fs.readFileSync(flag(argv, 'findings')!, 'utf8')) as { findings: Finding[]; readings?: Reading[] };
    // A finding written without a readings list rests on none; it is judged as such rather than crashing the verdict.
    const input = { ...raw, findings: (raw.findings ?? []).map((f) => ({ ...f, readings: Array.isArray(f.readings) ? f.readings : [] })) };
    const stored = read<Reading[]>(s, `claims/${c.id}/readings.json`) ?? [];
    // Readings the judge took itself are numbered apart from the trial's (J…), so neither can stand in for the other.
    const own = input.readings ?? [];
    if (own.some((r) => !/^J\d+$/.test(r.id))) return { code: 1, out: 'a reading the judge took itself is numbered J1, J2, …' };
    const v = gateVerdict(c, input.findings, [...stored, ...own], context, now(), runnerSession());
    put(s, `claims/${c.id}/verdict.json`, { ...v, readings: own }, `engineering trial: verdict ${v.word} for ${c.id}`);
    return { code: 0, out: JSON.stringify({ word: v.word, firstDivergence: v.firstDivergence, blockers: v.blockers }, null, 2) };
  }
  if (cmd === 'label') {
    const c = need(id);
    if (read(s, `claims/${c.id}/label.json`)) return { code: 1, out: `${c.id} already has a label` };
    if (Date.parse(now()) - Date.parse(c.claimedAt) < ADJUDICATION_DELAY_MS) return { code: 1, out: `${c.id} is adjudicated no sooner than 24 h after its claim (${c.claimedAt})` };
    const refused = notClaimant(c);
    if (refused) return { code: 1, out: refused };
    const adjudicator = flag(argv, 'adjudicator') ?? 'adjudicator';
    const v = read<TrialVerdict>(s, `claims/${c.id}/verdict.json`);
    if (v && v.judgeSession === runnerSession()) return { code: 1, out: 'refused: this session formed the verdict; the label comes from a separate session' };
    const raw = JSON.parse(fs.readFileSync(flag(argv, 'findings')!, 'utf8')) as { findings: LabelFinding[]; readings: Reading[] };
    const input = { ...raw, findings: (raw.findings ?? []).map((f) => ({ ...f, readings: Array.isArray(f.readings) ? f.readings : [] })) };
    if ((input.readings ?? []).some((r) => !/^A\d+$/.test(r.id))) return { code: 1, out: 'an adjudicator reading is its own, numbered A1, A2, …' };
    const label = outcomeLabel(c, input.findings, input.readings ?? [], adjudicator, now(), v?.at ?? null, runnerSession());
    put(s, `claims/${c.id}/label.json`, label, `engineering trial: label ${label.label} for ${c.id}`);
    return { code: 0, out: JSON.stringify({ label: label.label }, null, 2) };
  }
  if (cmd === 'status') {
    const assignments = assignmentStatus(s, Date.parse(now()), id);
    if (id && !assignments.length) return { code: 1, out: 'no recorded assignment for that origin' };
    return { code: 0, out: JSON.stringify(assignments, null, 2) };
  }
  if (cmd === 'unfinished') return { code: 0, out: JSON.stringify(unfinished(s, Date.parse(now())), null, 2) };
  if (cmd === 'continue') {
    // Own the oldest unfinished assignment nobody holds (or the one named), and write out what the continuing session
    // works from: the owner's words verbatim, and what the independent judge found missing.
    const me = runnerSession();
    if (!me) return { code: 1, out: 'refused: the session must be identifiable; a lease names the session that holds it' };
    const nowMs = Date.parse(now());
    if (id === me) return { code: 1, out: 'refused: this is the assignment\'s own session; it continues its work without a lease' };
    const open = unfinished(s, nowMs).filter((x) => x.origin !== me && (!id || x.origin === id));
    // One assignment at a time: a session holding a live lease only renews it.
    const holding = open.find((x) => x.leasedBy === me);
    const u = holding ?? open.find((x) => !x.leasedBy);
    if (!u) {
      const held = open[0];
      return { code: 0, out: held ? `nothing to continue: ${held.origin} is leased by ${held.leasedBy} until ${held.leasedUntil}` : 'nothing to continue' };
    }
    // A lease goes only to a session whose requirement ledger the assignment's own words can still become: the
    // scheduled prompt's untouched ledger, or (renewing) the continuation ledger of this same assignment. A session
    // that dismissed it, or wrote its own, does not get one (review of de5f8ae: dismiss first, lease after).
    // One assignment per session: a live lease on another assignment (whatever origin was named) refuses this one.
    const otherLease = s.list('continuations').map((f) => read<Continuation>(s, `continuations/${f}`))
      .find((k) => k && k.origin !== u.origin && k.leases.at(-1)?.session === me && Date.parse(k.leases.at(-1)!.until) > nowMs);
    if (otherLease) return { code: 1, out: `refused: this session already continues ${otherLease.origin}` };
    const ledger = readLedger(root, me);
    const renewing = ledger?.continuation?.origin === u.origin;
    // A renewal keeps an assignment only for a session still working on it; a closed ledger hands it on.
    if (renewing && ['DONE', 'CANCELLED', 'DISMISSED', 'DELIVERED'].includes(ledger?.status ?? '')) {
      return { code: 1, out: `refused: this session's continuation of ${u.origin} is closed (${ledger?.status}); a fresh scheduled session takes it over` };
    }
    if (!renewing && !freshScheduledLedger(ledger)) {
      return { code: 1, out: 'refused: a continuation starts from the scheduled prompt\'s untouched ledger (this session\'s ledger is missing, closed, already worked on, or an owner\'s own assignment)' };
    }
    let lease: Continuation | null;
    try { lease = takeLease(s, u.origin, me, nowMs, now(), u.leaseEndedBy, u.verdict === 'INTERRUPTED' ? u.claimId : undefined, u.recordVersion); } catch (e) { return { code: 1, out: `the lease could not be written: ${(e as Error).message}` }; }
    if (!lease) return { code: 1, out: `${u.origin} changed or was taken by another session first` };
    const c = u.verdict === 'INTERRUPTED' ? lease.checkpoint! : need(u.claimId);
    const v = read<TrialVerdict>(s, `claims/${u.claimId}/verdict.json`);
    // The ledger is built in the same step as the lease: the session never holds an assignment without its words.
    let built = renewing ? 'kept (renewal)' : 'not built';
    if (!renewing) {
      const hook = path.join(root, '.claude/hooks/finish-job.mjs');
      const r = fs.existsSync(hook) ? spawnSync(process.execPath, [hook, 'init', '--continuation'], { cwd: root, encoding: 'utf8', env: { ...process.env, FINISH_JOB_ROOT: root }, timeout: 60_000 }) : null;
      built = !r ? 'no finish hook in this checkout' : r.status === 0 ? 'built' : `refused: ${(r.stdout || r.stderr || '').trim().slice(0, 300)}`;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'continuation-'));
    const owner = path.join(dir, 'owner-words.md');
    fs.writeFileSync(owner, c.owner.map((m) => m.text).join('\n\n'));
    const findings = (v?.findings ?? []).filter((f) => f.status !== 'MET').map((f) => ({ requirementId: f.requirementId, status: f.status, why: f.why }));
    fs.writeFileSync(path.join(dir, 'judge-findings.json'), `${JSON.stringify({ claimId: c.id, verdict: v?.word ?? u.verdict, firstDivergence: v?.firstDivergence, findings }, null, 2)}\n`);
    return { code: 0, out: JSON.stringify({ origin: u.origin, claimId: c.id, verdict: v?.word ?? u.verdict, leaseUntil: lease.leases.at(-1)!.until, ownerWords: owner, judgeFindings: path.join(dir, 'judge-findings.json'), branch: c.branch, repo: c.repo, ledger: built }, null, 2) };
  }
  if (cmd === 'score') {
    const rows = s.list('claims').map((cid) => ({ claimId: cid, verdict: read<TrialVerdict>(s, `claims/${cid}/verdict.json`), label: read<OutcomeLabel>(s, `claims/${cid}/label.json`) }));
    // The owner's acceptance conditions (2026-12-03T20:16Z) are applied beside the raw agreement, with sample sizes and
    // intervals; they were fixed before any label existed (docs/engineering-trial/ACCEPTANCE.md).
    const acceptance = trialAcceptance(rows.map((r) => ({ ...r, claim: read<ClaimRecord>(s, `claims/${r.claimId}/claim.json`) })));
    // A measurement, not a gate: it exits 0 whatever the conditions say.
    return { code: 0, out: JSON.stringify({ score: scoreTrial(rows), acceptance }, null, 2) };
  }
  return { code: 2, out: 'usage: npm run trial -- capture|checkpoint|due|readings|packet|verdict|label|score|status|unfinished|continue (see scripts/engineering-trial.ts)' };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const r = main(process.argv.slice(2));
    console.log(r.out);
    process.exit(r.code);
  } catch (e) {
    console.log(`trial: ${(e as Error).message}`);
    process.exit(1);
  }
}
