/**
 * `npm run trial -- <command>` — the engineering claim trial (server/domain/engineeringTrial.ts).
 *
 *   capture --ledger L.json [--transcript T.jsonl]   submit a DONE/BLOCKED claim to the inbox (the finish hook calls this)
 *   ingest                                            copy new inbox claims into the records and take their readings
 *                                                     (the verifier's workflow only: the records branch refuses anyone else)
 *   status <id>                                       the independent verdict on a claim, or PENDING
 *   due                                               claims needing a verdict, and claims due for adjudication
 *   readings <id>                                     take the trial's own GitHub and production readings, store them
 *   packet <id> --for judge|adjudicator               what a fresh judge or adjudicator is shown (no session evidence;
 *                                                     the adjudicator sees no reading and no verdict)
 *   verdict <id> --findings F.json --context NAME     form the gate's verdict from a judge's findings (once per claim)
 *   label <id> --findings F.json --adjudicator NAME   record the adjudicated outcome label (≥ 24 h after the claim)
 *   score                                             agreement between verdicts and labels, and the owner's acceptance conditions
 *
 * Two data branches of the canonical repository, so the records outlive the container and no workflow runs on them:
 *
 *   engineering-trial-claims   the inbox. Any session submits its own claim here; nothing here is evidence.
 *   engineering-trial-records  claims, readings, verdicts and labels. A ruleset lets only the owner's verifier GitHub
 *                              App write it (docs/engineering-trial/admin/APPLY.md), from `.github/workflows/trial-judge.yml`
 *                              on `production`, so an implementing session cannot write or rewrite a record.
 *
 * ENGINEERING_TRIAL_STORE=<dir> keeps both in a local directory instead (tests): the records at <dir>, the inbox at
 * <dir>/_inbox.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ADJUDICATION_DELAY_MS, adjudicatorInputs, gateVerdict, judgeInputs, outcomeLabel, scoreTrial, trialAcceptance,
  type ClaimRecord, type Finding, type LabelFinding, type OutcomeLabel, type Reading, type TrialVerdict,
} from '../server/domain/engineeringTrial.ts';

export const DATA_BRANCH = 'engineering-trial-records';
export const INBOX_BRANCH = 'engineering-trial-claims';

// ------------------------------------------------------------------------------------------------ store

export interface Store {
  get(p: string): string | null;
  put(p: string, text: string, message: string): void;
  list(dir: string): string[];
}

export function dirStore(base: string): Store {
  return {
    get: (p) => (fs.existsSync(path.join(base, p)) ? fs.readFileSync(path.join(base, p), 'utf8') : null),
    put: (p, text) => {
      fs.mkdirSync(path.dirname(path.join(base, p)), { recursive: true });
      fs.writeFileSync(path.join(base, p), text);
    },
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
export function gitStore(root: string, remote = 'origin', branch = DATA_BRANCH): Store {
  const g = (args: string[], env: Record<string, string> = {}, input?: string) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', input, timeout: 60_000, env: { ...process.env, ...env }, maxBuffer: 32 << 20 });
    return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
  };
  const ref = `refs/trial/${branch}`;
  const fetch = () => {
    const r = g(['fetch', '-q', '--no-tags', remote, `+refs/heads/${branch}:${ref}`]);
    return r.ok ? g(['rev-parse', ref]).out : null;
  };
  let head: string | null | undefined;
  const at = () => (head === undefined ? (head = fetch()) : head);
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
    put: (p, text, message) => {
      for (let i = 0; i < 5; i++) {
        head = fetch();
        const parent = head ?? root0();
        const idx = path.join(os.tmpdir(), `trial-index-${process.pid}-${Date.now()}`);
        const env = { GIT_INDEX_FILE: idx };
        try {
          g(['read-tree', parent], env);
          const blob = g(['hash-object', '-w', '--stdin'], {}, text).out;
          g(['update-index', '--add', '--cacheinfo', `100644,${blob},${p}`], env);
          const tree = g(['write-tree'], env).out;
          const commit = g(['commit-tree', tree, '-p', parent, '-m', message]).out;
          const pushed = g(['push', '-q', remote, `${commit}:refs/heads/${branch}`]);
          if (pushed.ok) {
            head = commit;
            g(['update-ref', ref, commit]);
            return;
          }
          if (i === 4) throw new Error(`write ${p} failed: ${pushed.err.slice(0, 300)}`);
        } finally {
          fs.rmSync(idx, { force: true });
        }
      }
    },
    list: (dir) => {
      const h = at();
      if (!h) return [];
      const r = g(['ls-tree', '--name-only', `${h}:${dir}`]);
      return r.ok ? r.out.split('\n').filter(Boolean) : [];
    },
  };
}

function repoOf(root: string): string | null {
  if (process.env['FINISH_JOB_REPO']) return process.env['FINISH_JOB_REPO'];
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' });
  const m = (r.stdout ?? '').trim().match(/([^/:]+)\/([^/]+?)(\.git)?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

export function storeFor(root: string, branch = DATA_BRANCH): Store {
  const local = process.env['ENGINEERING_TRIAL_STORE'];
  if (local) return dirStore(branch === INBOX_BRANCH ? path.join(local, '_inbox') : local);
  const repo = repoOf(root);
  if (!repo) throw new Error('no repository: set FINISH_JOB_REPO or ENGINEERING_TRIAL_STORE');
  return gitStore(root, 'origin', branch);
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

export function due(s: Store, nowMs = Date.now()) {
  const verdict: string[] = [];
  const label: string[] = [];
  for (const id of s.list('claims')) {
    const c = read<ClaimRecord>(s, claimPath(id));
    // A record without `ingestedAt` was written by a session, before the records branch was protected: it is kept as
    // history and never judged, because nothing shows its readings were not the session's own.
    if (!c || !c.ingestedAt) continue;
    const files = s.list(`claims/${id}`);
    if (!files.includes('verdict.json')) verdict.push(id);
    if (!files.includes('label.json') && nowMs - Date.parse(c.claimedAt) >= ADJUDICATION_DELAY_MS) label.push(id);
  }
  return { verdict, label };
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

/**
 * The session running a judging command, from its environment. A judge, an adjudicator or a reading is refused in the
 * session that made the claim; a typed flag never stands in for it (review 2026-12-03, H1).
 */
