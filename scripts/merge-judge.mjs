#!/usr/bin/env node
/**
 * The merge judge's plumbing (.github/workflows/merge-judge.yml). Plain Node, no dependencies, because it runs from
 * the trusted checkout before anything is installed.
 *
 *   protected <CODEOWNERS> <files.txt> [<base-dir> <head-dir>]
 *                                             print the changed files an owner must review (CODEOWNERS semantics,
 *                                             the oversight core, and any workflow that holds credentials)
 *   schema                                    the JSON schema the judge's answer must satisfy
 *   verdict <claude-result.json>              extract the judge's structured answer; anything malformed is ERROR
 *   review <verdict.json> <protected.txt> <judge-step-outcome>
 *                                             the review to post: APPROVE only for an APPROVE verdict with no
 *                                             blocking finding, no owner-reviewed path and a successful judge step
 */
import fs from 'node:fs';
import path from 'node:path';

/** CODEOWNERS patterns are gitignore-style: anchored with a leading slash, a trailing slash means a directory. */
export function patternToRegExp(pattern) {
  let p = pattern.trim();
  const anchored = p.startsWith('/') || p.slice(0, -1).includes('/');
  if (p.startsWith('/')) p = p.slice(1);
  const dir = p.endsWith('/');
  if (dir) p = p.slice(0, -1);
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '*' && p[i + 1] === '*') { re += '.*'; i++; if (p[i + 1] === '/') i++; }
    else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`${anchored ? '^' : '(^|/)'}${re}${dir ? '/' : '(/|$)'}`);
}

/** CODEOWNERS rules in file order: a pattern and its owners. A line with no owner is not a rule (GitHub ignores it). */
export function ownerRules(codeowners) {
  return codeowners.split('\n')
    .map((l) => l.replace(/#.*/, '').trim())
    .filter(Boolean)
    .map((l) => l.split(/\s+/))
    .filter((parts) => parts.length >= 2)
    .map((parts) => ({ re: patternToRegExp(parts[0]), owners: parts.slice(1) }));
}

/** The owner GitHub requires for these paths alone (the owner's own review): a change the judge must not approve. */
export const OWNER = '@Peyday007';

/**
 * Independent oversight itself, which the judge never approves whatever CODEOWNERS says: a CODEOWNERS that delegated
 * one of these by mistake still leaves it to the owner. The judge (this file, its workflow and tests), its criteria
 * (`docs/engineering-trial/`, which holds the brief, the rulesets and the trial's records), CODEOWNERS, and every
 * composite action under `.github/actions/` (each runs inside jobs that hold secrets).
 */
export const OVERSIGHT_CORE = [
  /^\.github\/CODEOWNERS$/,
  /^CODEOWNERS$/,
  /^docs\/CODEOWNERS$/,
  /^\.github\/workflows\/merge-judge\.ya?ml$/,
  /^\.github\/actions\//,
  /^scripts\/merge-judge\.mjs$/,
  /^tests\/mergeJudge\.test\.ts$/,
  /^docs\/engineering-trial\/admin\//,
  /^docs\/engineering-trial\/(MERGE-JUDGE-BRIEF|JUDGE-BRIEF|ADJUDICATOR-BRIEF|LABELER|ACCEPTANCE|REVIEW-[^/]*)\.md$/,
];

/**
 * Whether a workflow's text reaches a credential or runs untrusted code with privilege: it names `secrets`, declares
 * an `environment` (whose secrets include the judge's own token), or runs on `pull_request_target`. Comments are not
 * read, so a workflow that only mentions them is not one.
 */
export function workflowHoldsCredentials(text) {
  const code = String(text ?? '').split('\n').map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');
  return /\bsecrets\b/.test(code) || /^\s*environment\s*:/m.test(code) || /\bpull_request_target\b/.test(code);
}

const isWorkflow = (f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f);

/**
 * The changed files the owner must review: those whose last matching CODEOWNERS rule names only the owner (GitHub:
 * the last match wins), the oversight core whatever CODEOWNERS says, and a workflow whose text — as `production` has
 * it or as the pull request leaves it — holds credentials. `read(side, file)` returns a file's text on side 'base' or
 * 'head', or null when it does not exist there; without it every workflow is the owner's, since it cannot be read.
 * Every other file is the judge's to approve.
 */
export function protectedFiles(codeowners, files, read = null) {
  const rules = ownerRules(codeowners);
  return files.filter((f) => {
    if (!f) return false;
    if (OVERSIGHT_CORE.some((re) => re.test(f))) return true;
    if (isWorkflow(f) && (!read || workflowHoldsCredentials(read('base', f)) || workflowHoldsCredentials(read('head', f)))) return true;
    let last = null;
    for (const r of rules) if (r.re.test(f)) last = r;
    return !!last && last.owners.every((o) => o.toLowerCase() === OWNER.toLowerCase());
  });
}

/** A reader of files under two checkouts, for `protectedFiles`: a path that escapes its checkout reads as absent. */
export function checkoutReader(baseDir, headDir) {
  return (side, file) => {
    const root = path.resolve(side === 'base' ? baseDir : headDir);
    const p = path.resolve(root, file);
    if (!p.startsWith(`${root}${path.sep}`)) return null;
    try {
      return fs.lstatSync(p).isFile() ? fs.readFileSync(p, 'utf8') : null;
    } catch {
      return null;
    }
  };
}

export const SCHEMA = {
  type: 'object',
  required: ['verdict', 'summary', 'findings'],
  properties: {
    verdict: { enum: ['APPROVE', 'REQUEST_CHANGES'] },
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'problem'],
        properties: {
          severity: { enum: ['blocking', 'non-blocking'] },
          file: { type: 'string' },
          line: { type: 'integer' },
          problem: { type: 'string' },
          fix: { type: 'string' },
        },
      },
    },
  },
};

