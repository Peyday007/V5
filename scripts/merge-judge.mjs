#!/usr/bin/env node
/**
 * The merge judge's plumbing (.github/workflows/merge-judge.yml). Plain Node, no dependencies, because it runs from
 * the trusted checkout before anything is installed.
 *
 *   protected <CODEOWNERS> <files.txt>        print the changed files an owner must review (CODEOWNERS semantics)
 *   schema                                    the JSON schema the judge's answer must satisfy
 *   verdict <claude-result.json>              extract the judge's structured answer; anything malformed is ERROR
 *   review <verdict.json> <protected.txt> <judge-step-outcome>
 *                                             the review to post: APPROVE only for an APPROVE verdict with no
 *                                             blocking finding, no owner-reviewed path and a successful judge step
 */
import fs from 'node:fs';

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

export function ownedPatterns(codeowners) {
  return codeowners.split('\n')
    .map((l) => l.replace(/#.*/, '').trim())
    .filter(Boolean)
    .map((l) => l.split(/\s+/))
    .filter((parts) => parts.length >= 2 && parts.slice(1).every((o) => o.startsWith('@') || o.includes('@')))
    .map((parts) => patternToRegExp(parts[0]));
}

export function protectedFiles(codeowners, files) {
  const pats = ownedPatterns(codeowners);
  return files.filter((f) => f && pats.some((re) => re.test(f)));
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

const MARK = '<!-- merge-judge -->';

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
  const [cmd, a, b, c] = argv;
  if (cmd === 'protected') {
    const files = fs.readFileSync(b, 'utf8').split('\n').map((s) => s.trim());
    return protectedFiles(fs.readFileSync(a, 'utf8'), files).join('\n');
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
    return JSON.stringify(reviewFor(v, prot, c));
  }
  throw new Error('usage: merge-judge.mjs protected|schema|verdict|review');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = main(process.argv.slice(2));
  if (out) process.stdout.write(`${out}\n`);
}
