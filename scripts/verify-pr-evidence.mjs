#!/usr/bin/env node
/**
 * Independent verification of a pull request into the canonical branch.
 *
 * Runs only from `.github/workflows/independent-verification.yml` on `production`, with a token of the owner's
 * verifier GitHub App, whose key lives in the `verifier` environment (deployable from `production` alone). It posts the
 * check run "Independent verification" on the PR head. The production ruleset requires that check *from that App*, so
 * no session can post it: a session has no App key, and a check posted by any other identity does not count.
 *
 * What it verifies is that the required test evidence is genuine, not that a check with the right name exists:
 *   1. a check run named REQUIRED_CHECK succeeded on the PR's head commit;
 *   2. it belongs to a GitHub Actions run of `.github/workflows/postgres-impacted.yml`, triggered by `pull_request`,
 *      on that same head commit — so a workflow on another branch posting a look-alike check is refused;
 *   3. the files that decide what the gate runs (GATE_FILES) are byte-identical at the head and on the base branch, or
 *      the change carries a code owner's approval of the head commit — so the PR cannot have rewritten its own gate.
 *
 * Usage: node scripts/verify-pr-evidence.mjs --repo owner/name --pr N   (GH_TOKEN = the App's installation token)
 * Exit 0 always once a conclusion is posted; the conclusion is the verdict. Exit 1 only when nothing could be posted.
 */
const REQUIRED_CHECK = 'The impacted tests that reach the database, against Postgres';
const GATE_WORKFLOW = '.github/workflows/postgres-impacted.yml';
const CHECK_NAME = 'Independent verification';
/** What decides which tests the gate runs and how. A PR may change them only with a code owner's approval. */
const GATE_FILES = [GATE_WORKFLOW, 'scripts/test-impacted.mjs', 'scripts/test-postgres.sh', 'vitest.config.ts', 'package.json'];

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const repo = arg('repo');
const prNumber = Number(arg('pr'));
const token = process.env.GH_TOKEN;
if (!repo || !prNumber || !token) {
  console.error('usage: GH_TOKEN=… node scripts/verify-pr-evidence.mjs --repo owner/name --pr N');
  process.exit(1);
}

async function gh(pathname, init = {}) {
  const r = await fetch(`https://api.github.com/${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(init.headers ?? {}) },
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  if (!r.ok) throw new Error(`${init.method ?? 'GET'} ${pathname}: ${r.status} ${text.slice(0, 200)}`);
  return json;
}

/** The blob sha of a file at a ref, or null when it does not exist there. */
async function blobAt(ref, file) {
  try {
    return (await gh(`repos/${repo}/contents/${file}?ref=${encodeURIComponent(ref)}`)).sha ?? null;
  } catch (e) {
    if (/: 404 /.test(String(e.message))) return null;
    throw e;
  }
}

/** Owners named for a path in .github/CODEOWNERS on the base branch (last matching line wins, as GitHub reads it). */
async function codeOwners(baseRef, file) {
  let text = '';
  try {
    const f = await gh(`repos/${repo}/contents/.github/CODEOWNERS?ref=${encodeURIComponent(baseRef)}`);
    text = Buffer.from(f.content, 'base64').toString('utf8');
  } catch { return []; }
  let owners = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const [pattern, ...who] = t.split(/\s+/);
    const p = pattern.replace(/^\//, '');
    const hit = p.endsWith('/') ? file.startsWith(p) : file === p;
    if (hit) owners = who.map((w) => w.replace(/^@/, '').toLowerCase());
  }
  return owners;
}

async function verify(pr) {
  const head = pr.head.sha;
  const base = pr.base.ref;
  const reasons = [];
  const facts = [];

  const runs = (await gh(`repos/${repo}/commits/${head}/check-runs?check_name=${encodeURIComponent(REQUIRED_CHECK)}&per_page=100`)).check_runs ?? [];
  const genuine = [];
  for (const cr of runs) {
    if (cr.app?.slug !== 'github-actions') { facts.push(`check ${cr.id}: posted by ${cr.app?.slug ?? 'unknown'}, not GitHub Actions — ignored`); continue; }
    const wr = (await gh(`repos/${repo}/actions/runs?check_suite_id=${cr.check_suite?.id}&per_page=5`)).workflow_runs ?? [];
    const run = wr[0];
    if (!run) { facts.push(`check ${cr.id}: no workflow run behind it — ignored`); continue; }
    const ok = run.path === GATE_WORKFLOW && run.event === 'pull_request' && run.head_sha === head;
    facts.push(`check ${cr.id} (${cr.conclusion ?? cr.status}): run ${run.id} ${run.path} on ${run.event} at ${String(run.head_sha).slice(0, 7)}${ok ? '' : ' — not the gate workflow on this head, ignored'}`);
    if (ok) genuine.push(cr);
  }
  const latest = genuine.sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))[0];
  if (!latest) reasons.push(`no "${REQUIRED_CHECK}" run of ${GATE_WORKFLOW} on ${head.slice(0, 7)}`);
  else if (latest.conclusion !== 'success') reasons.push(`"${REQUIRED_CHECK}" concluded ${latest.conclusion ?? latest.status} on ${head.slice(0, 7)}`);

  let reviews = null;
  for (const file of GATE_FILES) {
    const [atHead, atBase] = await Promise.all([blobAt(head, file), blobAt(base, file)]);
    if (atHead === atBase) continue;
    const owners = await codeOwners(base, file);
    reviews ??= (await gh(`repos/${repo}/pulls/${pr.number}/reviews?per_page=100`)) ?? [];
    const approved = reviews.some((r) => r.state === 'APPROVED' && r.commit_id === head && owners.includes(String(r.user?.login).toLowerCase()));
    facts.push(`${file} differs from ${base}; code owners: ${owners.join(', ') || 'none'}; owner approval on head: ${approved}`);
    if (!approved) reasons.push(`the PR changes ${file}, which decides what its own test gate runs, without a code owner's approval of ${head.slice(0, 7)}; after approving, re-run this workflow`);
  }
  return { head, ok: reasons.length === 0, reasons, facts };
}

const pr = await gh(`repos/${repo}/pulls/${prNumber}`);
let result;
try {
  result = await verify(pr);
} catch (e) {
  result = { head: pr.head.sha, ok: false, reasons: [`verification could not complete: ${e.message}`], facts: [] };
}
const summary = result.ok ? 'The required test evidence is genuine.' : result.reasons.join('\n');
await gh(`repos/${repo}/check-runs`, {
  method: 'POST',
  body: JSON.stringify({
    name: CHECK_NAME,
    head_sha: result.head,
    status: 'completed',
    conclusion: result.ok ? 'success' : 'failure',
    output: { title: result.ok ? 'Verified' : 'Not verified', summary, text: result.facts.join('\n') || '(no check runs found)' },
  }),
});
console.log(`${CHECK_NAME} on #${prNumber} @ ${result.head.slice(0, 7)}: ${result.ok ? 'success' : 'failure'}\n${summary}\n${result.facts.join('\n')}`);