export function extractVerdict(result) {
  const out = result && typeof result === 'object' ? (result.structured_output ?? null) : null;
  const ok = out && (out.verdict === 'APPROVE' || out.verdict === 'REQUEST_CHANGES') && typeof out.summary === 'string' && Array.isArray(out.findings);
  if (!ok) return { verdict: 'ERROR', summary: 'the judge returned no well-formed verdict', findings: [] };
  return { verdict: out.verdict, summary: out.summary, findings: out.findings.filter((f) => f && typeof f.problem === 'string') };
}

export const MARK = '<!-- merge-judge -->';

/** True when the text carries any of these secret values (a review is public; Actions masking does not reach the API). */
// A stored secret may carry a paste's line break that the credential in use does not (the judge step strips it), and
// a serialized review spells a line break as `\n`: so each secret is looked for as stored and with whitespace removed.
export function carriesSecret(text, secrets) {
  return secrets
    .filter((x) => typeof x === 'string')
    .flatMap((x) => [x, x.replace(/\s+/g, '')])
    .filter((x) => x.length >= 8)
    .some((x) => text.includes(x));
}

export function reviewFor(v, protectedList, judgeOutcome) {
  const blocking = (v.findings ?? []).filter((f) => f.severity !== 'non-blocking');
  const lines = (fs) => fs.map((f) => `- **${f.severity ?? 'blocking'}** ${f.file ? `\`${f.file}${f.line ? `:${f.line}` : ''}\` ` : ''}${f.problem}${f.fix ? ` — fix: ${f.fix}` : ''}`).join('\n');
  if (protectedList.length) {
    return { event: 'COMMENT', body: `${MARK}\n**Owner review required.** This change touches paths that decide whether work counts as done or that hold credentials; the merge judge does not approve those:\n\n${protectedList.map((f) => `- \`${f}\``).join('\n')}` };
  }
  if (judgeOutcome !== 'success' || v.verdict === 'ERROR') {
    return { event: 'COMMENT', body: `${MARK}\n**Not judged** (${v.summary || `judge step ${judgeOutcome}`}). No approval; push again or re-run the Merge judge workflow.` };
  }
  if (v.verdict === 'APPROVE' && blocking.length === 0) {
    return { event: 'APPROVE', body: `${MARK}\n**Approved by the merge judge.** ${v.summary}${v.findings.length ? `\n\n${lines(v.findings)}` : ''}` };
  }
  return { event: 'REQUEST_CHANGES', body: `${MARK}\n**Changes requested by the merge judge.** ${v.summary}\n\n${lines(v.findings.length ? v.findings : [{ severity: 'blocking', problem: 'the judge did not approve' }])}` };
}

function main(argv) {
  const [cmd, a, b, c, d] = argv;
  if (cmd === 'protected') {
    const files = fs.readFileSync(b, 'utf8').split('\n').map((s) => s.trim());
    // With both checkouts (production, then the head) a workflow is read on each side; without them every one is the owner's.
    return protectedFiles(fs.readFileSync(a, 'utf8'), files, c && d ? checkoutReader(c, d) : null).join('\n');
  }
  if (cmd === 'schema') return JSON.stringify(SCHEMA);
  if (cmd === 'verdict') {
    let r = null;
    try { r = JSON.parse(fs.readFileSync(a, 'utf8')); } catch { /* malformed */ }
    return JSON.stringify(extractVerdict(r), null, 2);
  }
  if (cmd === 'review') {
    let v;
    try { v = JSON.parse(fs.readFileSync(a, 'utf8')); } catch { v = { verdict: 'ERROR', summary: 'no verdict file', findings: [] }; }
    const prot = fs.existsSync(b) ? fs.readFileSync(b, 'utf8').split('\n').filter(Boolean) : [];
    const review = reviewFor(v, prot, c);
    // Never post a credential: the judge read files a prompt could have pointed it at.
    if (carriesSecret(JSON.stringify(review), [process.env.CLAUDE_CODE_OAUTH_TOKEN, process.env.GH_TOKEN, process.env.MERGE_JUDGE_TOKEN])) {
      return JSON.stringify({ event: 'COMMENT', body: `${MARK}\n**Not judged**: the judge's answer was withheld because it carried a credential. No approval.` });
    }
    return JSON.stringify(review);
  }
  throw new Error('usage: merge-judge.mjs protected|schema|verdict|review');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = main(process.argv.slice(2));
  if (out) process.stdout.write(`${out}\n`);
}