const runnerSession = () => process.env['CLAUDE_CODE_SESSION_ID'] ?? '';

export function main(argv: string[], root = process.cwd(), now = () => new Date().toISOString()): { code: number; out: string } {
  const [cmd, id] = argv;
  const s = storeFor(root);
  const notClaimant = (c: ClaimRecord) => {
    const me = runnerSession();
    if (!me) return 'refused: no CLAUDE_CODE_SESSION_ID — the judging session must be identifiable';
    if (me === c.sessionId) return 'refused: this is the session that made the claim; it does not judge its own work';
    return null;
  };

  const need = (cid: string | undefined) => {
    const c = cid ? read<ClaimRecord>(s, claimPath(cid)) : null;
    if (!c) throw new Error(`no claim ${cid ?? '(none given)'}`);
    return c;
  };
  if (cmd === 'capture') {
    const src = flag(argv, 'ledger');
    const l = JSON.parse(fs.readFileSync(src === '-' ? 0 : src!, 'utf8')) as LedgerLike & { git?: Parameters<typeof claimFrom>[2]; owner?: { at: string; text: string }[] };
    const fp = flag(argv, 'fp');
    const owner = l.owner ?? [];
    if (!owner.length) return { code: 1, out: 'capture: no owner message (transcript unreadable); nothing recorded' };
    // A session records its own claims, not another's.
    const me = runnerSession();
    if (!me) return { code: 1, out: 'refused: no CLAUDE_CODE_SESSION_ID; a claim is recorded only by the session that made it' };
    if (me !== l.sessionId) return { code: 1, out: `refused: session ${me} cannot record a claim for session ${l.sessionId}` };
    const made = claimFrom(l, owner, l.git ?? { repo: null, branch: null, head: null, canonical: null, canonicalHead: null }, now());
    // The same claim retried keeps one id (from its fingerprint), so a partial failure never leaves two records.
    const c = fp ? { ...made, id: `${l.sessionId}-${fp.slice(0, 12)}` } : made;
    // The session submits its claim to the inbox and nothing else. It cannot write the records branch: the verifier's
    // workflow copies the claim there once (first ingestion wins, so a later rewrite in the inbox changes nothing) and
    // takes the readings itself. A session's own readings are never evidence (reviews 1–4, 2026-12-03).
    const inbox = storeFor(root, INBOX_BRANCH);
    const existing = read<ClaimRecord>(inbox, claimPath(c.id));
    put(inbox, claimPath(c.id), c, `engineering trial: claim ${c.id} (${c.word})${existing ? ' (rewritten by the capture)' : ''}`);
    return { code: 0, out: `submitted ${c.id} (${c.word}, ${c.requirements.length} requirements) to ${INBOX_BRANCH}; the verifier ingests and judges it` };
  }
  if (cmd === 'ingest') {
    // Run by the verifier's workflow, the only writer the records branch accepts. A claim is copied once; its readings
    // are taken now, by this process, never by the session.
    const inbox = storeFor(root, INBOX_BRANCH);
    const done: string[] = [];
    const refused: string[] = [];
    for (const cid of inbox.list('claims')) {
      if (read(s, claimPath(cid))) continue;
      let c: ClaimRecord | null = null;
      try { c = read<ClaimRecord>(inbox, claimPath(cid)); } catch { c = null; }
      const shaped = c && c.id === cid && typeof c.sessionId === 'string' && cid.startsWith(`${c.sessionId}-`) && (c.word === 'DONE' || c.word === 'BLOCKED')
        && Array.isArray(c.requirements) && Array.isArray(c.owner) && Number.isFinite(Date.parse(c.claimedAt)) && Date.parse(c.claimedAt) <= Date.parse(now()) + 5 * 60_000;
      if (!shaped) { refused.push(cid); continue; }
      const claim = { ...c!, ingestedAt: now() };
      put(s, claimPath(cid), claim, `engineering trial: claim ${cid} (${claim.word}), ingested`);
      const readings = process.env['ENGINEERING_TRIAL_OFFLINE'] === '1' ? [] : takeReadings(claim, root, now);
      put(s, `claims/${cid}/readings.json`, readings, `engineering trial: readings for ${cid}, taken at ingestion`);
      done.push(cid);
    }
    return { code: 0, out: JSON.stringify({ ingested: done, refused }, null, 2) };
  }
  if (cmd === 'status') {
    if (!id) return { code: 2, out: 'status needs a claim id' };
    const v = read<TrialVerdict>(s, `claims/${id}/verdict.json`);
    const known = !!read(s, claimPath(id));
    return { code: 0, out: JSON.stringify({ id, ingested: known, verdict: v?.word ?? 'PENDING', firstDivergence: v?.firstDivergence ?? null, blockers: v?.blockers ?? [] }) };
  }
  if (cmd === 'due') return { code: 0, out: JSON.stringify(due(s), null, 2) };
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
    const input = JSON.parse(fs.readFileSync(flag(argv, 'findings')!, 'utf8')) as { findings: Finding[]; readings?: Reading[] };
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
    const input = JSON.parse(fs.readFileSync(flag(argv, 'findings')!, 'utf8')) as { findings: LabelFinding[]; readings: Reading[] };
    if ((input.readings ?? []).some((r) => !/^A\d+$/.test(r.id))) return { code: 1, out: 'an adjudicator reading is its own, numbered A1, A2, …' };
    const label = outcomeLabel(c, input.findings, input.readings ?? [], adjudicator, now(), v?.at ?? null, runnerSession());
    put(s, `claims/${c.id}/label.json`, label, `engineering trial: label ${label.label} for ${c.id}`);
    return { code: 0, out: JSON.stringify({ label: label.label }, null, 2) };
  }
  if (cmd === 'score') {
    const rows = s.list('claims').map((cid) => ({ claimId: cid, verdict: read<TrialVerdict>(s, `claims/${cid}/verdict.json`), label: read<OutcomeLabel>(s, `claims/${cid}/label.json`) }));
    // The owner's acceptance conditions (2026-12-03T20:16Z) are applied beside the raw agreement, with sample sizes and
    // intervals; they were fixed before any label existed (docs/engineering-trial/ACCEPTANCE.md).
    const acceptance = trialAcceptance(rows.map((r) => ({ ...r, claim: read<ClaimRecord>(s, `claims/${r.claimId}/claim.json`) })));
    // A measurement, not a gate: it exits 0 whatever the conditions say.
    return { code: 0, out: JSON.stringify({ score: scoreTrial(rows), acceptance }, null, 2) };
  }
  return { code: 2, out: 'usage: npm run trial -- capture|ingest|status|due|readings|packet|verdict|label|score (see scripts/engineering-trial.ts)' };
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
