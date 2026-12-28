#!/usr/bin/env node
/**
 * Finish the Job: an assignment ends DONE only when a check this script runs
 * says so — never because the session wrote "DONE".
 *
 * Measured 2026-11-03 (session_01QF5Tk9P9WiYWeXRCMDcviQ): the $10K session
 * read the plan (NOT_VIABLE), merged a PR recording that reading, scheduled a
 * check-in six hours out, and ended its turn. The check-in was a status read;
 * the $10K objective it belonged to had no owner until the owner noticed.
 *
 * Mechanism, reusing what exists instead of a second loop:
 *   - Continuation is the official Ralph Loop plugin's Stop hook
 *     (ralph-loop@claude-plugins-official): while `.claude/ralph-loop.local.md`
 *     names this session, every stop is refused and the prompt in it is fed back,
 *     bounded by its max_iterations. This file writes that state file; it adds no
 *     Stop hook of its own. Ralph's text "promise" is left unset, so nothing the
 *     session writes can end the loop — only `check` removing the file can.
 *   - The ledger (`.claude/finish-job/<session>.json`) holds the owner's
 *     requirements, copied from the owner's own message by the hook — not
 *     paraphrased by the session — and the evidence attached to each.
 *   - `check` runs the evidence itself (commands, git, the GitHub API) and adds
 *     the repository's own requirements: committed, pushed, merged into the
 *     canonical branch, the CI gate green on it, Deploy succeeded when deployable
 *     code changed. A requirement is done only when its evidence passes now.
 *   - WAITING releases the stop only when every open item waits on an armed,
 *     named wake; the next tool call after the wake re-arms the loop. Unchanged
 *     re-checks stall out after STALL_LIMIT, and a re-armed wait must back off.
 *   - The owner's restored words (restore-objective.mjs) carry this ledger's
 *     state after compaction or resume; the ledger is also printed into the
 *     transcript on every check, so a fresh container can rebuild it.
 *
 *   - A deadline the owner names (§112) is registered with an independent
 *     scheduler, tracked on the critical path, escalated early, and delivered at
 *     the deadline whatever is unfinished: `deadline status|set|register|
 *     estimate|defer|escalate|deliver`.
 *
 * Usage: `npm run finish -- <status|check|evidence|withdraw|wait|block|clear|add|init|dismiss|deadline> …`
 * Hook:  `node finish-job.mjs hook` (UserPromptSubmit, PreToolUse, SessionStart).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { delegateToCanonical } from './canonical.mjs';
import { humanMessages } from './restore-objective.mjs';
// The one deadline arithmetic (§113), shared with the server: plain node strips its types.
import { estimateKind, schedule, staffing } from '../../server/domain/deadlinePlan.ts';
// CODEOWNERS semantics, the same ones the merge judge applies.
import { protectedFiles } from '../../scripts/merge-judge.mjs';
import { PRIVATE_TRIAL_REMOTE, privateTrialGitArgs, verifyPrivateTrialDestination } from '../../scripts/engineering-trial-destination.mjs';
// What an owner ask may name (rule 11), shared with the engineering connector's blocker policy.
import { AUTH_FAILURE, citedRuns, dependsOn, ownerAskFindings } from '../../server/domain/ownerAsk.ts';

export const RALPH_FILE = '.claude/ralph-loop.local.md';
export const LEDGER_DIR = '.claude/finish-job';
export const MAX_ITERATIONS = 20;
export const STALL_LIMIT = 3;
/** Different approaches demanded on a repeated identical failure before STALLED releases the stop. */
export const MAX_STRATEGY_SHIFTS = 1;
export const RULE11 = [
  'SPEND_OVER_CEILING', 'IRREVERSIBLE_PRODUCTION_LOSS', 'LEGAL_RISK', 'SECRET_EXPOSED', 'MAJOR_NEWS', 'MISSING_AUTHORITY',
];
/** Paths whose change production does not run, so a merge of only these needs no Deploy. */
export const NON_DEPLOY = /^(docs\/|tests\/|\.claude\/|\.github\/|objectives\/)|\.md$/;
/** Evidence that proves nothing: it passes whatever the world looks like. */
const TRIVIAL = /^\s*(true|:|exit\s+0|echo\b|printf\b|sleep\b)|\|\|\s*(true|:)\s*$|;\s*(true|exit\s+0)\s*$/;
const WAKE = /^(task|monitor|pr|trigger|send_later|workflow|run|wakeup)[:\s]+\S+/i;
/** Tools that arm a wake: calling one must not re-arm the stop the wait just released. */
const WAKE_TOOLS = /send_later|create_trigger|subscribe_pr_activity|^Monitor$|^ScheduleWakeup$|^TaskOutput$/;
/** A prompt the harness delivered on someone else's behalf: a task, a subagent, a peer, a webhook. */
export const HARNESS_NOTICE =
  /^\s*(<(task-notification|system-reminder|agent-message|teammate-message|cross-session-message|webhook-payload|wake|event|command-|local-command)|\[SYSTEM NOTIFICATION)/;
const FINISH_CLI = /finish-job\.mjs|npm run (-s )?finish\b/;

const root = () => process.env.FINISH_JOB_ROOT || process.env.CLAUDE_PROJECT_DIR || process.cwd();
/** The time. FINISH_JOB_NOW exists for the tests; the scheduled tasks fire on the real clock whatever it says. */
const clock = () => (process.env.FINISH_JOB_NOW ? Date.parse(process.env.FINISH_JOB_NOW) : Date.now());
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const short = (s, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s).replace(/\s+/g, ' ');

// ---------------------------------------------------------------- requirements

const ITEM = /^\s{0,6}(?:\d+[.)]|[-*•])\s+\S/;

/**
 * An opening paragraph that is only a pleasantry ("Thanks.", "Looks good so far, thanks."). Everything else that opens a
 * message is kept: a statement kept by mistake costs the session one `--covered`, while an instruction dropped by a
 * keyword list is the very failure this ledger exists to stop (third review, 2026-12-03, listed a dozen real ones a
 * verb list dropped).
 */
const PLEASANTRY = /^(?:(?:hi|hello|hey|thanks|thank you|great|nice|ok|okay|good|cool|perfect|looks good|nice work|good work|well done)\b[\s,]*(?:so far|claude|again|for (?:this|that|the update))?[\s,.!]*)+$/i;

/** A short label line ("PRIORITY 1 — AUTHORITY", "SUCCESS:") that names the paragraphs under it. */
const HEADING = (s) => s.length <= 80 && (/:$/.test(s) || (/^[^a-z]+$/.test(s) && /[A-Z]{3}/.test(s)));

/**
 * Each list item of the owner's message, with the lines directly under it, and
 * each prose paragraph after the first item as a requirement of its own,
 * prefixed by the heading it sits under.
 *
 * 2026-11-11: a message listed its existing infrastructure, then gave PRIORITY
 * 1–3 as paragraphs, then a numbered demonstration. Lines were glued to the
 * last item whatever the blank lines said, so all three priorities became the
 * tail of "- GitHub PR, merge, CI, and deployment machinery" — one requirement,
 * shown truncated, satisfiable by evidence about a bullet. A blank line ends an
 * item; an indented line still continues it.
 */
export function requirementsFrom(text) {
  const items = [];
  const opening = [];
  let cur = null;
  let para = null;
  let gap = false;
  let heading = null;
  let itemTitle = false;
  // A sentence lead-in ("Do not stop merely because:") heads only the list it introduces; once that list ends, the
  // prose after it is back under the section it sits in (instruction compliance, 2026-12-04: "Continue independent,
  // authorized work …" was filed as "Do not stop merely because: Continue …", which reads as its opposite).
  let lead = null;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) {
      gap = true;
      para = null;
      continue;
    }
    if (ITEM.test(line)) {
      // An opening line run straight into the first item is that list's lead-in ("Ship the fix. Deadline 5pm:\n1. …"),
      // which its items restate; only an opening set apart by a blank line stands on its own.
      if (!items.length && para && !gap) opening.pop();
      items.push((cur = { text: t }));
      if (lead) lead.listed = true;
      // A numbered section title ("3. PROTECT THE EXISTING SYSTEM") names the paragraphs under it (2026-12-03: its
      // prose was filed under the previous section's "Reviewers must actively identify"). The next ordinary item ends it.
      const bare = t.replace(/^(?:\d+[.)]|[-*•])\s+/, '');
      if (/^[^a-z]+$/.test(bare) && /[A-Z]{3}/.test(bare) && bare.length <= 80) {
        heading = bare;
        itemTitle = true;
        lead = null;
      } else if (itemTitle && /^\d+[.)]\s/.test(t)) {
        heading = null;
        itemTitle = false;
      }
    } else if (cur && (!gap || /^\s{2,}/.test(line))) {
      cur.text += `\n${t}`;
    } else if (HEADING(t) && !(para && !gap)) {
      // A line ending in ':' that continues a paragraph is that sentence's end, not a heading (2026-12-04 11:54Z:
      // "A protected production change must not advance / to an owner approval request unless:" became the fragment
      // R23 and a false heading on R17-R21).
      lead = /[a-z]/.test(t) && /:$/.test(t) ? { outer: heading, listed: false } : null;
      heading = t.replace(/:$/, '');
      itemTitle = false;
      cur = null;
      para = null;
    } else if (items.length > 0) {
      if (lead?.listed) {
        heading = lead.outer;
        lead = null;
      }
      items.push((cur = { text: heading ? `${heading}: ${t}` : t }));
    } else if (para && !gap) {
      para.text += `\n${t}`;
    } else {
      opening.push((para = { text: t }));
    }
    gap = false;
  }
  // Prose before the first item, set apart from it, is the owner's opening instruction and a requirement too, after the items so
  // their numbering holds. 2026-12-03: "Proceed with the original implementation assignment … Do not repeat or expand
  // that experiment" opened the owner's message and never reached the ledger.
  return items.length ? [...items, ...opening.filter((o) => !PLEASANTRY.test(o.text.trim()))].map((i) => i.text) : [];
}

/**
 * The paragraphs of a message with no list: each is a requirement of its own. A label line ("PRIORITY 1:", "SUCCESS:")
 * heads the paragraphs after it; a sentence lead-in ("… exists on production at:") only the one paragraph it
 * introduces. 2026-12-04: the 08:42Z message held seven paragraphs (verify the workflow, do not investigate unrelated
 * integrations, report whether the migration is safe) and became one requirement, closed by one script.
 */
export function paragraphsFrom(text) {
  const out = [];
  let label = null;
  let lead = null;
  let cur = null;
  for (const line of String(text).split('\n')) {
    const t = line.trim();
    if (!t) {
      cur = null;
      continue;
    }
    if (cur) {
      cur.text += `\n${t}`;
      continue;
    }
    if (HEADING(t)) {
      if (/[a-z]/.test(t)) lead = t.replace(/:$/, '');
      else label = t.replace(/:$/, '');
      continue;
    }
    const prefix = lead ?? label;
    lead = null;
    out.push((cur = { text: prefix ? `${prefix}: ${t}` : t }));
  }
  return out.map((p) => p.text).filter((p) => !PLEASANTRY.test(p.trim()));
}

/** A sentence that tells the session to do something. */
const DIRECTIVE =
  /(?:^|[.!;:]\s+|\n\s*)(?:please\s+)?(?:do not|don't|never|always|stop|start|merge|deploy|ship|fix|build|implement|verify|confirm|validate|test|run|add|remove|make|create|update|finish|complete|continue|use|apply|integrate|preserve|ensure|give|report|send|keep|proceed|investigate|check|write|delete|revert|install|enable|disable|convert|establish|prepare|correct|defer|include|exclude|move|rename|push|release|restore|retry|rerun|re-run|only)\b/i;
/** "Continue.", "ok, go ahead", "thanks": a resume or an acknowledgement, which states no new requirement. */
const BARE = /^(?:(?:please|thanks?|thank you|ok(?:ay)?|great|good|yes|sure|continue|go on|go ahead|proceed|keep going|resume|carry on)\b[\s,.!]*)+$/i;

/**
 * A later owner message with no list that still instructs. 2026-12-04 11:11Z: eight prose instructions ("Stop requiring
 * individual owner merges …", "Test installation, authentication, model execution …", "The owner should not be your
 * debugging operator.") never reached the ledger, because a later message was added only when it had two list items;
 * the 20:53Z message ("Verify mandatory enforcement …") was then re-typed by the session as R24-R27 in its own words.
 */
export function laterInstruction(text) {
  const t = String(text).trim();
  if (!t || BARE.test(t) || /^\[[^\]\n]*\]$/.test(t)) return false;
  // One question is a question; a question among instructions does not make them one.
  if (/\?\s*$/.test(t) && !/\n\s*\n/.test(t)) return false;
  return isAssignment(t) || DIRECTIVE.test(t);
}

/** A message that asks for work, as opposed to a question or a "continue". */
export function isAssignment(text) {
  const t = text.trim();
  if (/\?\s*$/.test(t)) return false;
  if (requirementsFrom(t).length >= 2) return true;
  return t.length >= 300 && /\b(implement|build|fix|deploy|merge|ship|install|create|add|make|finish|complete|prove|run|write|update|remove|migrate|open|start|produce|research|find|launch|verify|test|reduce|increase|improve)\b/i.test(t);
}

/** The next free requirement number: a continuation ledger keeps a claim's ids, which need not be contiguous. */
const nextReqNumber = (l) => Math.max(0, ...l.requirements.map((r) => Number(/^R(\d+)$/.exec(String(r.id))?.[1] ?? 0))) + 1;

/** A ledger the hook opened from the scheduled continuation prompt, not from an owner's assignment. */
export const isScheduledLedger = (l) => !!l && (l.ownerDigests ?? []).length === 1 && /^Continuation run\b/.test(String(l.requirements[0]?.text ?? '')) && l.requirements.some((r) => String(r.text).includes('CONTINUATION.md'));

/**
 * Appends a later owner message's items, unless that message is already in the ledger.
 * 2026-12-03 a worker restart re-delivered the 09:04Z addendum as a fresh prompt at
 * 09:40Z and the ledger doubled (R57-R112 repeated R1-R56). A message is the same one when
 * its digest was seen before, or (for a ledger written before digests) when every item it
 * yields is already an owner requirement word for word.
 */
export function addOwnerMessage(l, text, at) {
  const items = requirementsFrom(text);
  if (items.length < 2 && !laterInstruction(text)) return false;
  const parts = items.length ? items : paragraphsFrom(text);
  if (!parts.length) return false;
  const digest = createHash('sha256').update(text.trim()).digest('hex');
  l.ownerDigests ??= [];
  if (l.ownerDigests.includes(digest)) return false;
  const known = new Set(l.requirements.filter((r) => String(r.source).startsWith('owner ')).map((r) => r.text));
  l.ownerDigests.push(digest);
  if (parts.every((t) => known.has(t))) return false;
  l.requirements.push(...makeReqs(text, nextReqNumber(l), `owner ${at}`));
  return true;
}

function makeReqs(text, start, source) {
  const items = requirementsFrom(text);
  const paras = items.length ? items : paragraphsFrom(text);
  return (paras.length ? paras : [text.trim()]).map((t, i) => ({
    id: `R${start + i}`, text: t, source, evidence: [], wait: null, block: null,
  }));
}

// ---------------------------------------------------------------- ledger + Ralph state

const ledgerPath = (sid) => path.join(root(), LEDGER_DIR, `${sid}.json`);
export function loadLedger(sid) {
  try {
    return JSON.parse(fs.readFileSync(ledgerPath(sid), 'utf8'));
  } catch {
    return null;
  }
}
function saveLedger(l) {
  fs.mkdirSync(path.dirname(ledgerPath(l.sessionId)), { recursive: true });
  fs.writeFileSync(ledgerPath(l.sessionId), `${JSON.stringify(l, null, 2)}\n`);
}
const isOpen = (l) => l && !['DONE', 'CANCELLED', 'DISMISSED', 'DELIVERED'].includes(l.status);

export function newLedger(sid, messages) {
  const [first, ...later] = messages;
  const reqs = makeReqs(first.text, 1, `owner ${first.at}`);
  const g = gitInfo(false);
  const l = {
    version: 1, sessionId: sid, createdAt: new Date().toISOString(), status: 'ACTIVE',
    base: g.ok ? g.canonicalHead : null, requirements: reqs, autoMarks: {},
    checks: 0, lastFp: null, same: 0, lastParkFp: null, unchangedParks: 0, cache: {},
    ownerDigests: [createHash('sha256').update(first.text.trim()).digest('hex')],
  };
  for (const m of later) addOwnerMessage(l, m.text, m.at);
  return l;
}

const ralphPath = () => path.join(root(), RALPH_FILE);
export function ralphState() {
  try {
    return fs.readFileSync(ralphPath(), 'utf8');
  } catch {
    return null;
  }
}

/** Write Ralph's state file: its Stop hook now refuses this session's stops. */
export function arm(l, body, { renew = false } = {}) {
  if (process.env.FINISH_JOB_STOP_DRIVER === 'codex') return;
  const prev = ralphState();
  const iteration = renew ? 1 : Number(prev?.match(/^iteration: (\d+)$/m)?.[1] ?? 1);
  fs.mkdirSync(path.dirname(ralphPath()), { recursive: true });
  fs.writeFileSync(
    ralphPath(),
    [
      '---', 'active: true', `iteration: ${iteration}`, `session_id: ${l.sessionId}`,
      `max_iterations: ${MAX_ITERATIONS}`, 'completion_promise: null', `started_at: "${new Date().toISOString()}"`, '---', '',
      body ?? continuePrompt(l, null),
    ].join('\n'),
  );
}
export function disarm(l) {
  if (process.env.FINISH_JOB_STOP_DRIVER === 'codex') return;
  const prev = ralphState();
  if (prev && prev.includes(`session_id: ${l.sessionId}`)) fs.unlinkSync(ralphPath());
}

function continuePrompt(l, verdict, shift = false) {
  const open = verdict?.open ?? l.requirements.map((r) => ({ id: r.id, text: r.text }));
  const lines = [
    `FINISH THE JOB — this assignment is not verified complete${verdict ? ` (check #${l.checks}: CONTINUE)` : ''}.`,
    ...(shift ? [`CHANGE STRATEGY: the same failing state ${STALL_LIMIT} checks running. Do not repeat the attempt behind these items; choose a different approach or owner first.`] : []),
    'Your written status is not read. The stop is released only by `npm run finish -- check` returning',
    'DONE, WAITING (every open item waits on an armed wake), BLOCKED (a rule-11 reason) or STALLED.',
    '', 'Actionable now:', ...open.map((o) => `- ${o.id}: ${short(o.text, 160)}${o.detail ? ` — ${short(o.detail, 160)}` : ''}`),
  ];
  if (verdict?.waiting?.length) {
    lines.push('', 'Waiting (fine — keep doing the actionable items meanwhile):', ...verdict.waiting.map((w) => `- ${w.id}: ${short(w.detail, 160)}`));
  }
  lines.push(
    '', 'Do the work, then attach proof the checker can run itself:',
    '  npm run finish -- evidence <id> --cmd "<test or probe>" | --pr <n> | --workflow deploy.yml --pr <n> | --http <url> --expect <text> | --covered R2,R3',
    '  npm run finish -- wait <id> --on "<what>" --wake "monitor:<id>|task:<id>|pr:<n>|run:<id>|trigger:<id>"',
    '  npm run finish -- block <id> --code <RULE-11 CODE> --detail "<why only the owner can>"',
    'Skill: .claude/skills/finish-the-job/SKILL.md',
  );
  return lines.join('\n');
}

// ---------------------------------------------------------------- the world

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: root(), encoding: 'utf8', timeout: opts.timeout ?? 60_000, maxBuffer: 32 << 20, ...opts });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${opts.both ? r.stderr ?? '' : ''}`.trim(), status: r.status };
}
const git = (...a) => run('git', a);

function repoSlug() {
  if (process.env.FINISH_JOB_REPO) return process.env.FINISH_JOB_REPO;
  const m = git('remote', 'get-url', 'origin').out.match(/([^/:]+)\/([^/]+?)(\.git)?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}
function gh(apiPath) {
  const r = run('gh', ['api', apiPath], { timeout: 30_000 });
  if (!r.ok) return null;
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
}

function gitInfo(fetch = true) {
  if (!git('rev-parse', '--git-dir').ok) return { ok: false };
  let canonical = 'main';
  try {
    canonical = fs.readFileSync(path.join(root(), '.github/CANONICAL_BRANCH'), 'utf8').trim() || 'main';
  } catch { /* default */ }
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').out;
  if (fetch) {
    git('fetch', '-q', 'origin', canonical);
    if (branch !== canonical && branch !== 'HEAD') git('fetch', '-q', 'origin', branch);
  }
  const dirty = git('status', '--porcelain', '--untracked-files=no').out;
  return {
    ok: true, canonical, branch, head: git('rev-parse', 'HEAD').out, dirty,
    canonicalHead: git('rev-parse', `origin/${canonical}`).out || null, slug: repoSlug(),
  };
}
const contains = (ancestor, descendant) => !!ancestor && !!descendant && git('merge-base', '--is-ancestor', ancestor, descendant).ok;

function prFor(g, number) {
  if (!g.slug) return null;
  if (number) return gh(`repos/${g.slug}/pulls/${number}`);
  const owner = g.slug.split('/')[0];
  const list = gh(`repos/${g.slug}/pulls?head=${owner}:${encodeURIComponent(g.branch)}&state=all&per_page=10`);
  return Array.isArray(list) ? list.find((p) => p.head?.sha === g.head) ?? null : null;
}

/** A successful run of `workflow` on the canonical branch at a commit containing `target`. */
function workflowPassed(g, workflow, target) {
  const runs = g.slug && gh(`repos/${g.slug}/actions/workflows/${workflow}/runs?branch=${g.canonical}&per_page=30`);
  if (!runs?.workflow_runs) return { ok: false, detail: `could not read ${workflow} runs from GitHub` };
  const covering = runs.workflow_runs.filter((r) => r.head_sha === target || contains(target, r.head_sha));
  // A Deploy superseded by a newer canonical tip ends `success` having released
  // nothing: its "Deploy to Fly" job is skipped. 2026-11-11 08:31–09:10, nine
  // such runs in a row while parallel sessions merged, and this check read each
  // as a release. A release is the job that releases.
  const released = (r) =>
    workflow !== 'deploy.yml' ||
    (gh(`repos/${g.slug}/actions/runs/${r.id}/jobs`)?.jobs ?? []).some((j) => /^Deploy to Fly/.test(j.name) && j.conclusion === 'success');
  const pass = covering.find((r) => r.conclusion === 'success' && released(r));
  if (pass) return { ok: true, detail: `${workflow} run ${pass.id} succeeded on ${pass.head_sha.slice(0, 7)}` };
  const live = covering.find((r) => r.status !== 'completed');
  if (live) return { ok: false, pending: `run:${live.id}`, detail: `${workflow} run ${live.id} is ${live.status}` };
  const failed = covering[0];
  return { ok: false, detail: failed ? `${workflow} run ${failed.id} ended ${failed.conclusion}` : `no ${workflow} run covers ${target.slice(0, 7)}` };
}

/** What the repository itself requires of finished work, whatever the session says. */
export function repoChecks(g, since = null) {
  if (!g.ok) return [];
  const items = [{ id: 'GIT-COMMIT', text: 'Every change is committed', ok: !g.dirty, detail: g.dirty ? `uncommitted: ${short(g.dirty, 160)}` : 'clean' }];
  if (g.branch === g.canonical || g.branch === 'HEAD' || !g.canonicalHead) return [...items, ...unpublished(g)];
  // The assignment's own work: since the canonical head it started from, so a merge does not hide it.
  const base = since && contains(since, g.head) ? since : git('merge-base', 'HEAD', `origin/${g.canonical}`).out;
  const files = base ? git('diff', '--name-only', base, 'HEAD').out.split('\n').filter(Boolean) : [];
  if (files.length === 0) return items;
  const pushed = contains(g.head, git('rev-parse', `origin/${g.branch}`).out);
  items.push({ id: 'GIT-PUSH', text: `Branch ${g.branch} is pushed`, ok: pushed, detail: pushed ? 'pushed' : 'HEAD is not on the remote branch' });
  const pr = prFor(g);
  const sameContent = git('diff', '--quiet', `origin/${g.canonical}`, 'HEAD', '--', ...files).ok;
  const merged = (pr?.merged_at && pr.base?.ref === g.canonical) || sameContent;
  const target = pr?.merge_commit_sha && contains(pr.merge_commit_sha, g.canonicalHead) ? pr.merge_commit_sha : g.canonicalHead;
  items.push({
    id: 'MERGE', text: `The work on ${g.branch} is merged into ${g.canonical} (owner's standing order: merge it yourself)`, ok: !!merged,
    detail: merged ? `merged${pr ? ` as PR #${pr.number}` : ''}` : `${files.length} changed file(s) not in origin/${g.canonical}${pr ? `; PR #${pr.number} is ${pr.state}` : '; no PR'}`,
  });
  if (!merged) return items;
  const wf = (f) => fs.existsSync(path.join(root(), '.github/workflows', f));
  if (wf('postgres-suite.yml')) items.push({ id: 'CI', text: `The full gate passed on the merged ${g.canonical} commit`, ...workflowPassed(g, 'postgres-suite.yml', target) });
  if (wf('deploy.yml') && files.some((f) => !NON_DEPLOY.test(f))) {
    items.push({ id: 'DEPLOY', text: `Deploy released and verified the merged commit (deployable files changed)`, ...workflowPassed(g, 'deploy.yml', target) });
  }
  return items;
}

// ---------------------------------------------------------------- a proof must test the requirement's own words

const LIST_MARKER = /^\s*(?:\d+[.)]|[-*•])\s+/;
const normReq = (s) => String(s).replace(LIST_MARKER, '').replace(/\s+/g, ' ').trim().toLowerCase();
/** At most this many words, a requirement is a fragment of the list it sits in ("- A test passes."), not an instruction. */
export const COVERABLE_WORDS = 5;

/**
 * Whether a requirement may be closed by other requirements' proofs (`--covered`) instead of a proof of its own: only a
 * title ("1. CONTINUOUS EXECUTION"), a lead-in ending in ':', a fragment of at most COVERABLE_WORDS words, or a duplicate
 * of a coverer. Everything else states an instruction of its own and needs a proof that tests it.
 *
 * Measured on the engineering trial's nine judged claims (2026-12-03/04): requirements closed by `--covered` were
 * NOT_MET 25 times against 43 MET; under this rule 21 of those 25 are refused and 4 remain coverable. The session
 * covered "Continue independent, authorized work wherever a useful next action exists" (R8), "Continue all feasible
 * authorized work …" (R124) and three more with the heading "1. CONTINUOUS EXECUTION", itself closed by a merged PR;
 * and "Convert the owner-intervention minimization requirement … into a mechanically enforced prerequisite" (R22) with
 * nine items proven only on an unmerged branch.
 */
export function coverable(text, coverers = []) {
  const body = String(text).replace(LIST_MARKER, '').trim();
  const n = normReq(text);
  const duplicate = coverers.some((c) => {
    const m = normReq(c);
    return m === n || n.endsWith(`: ${m}`) || m.endsWith(`: ${n}`);
  });
  if (duplicate) return true;
  return !/[a-z]/.test(body) || /:$/.test(body) || (body.match(/[A-Za-z0-9][\w'-]*/g) ?? []).length <= COVERABLE_WORDS;
}

/** Test runners and type checks read the checkout: on a branch that is not merged they prove the branch, not the outcome. */
const BRANCH_LOCAL = /\b(?:vitest|jest|mocha|tsc|node\s+--test|npm\s+(?:run\s+(?:-s\s+)?)?(?:test|typecheck)[\w:-]*|npx\s+tsx\s+tests\/)/;
/** A command that reads something beyond the checkout: the forge, a URL, the canonical branch, a remote. */
const BEYOND_CHECKOUT = /\bgh\s|\bcurl\b|\bwget\b|https?:\/\/|ls-remote|origin\/|FETCH_HEAD|\bflyctl\b|\bfly\s/;
export const branchOnly = (ev) => ev.kind === 'file' || (ev.kind === 'cmd' && BRANCH_LOCAL.test(ev.run) && !BEYOND_CHECKOUT.test(ev.run));

/**
 * A requirement proven only by tests, type checks or files of an unmerged branch is not done: it is done when the
 * branch is merged, so it takes MERGE's state (open, waiting or blocked) and says so. CLAUDE.md rule 5: a green test is
 * not done when the outcome is production working.
 *
 * 2026-12-04 (claims …9971261ade93, …ae8b7c6b8206, …bf7f93d0246e, …a5b2a1b319b4): R13-R21 — "Apply this immediately to
 * the current judge implementation", "The implementing agent must not be able to self-certify …" — were each [DONE] on
 * one `npx vitest run tests/finishJob.test.ts -t …` while the gate lived only in the open PR 1591. The judge found 7-8
 * of the 8 NOT_MET in every claim: "the gate condition exists only in open, unmerged PR 1591".
 */
export function holdUnmerged(l, rows, done, g = {}) {
  const merge = rows.find((r) => r.id === 'MERGE');
  if (!merge || merge.status === 'done') return [];
  const byId = new Map(l.requirements.map((r) => [r.id, r]));
  const held = new Set();
  for (let changed = true; changed; ) {
    changed = false;
    for (const row of rows) {
      const r = byId.get(row.id);
      if (!r || row.status !== 'done' || held.has(row.id) || !r.evidence.length) continue;
      if (!r.evidence.every((e) => branchOnly(e) || (e.kind === 'covered' && e.ids.some((x) => held.has(x))))) continue;
      held.add(row.id);
      done.delete(row.id);
      row.status = merge.status === 'blocked' || merge.status === 'waiting' ? merge.status : 'open';
      row.detail = `proven only on the unmerged branch${g.branch ? ` ${g.branch}` : ''} (${short(row.detail, 120)}); done when MERGE is — MERGE: ${short(merge.detail, 160)}`;
      changed = true;
    }
  }
  return [...held];
}

/** Runs one piece of evidence. Results are cached on the tree they ran against, pass or fail. */
function verify(ev, l, g, done) {
  switch (ev.kind) {
    case 'cmd': {
      // Judged before it runs and before any cache: evidence attached before this rule, or around the CLI, gets no pass.
      const judged = commandEvidence(ev.run, { root: root(), sessionFiles: sessionFiles(l, g) });
      if (judged.refuse) return { ok: false, detail: `\`${short(ev.run, 80)}\` refused as evidence — ${judged.refuse}` };
      const note = judged.kind === 'ARTIFACT' ? ` [artifact evidence: reads only ${judged.files.join(', ')}, which this assignment wrote — not a test of behaviour]` : '';
      // The world outside the tree is read afresh every check; a tree is keyed by its content, not its status lines.
      const world = READS_WORLD.test(ev.run);
      const key = sha(`${ev.run}\0${treeKey(g)}`);
      if (!world && l.cache[key]) return { ...l.cache[key], detail: `${l.cache[key].detail} (cached for this tree)` };
      const r = run('bash', ['-c', ev.run], { timeout: (ev.timeoutSec ?? 1200) * 1000, both: true });
      const res = { ok: r.ok, detail: `\`${short(ev.run, 80)}\` exit ${r.status ?? 'timeout'}: ${short(r.out.slice(-200), 200)}${note}` };
      if (!world) l.cache[key] = res;
      return res;
    }
    case 'pr': {
      const pr = prFor(g, ev.pr);
      const ok = !!pr?.merged_at && pr.base?.ref === g.canonical && contains(pr.merge_commit_sha, g.canonicalHead);
      return { ok, detail: pr ? `PR #${ev.pr} ${pr.merged_at ? `merged into ${pr.base?.ref}` : pr.state}` : `PR #${ev.pr} unreadable` };
    }
    case 'workflow': {
      const target = ev.sha ?? prFor(g, ev.pr)?.merge_commit_sha;
      return target ? workflowPassed(g, ev.workflow, target) : { ok: false, detail: `no commit for ${ev.workflow} (PR not merged?)` };
    }
    case 'http': {
      if (VACUOUS_EXPECT(ev.expect)) return { ok: false, detail: `${ev.url} refused as evidence — --expect "${ev.expect ?? ''}" is found in any page; name text only the outcome produces` };
      const r = run('curl', ['-fsS', '-m', '30', ev.url], { timeout: 40_000 });
      return { ok: r.ok && r.out.includes(ev.expect), detail: `${ev.url} ${r.ok ? (r.out.includes(ev.expect) ? 'contains' : 'lacks') : 'unreachable;'} "${short(ev.expect, 40)}"` };
    }
    case 'file': {
      const p = path.join(root(), ev.path);
      const ok = fs.existsSync(p) && (!ev.contains || fs.readFileSync(p, 'utf8').includes(ev.contains));
      return { ok, detail: `${ev.path} ${ok ? 'present' : 'missing or lacks text'}` };
    }
    case 'covered': {
      const owner = l.requirements.find((r) => r.evidence.includes(ev));
      const texts = ev.ids.map((id) => l.requirements.find((r) => r.id === id)?.text ?? '');
      if (owner && !coverable(owner.text, texts)) {
        return { ok: false, detail: `refused: ${owner.id} states an instruction of its own, and a covered-by proof closes only a title, a lead-in, a fragment of ≤${COVERABLE_WORDS} words or a duplicate — attach a proof that tests ${owner.id}'s own words (and withdraw this one)` };
      }
      const missing = ev.ids.filter((id) => !done.has(id));
      return { ok: missing.length === 0, detail: missing.length ? `waits on ${missing.join(', ')}` : `covered by ${ev.ids.join(', ')}` };
    }
    default:
      return { ok: false, detail: `unknown evidence ${ev.kind}` };
  }
}

/** A wait on a run or a PR is checked: one that already ended is no longer a reason to wait. */
function waitLive(w, g) {
  const m = w.wake.match(/^(run|workflow|pr)[:\s]+#?(\d+)/i);
  if (!m || !g.slug) return true;
  if (m[1].toLowerCase() === 'pr') return gh(`repos/${g.slug}/pulls/${m[2]}`)?.state !== 'closed';
  const runInfo = gh(`repos/${g.slug}/actions/runs/${m[2]}`);
  return !runInfo || runInfo.status !== 'completed';
}

// ---------------------------------------------------------------- evidence that establishes nothing

/*
 * A `--cmd` proves only what its exit status depends on. The diagnosis of 2026-12-03 (docs/ENGINEERING-PROCESS-
 * DIAGNOSIS-2026-12-03.md, "The premises, checked") found that any command that cannot meaningfully fail passed — `ls`,
 * `test -n x`, a grep over a file the session wrote — and the trial's claim records show the same shapes closing real
 * requirements on 2026-12-04 (claim 0f65e2ad…-bf7f93d0246e): `/tmp/…/scratchpad/verify-migration.sh` (a script outside
 * the repository that no checker or judge can read, and whose edits no cache key sees) and `git ls-remote --exit-code
 * origin refs/heads/production` for "V1 has repository access" (it passes in any clone). The exit status is judged by
 * what bash actually returns: the last list of a `;` sequence, `&&`/`||` folded left to right, the last stage of a
 * pipeline (every stage under `pipefail`). Unknown programs are assumed to assert; only commands known to pass
 * whatever the world says are refused, so the rule cannot refuse a real test.
 */

/** Commands whose exit status says only that something exists, was read or was fetched. */
const READERS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'stat', 'find', 'file', 'du', 'df', 'tree', 'pwd', 'date', 'which', 'type', 'whoami',
  'hostname', 'printenv', 'realpath', 'readlink', 'basename', 'dirname', 'sort', 'uniq', 'tee', 'cut', 'tr', 'column',
  'paste', 'nl', 'tac', 'rev', 'fold', 'xxd', 'od', 'base64', 'sha256sum', 'sha1sum', 'md5sum', 'shasum', 'sed', 'curl',
  'wget', 'cd', 'export', 'set', 'unset', 'sleep', 'echo', 'printf', 'true', ':', 'mkdir', 'touch', 'cp', 'mv', 'ln', 'rm',
]);
/** Commands that judge the contents of the files they are given. */
const FILE_READERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'cat', 'head', 'tail', 'wc', 'jq', 'sed', 'awk', 'gawk', 'sort', 'uniq', 'diff', 'cmp', 'test', '[', '[[', 'ls', 'stat', 'file', 'nl', 'tac']);
const INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'node', 'python', 'python3', 'tsx', 'ts-node', 'deno', 'bun', 'ruby', 'perl', 'source', '.']);
const WRAPPERS = new Set(['env', 'time', 'nice', 'nohup', 'command', 'exec', 'stdbuf', 'xargs', 'sudo']);
const COMPARE = new Set(['=', '==', '!=', '-eq', '-ne', '-lt', '-le', '-gt', '-ge', '=~', '-nt', '-ot', '<', '>']);
const SHELL_KEYWORD = /(?:^|[\s;&|(])(?:if|then|elif|for|while|until|do|done|case|esac|fi|function)(?=[\s;]|$)/;
/** A command that reads the world outside the tree: its result is not a function of the tree, so it is never cached. */
export const READS_WORLD = /(?:^|[\s|;&(`$])(?:gh|curl|wget|fly|flyctl|ssh|scp|psql|dig|nslookup|nc)(?=\s)|https?:\/\/|\bgit\s+(?:-C\s+\S+\s+)?(?:fetch|ls-remote|pull)\b/;
const KIND_RANK = { NOTHING: 0, ARTIFACT: 1, PROVES: 2 };

/** Splits at top-level separators — outside quotes, `$( … )`, backticks and parentheses. */
function topSplit(text, mode) {
  const parts = [];
  const ops = [];
  let cur = '';
  let q = null;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    const n = text[i + 1];
    if (q) {
      if (c === '\\' && q === '"') { cur += c + (n ?? ''); i += 1; continue; }
      if (c === q) q = null;
      cur += c;
      continue;
    }
    if (c === '\\') { cur += c + (n ?? ''); i += 1; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; cur += c; continue; }
    if (c === '(') depth += 1;
    if (c === ')' && depth > 0) depth -= 1;
    if (depth === 0) {
      const prev = text[i - 1];
      if (mode === 'list' && (c === ';' || c === '\n')) { parts.push(cur); cur = ''; continue; }
      if (mode === 'andor' && ((c === '&' && n === '&') || (c === '|' && n === '|'))) { parts.push(cur); ops.push(c + n); cur = ''; i += 1; continue; }
      if (mode === 'pipe' && c === '|' && n !== '|' && prev !== '|' && prev !== '>') { parts.push(cur); cur = ''; continue; }
    }
    cur += c;
  }
  parts.push(cur);
  return { parts: parts.map((p) => p.trim()), ops };
}

/** A stage's words, quotes removed; `sub` marks a word with an expansion (`$…` outside single quotes). */
function shellWords(stage) {
  const out = [];
  let cur = null;
  let q = null;
  let depth = 0;
  const add = (ch, sub = false) => {
    cur ??= { s: '', sub: false };
    cur.s += ch;
    if (sub) cur.sub = true;
  };
  for (let i = 0; i < stage.length; i += 1) {
    const c = stage[i];
    if (q === "'") { if (c === "'") q = null; else add(c); continue; }
    if (depth > 0) {
      if (c === '(') depth += 1;
      if (c === ')') depth -= 1;
      add(c, true);
      continue;
    }
    if (q === '"') {
      if (c === '"') q = null;
      else if (c === '$' && stage[i + 1] === '(') { depth = 1; add('$(', true); i += 1; } else add(c, c === '$' || c === '`');
      continue;
    }
    if (c === "'" || c === '"') { q = c; cur ??= { s: '', sub: false }; continue; }
    if (c === '$' && stage[i + 1] === '(') { depth = 1; add('$(', true); i += 1; continue; }
    if (/\s/.test(c)) { if (cur) out.push(cur); cur = null; continue; }
    add(c, c === '$' || c === '`');
  }
  if (cur) out.push(cur);
  return out;
}

/** A path the command names, relative to the repository, when it is a file inside it. */
function fileIn(word, ctx) {
  if (!word || word.startsWith('-') || word.startsWith('~')) return null;
  const abs = path.resolve(ctx.root, word);
  const rel = path.relative(ctx.root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  try {
    return fs.statSync(abs).isFile() ? rel.split(path.sep).join('/') : null;
  } catch {
    return null;
  }
}

/** A script the command runs from outside the repository: a scratchpad, /tmp, a home directory. */
function outsideTree(word, ctx, asScript) {
  if (!word || word.startsWith('-') || (!asScript && !word.includes('/'))) return false;
  const abs = word.startsWith('~/') ? path.join(os.homedir(), word.slice(2)) : path.resolve(ctx.root, word);
  const rel = path.relative(ctx.root, abs);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) return false;
  if (/^\/(?:usr|bin|sbin|opt|nix|snap|lib|etc|proc|dev)\//.test(abs)) return false;
  if (/(?:^|\/)(?:tmp|scratchpad)\//.test(abs) || word.startsWith('~/')) return true;
  try {
    return fs.statSync(abs).isFile() && (asScript || /^#!/.test(fs.readFileSync(abs, 'utf8').slice(0, 2)));
  } catch {
    return false;
  }
}

function judgeStage(text, ctx, depth) {
  const raw = shellWords(text);
  const ws = [];
  for (let i = 0; i < raw.length; i += 1) {
    const x = raw[i].s;
    if (/^\d*(?:>>?|<<?|>&|&>>?)$/.test(x)) { i += 1; continue; }
    if (/^\d*(?:>>?|<|&>)\S/.test(x)) continue;
    ws.push(raw[i]);
  }
  while (ws.length) {
    const h = ws[0].s;
    if (/^[A-Za-z_]\w*=/.test(h) || h === '!' || h === '{' || h === '(') { ws.shift(); continue; }
    if (h === 'timeout') {
      ws.shift();
      while (ws.length && (/^-/.test(ws[0].s) || /^\d+(?:\.\d+)?[smhd]?$/.test(ws[0].s))) ws.shift();
      continue;
    }
    if (WRAPPERS.has(h)) {
      ws.shift();
      while (ws.length && (/^-/.test(ws[0].s) || /^[A-Za-z_]\w*=/.test(ws[0].s))) ws.shift();
      continue;
    }
    break;
  }
  if (!ws.length) return { neutral: true };
  const cmd = ws[0].s;
  const name = path.basename(cmd);
  const args = ws.slice(1);
  const words = args.map((a) => a.s);
  const files = words.map((w) => fileIn(w, ctx)).filter(Boolean);
  if (['bash', 'sh', 'zsh', 'dash'].includes(name)) {
    const ci = words.indexOf('-c');
    if (ci >= 0 && words[ci + 1] !== undefined) return depth > 3 ? { kind: 'PROVES' } : { ...analyseCommand(words[ci + 1], ctx, depth + 1) };
  }
  if (INTERPRETERS.has(name)) {
    const script = words.find((w) => !w.startsWith('-'));
    return script && outsideTree(script, ctx, true) ? { outOfTree: script } : { kind: 'PROVES' };
  }
  if (name === 'npx') {
    const rest = words.filter((w) => !w.startsWith('-'));
    if (['tsx', 'ts-node', 'node'].includes(rest[0]) && rest[1] && outsideTree(rest[1], ctx, true)) return { outOfTree: rest[1] };
    return { kind: 'PROVES' };
  }
  if (outsideTree(cmd, ctx, false)) return { outOfTree: cmd };
  const reader = (proves) => ({ kind: proves ? (FILE_READERS.has(name) ? 'FILES' : 'PROVES') : 'NOTHING', files, fileReader: FILE_READERS.has(name) });
  if (name === 'test' || name === '[' || name === '[[') {
    const a = args.filter((x) => ![']', ']]', '!'].includes(x.s));
    if (a.some((x) => COMPARE.has(x.s))) return reader(a.some((x) => x.sub));
    if (a.length === 2 && (a[0].s === '-n' || a[0].s === '-z')) return reader(a[1].sub);
    return reader(false);
  }
  if (name === 'jq') return reader(words.some((w) => /^-[a-zA-Z]*e[a-zA-Z]*$|^--exit-status$/.test(w)));
  if (name === 'awk' || name === 'gawk') return reader(/\bexit\b/.test(words.join(' ')));
  if (name === 'gh') return { kind: words.includes('--exit-status') || (words[0] === 'pr' && words[1] === 'checks') ? 'PROVES' : 'NOTHING' };
  if (name === 'git') {
    const g = words.filter((w, i) => w !== '-C' && words[i - 1] !== '-C');
    const sub = g.find((w) => !w.startsWith('-'));
    const asserts =
      (['diff', 'diff-index', 'diff-files'].includes(sub) && g.some((w) => w === '--quiet' || w === '--exit-code')) ||
      (sub === 'merge-base' && g.includes('--is-ancestor')) || (sub === 'apply' && g.includes('--check')) ||
      ['grep', 'verify-commit', 'verify-tag', 'fsck'].includes(sub);
    return { kind: asserts ? 'PROVES' : 'NOTHING' };
  }
  if (READERS.has(name)) return reader(false);
  if (FILE_READERS.has(name)) return reader(true);
  return { kind: 'PROVES' };
}

function judgePipeline(text, ctx, depth) {
  const inner = /^\s*[({]([\s\S]*?)[)}]\s*$/.exec(text);
  if (inner && depth <= 3) return analyseCommand(inner[1].replace(/;\s*$/, ''), ctx, depth + 1);
  const stages = topSplit(text, 'pipe').parts.filter(Boolean).map((s) => judgeStage(s, ctx, depth));
  const out = stages.find((s) => s.outOfTree);
  if (out) return out;
  const live = stages.filter((s) => !s.neutral);
  if (!live.length) return { kind: 'NOTHING' };
  // An assertion over files is the session's own when every file the pipeline reads is one this session wrote.
  const fileKind = (s) => {
    if (s.kind !== 'FILES') return s.kind;
    const fed = live.every((x) => x.fileReader);
    const all = live.flatMap((x) => x.files ?? []);
    return fed && all.length && all.every((f) => ctx.sessionFiles.has(f)) ? 'ARTIFACT' : 'PROVES';
  };
  const kinds = live.map((s) => ({ ...s, kind: fileKind(s) }));
  const pick = ctx.pipefail ? kinds.reduce((a, b) => (KIND_RANK[b.kind] > KIND_RANK[a.kind] ? b : a)) : kinds.at(-1);
  return { kind: pick.kind, files: pick.kind === 'ARTIFACT' ? [...new Set(live.flatMap((x) => x.files ?? []))] : [] };
}

/** What a command's exit status can establish: PROVES, ARTIFACT (only text this session wrote), or NOTHING. */
function analyseCommand(text, ctx, depth = 0) {
  if (SHELL_KEYWORD.test(text)) return { kind: 'PROVES' };
  const lists = topSplit(text, 'list').parts.filter(Boolean);
  if (!lists.length) return { kind: 'NOTHING' };
  const judgeList = (list) => {
    const { parts, ops } = topSplit(list, 'andor');
    let acc = judgePipeline(parts[0], ctx, depth);
    for (let i = 1; i < parts.length && !acc.outOfTree; i += 1) {
      const next = judgePipeline(parts[i], ctx, depth);
      if (next.outOfTree) return next;
      // `a && b` passes only if both do, so it proves what either proves; `a || b` passes on either, so the weaker.
      const better = ops[i - 1] === '&&' ? KIND_RANK[next.kind] > KIND_RANK[acc.kind] : KIND_RANK[next.kind] < KIND_RANK[acc.kind];
      acc = better ? next : acc;
    }
    return acc;
  };
  const judged = lists.map(judgeList);
  const out = judged.find((j) => j.outOfTree);
  if (out) return out;
  // Without `set -e`, a `;` sequence exits with its last list's status: what came before proves nothing.
  if (!/(?:^|[\s;])set\s+-[a-zA-Z]*e/.test(text)) return judged.at(-1);
  return judged.reduce((a, b) => (KIND_RANK[b.kind] > KIND_RANK[a.kind] ? b : a));
}

/** The files this assignment wrote: changed since the ledger's base, and every uncommitted or untracked file. */
function sessionFiles(l, g) {
  if (g._sessionFiles) return g._sessionFiles;
  const set = new Set();
  if (g.ok) {
    const base = l?.base && contains(l.base, g.head) ? l.base : g.canonicalHead ? git('merge-base', 'HEAD', `origin/${g.canonical}`).out : '';
    const add = (out) => out.split('\n').filter(Boolean).forEach((f) => set.add(f));
    if (base) add(git('diff', '--name-only', base, 'HEAD').out);
    add(git('diff', '--name-only', 'HEAD').out);
    add(git('ls-files', '-o', '--exclude-standard').out);
  }
  return (g._sessionFiles = set);
}

/**
 * The verdict on one `--cmd` before it is run: `refuse` names why its exit status cannot establish any outcome; an
 * ARTIFACT kind means it only reads text this session wrote — accepted as artifact evidence, exactly as `--file` is,
 * and never as a test of behaviour (the INTENT gate sees it as a file).
 */
export function commandEvidence(run, ctx) {
  const pipefail = /\bpipefail\b/.test(run);
  const a = analyseCommand(run, { ...ctx, pipefail });
  if (a.outOfTree) return { kind: 'NOTHING', refuse: `OUT_OF_TREE: it runs ${a.outOfTree}, a script outside the repository — no checker or judge can read what it ran, and editing it invalidates no cached result. Commit the probe under scripts/ or write it inline.` };
  if (a.kind === 'NOTHING') return { kind: 'NOTHING', refuse: 'NO_ASSERTION: its exit status depends only on something existing, being listed or being fetched, not on the outcome — end it in an assertion on what it read (grep -q, test "$(…)" = …, jq -e) or run the behaviour itself.' };
  return { kind: a.kind, files: a.files ?? [] };
}

/** Tracked changes by content, untracked files by size and time: `git status` lines stay the same when a modified file changes again. */
function treeKey(g) {
  if (g._treeKey) return g._treeKey;
  const diff = run('git', ['diff', 'HEAD', '--binary']).out;
  const untracked = git('ls-files', '-o', '--exclude-standard').out.split('\n').filter(Boolean).slice(0, 5000).map((f) => {
    try {
      const s = fs.statSync(path.join(root(), f));
      return `${f}:${s.size}:${s.mtimeMs}`;
    } catch {
      return f;
    }
  });
  return (g._treeKey = sha(`${g.head ?? ''}\0${sha(diff)}\0${sha(untracked.join('\n'))}`));
}

/** An `--expect` too short to be anything but a substring of whatever the page returns. */
export const VACUOUS_EXPECT = (expect) => typeof expect !== 'string' || expect.trim().length < 3;

/**
 * Commits the session made on the canonical branch or a detached HEAD that no remote has: with no feature branch the
 * MERGE, CI and DEPLOY rows never appear, so before this a local commit checked DONE having published nothing.
 */
function unpublished(g) {
  if (!g.canonicalHead || !g.head) return [];
  const ahead = Number(git('rev-list', '--count', `origin/${g.canonical}..HEAD`).out || 0);
  if (!ahead) return [];
  const mb = git('merge-base', 'HEAD', `origin/${g.canonical}`).out;
  const files = mb ? git('diff', '--name-only', mb, 'HEAD').out.split('\n').filter(Boolean) : [];
  if (files.length && git('diff', '--quiet', `origin/${g.canonical}`, 'HEAD', '--', ...files).ok) return [];
  const where = g.branch === 'HEAD' ? 'a detached HEAD' : `local ${g.canonical}`;
  return [{ id: 'GIT-PUSH', text: `The work on ${where} reaches origin/${g.canonical}`, ok: false, detail: `${ahead} commit(s) at ${g.head.slice(0, 7)} are on no remote: nothing is published, merged or deployed` }];
}

// ---------------------------------------------------------------- the owner is not a debugging operator

/** Files a run can execute: a changed one of these is validated by running it, not by reading it. */
export const EXECUTABLE = /\.(ya?ml|[cm]?[jt]sx?|sh|py)$/;
/** A workflow that can reach production's credentials is not an isolated test of anything. */
const NOT_ISOLATED = /environment:\s*['"]?production\b|secrets\.(?!GITHUB_TOKEN\b)[A-Z0-9_]+/;
const PR_REF = /(?:#|\bPR\s*#?|\/pull\/)(\d{1,6})\b/gi;

function ghAll(apiPath, key = null) {
  const out = [];
  for (let page = 1; page <= 10; page += 1) {
    const sep = apiPath.includes('?') ? '&' : '?';
    const body = gh(`${apiPath}${sep}per_page=100&page=${page}`);
    const items = key ? body?.[key] : body;
    if (!Array.isArray(items)) return page === 1 ? null : out;
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

/**
 * The owner-request gate (owner's order, 2026-12-04: "the owner should not be your debugging operator"). A protected
 * production change may be put to the owner — a MISSING_AUTHORITY block, or a wait on the pull request — only when the
 * forge itself shows four things; the session's own word counts for none of them:
 *
 *   1. VALIDATED   every executable owner-only file in the pull request was executed, with exactly the pull request's
 *                  content (the same blob), by a successful isolated run on the session's branch: a workflow that holds
 *                  no production environment and no secret, whose own file or a file it runs names the changed file;
 *   2. EXHAUSTED   no isolated alternative is left untried: every such file has that run, and the latest isolated run
 *                  of that exact content passed. What only production's credentials can exercise is listed, as the
 *                  remainder that is ruled out of isolated testing, not excused from it;
 *   3. NECESSARY   `.github/CODEOWNERS` on the canonical branch makes at least one changed path the owner's alone, so
 *                  no other reviewer (the merge judge) and not the session can land it;
 *   4. CONSOLIDATED the owner is asked about one open pull request, not several.
 *
 * Unmet, the requirement is returned for correction (open, with the reason), the check answers CONTINUE and the stop
 * stays refused. With no open pull request into the canonical branch, nothing here applies: an owner-only login,
 * payment or secret is still a legitimate block. The gate decides only whether the owner may be asked, never what the
 * owner may approve: owner-only paths stay owner-only.
 */
export function ownerRequestGate(l, g) {
  if (!g.ok || !g.slug || g.branch === g.canonical || g.branch === 'HEAD') return null;
  const owner = g.slug.split('/')[0];
  const open = gh(`repos/${g.slug}/pulls?head=${owner}:${encodeURIComponent(g.branch)}&state=open&per_page=10`);
  const pr = Array.isArray(open) ? open.find((p) => p.base?.ref === g.canonical) : null;
  if (!pr) return null;
  // The forge's view of the pull request lags a push by seconds: judging that stale head would pass content nobody
  // ran. The pull request must be this checkout's HEAD.
  if (g.head && pr.head?.sha !== g.head) {
    return { pr: pr.number, ok: false, detail: `RETURNED FOR CORRECTION — PR #${pr.number} is at ${String(pr.head?.sha).slice(0, 7)} on GitHub, not this branch's HEAD ${g.head.slice(0, 7)}: push it, or check again once GitHub has it` };
  }
  const failures = [];
  const notes = [];
  const files = (ghAll(`repos/${g.slug}/pulls/${pr.number}/files`) ?? []).map((f) => f.filename);
  if (!files.length) return { pr: pr.number, ok: false, detail: `PR #${pr.number}: its changed files could not be read from GitHub` };

  // 1 + 2. VALIDATED and EXHAUSTED — runs on this branch, read from the forge.
  const blobs = new Map();
  const blobAt = (file, ref) => {
    const k = `${file}@${ref}`;
    if (!blobs.has(k)) blobs.set(k, gh(`repos/${g.slug}/contents/${file.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`)?.sha ?? null);
    return blobs.get(k);
  };
  const texts = new Map();
  const textAt = (file, ref) => {
    const k = `${file}@${ref}`;
    if (!texts.has(k)) {
      const c = gh(`repos/${g.slug}/contents/${file.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`);
      texts.set(k, c?.content ? Buffer.from(c.content, 'base64').toString('utf8') : null);
    }
    return texts.get(k);
  };
  // 3. NECESSARY — from the canonical branch's CODEOWNERS, never the pull request's own, with the judge's own reading
  // of a workflow on both sides (a secret-free workflow is the judge's, one that holds a credential is the owner's).
  const codeowners = git('show', `origin/${g.canonical}:.github/CODEOWNERS`).out;
  const ownerOnly = codeowners ? protectedFiles(codeowners, files, (side, file) => textAt(file, side === 'base' ? g.canonical : pr.head.sha)) : [];
  if (!ownerOnly.length) {
    failures.push(`NECESSARY: no changed path is the owner's alone under ${g.canonical}'s CODEOWNERS, so the merge judge approves it and this session merges it — do not ask the owner (ask for the judgment: gh workflow run merge-judge.yml --ref production -f pr=${pr.number}; then release-wait and merge)`);
  }

  /** What a run executed: its workflow file and every script or test file that file names, at the run's commit. */
  const corpus = new Map();
  const runCorpus = (r) => {
    if (!corpus.has(r.id)) {
      const wf = textAt(r.path, r.head_sha) ?? '';
      const named = [...new Set(wf.match(/(?:\.?[\w-]+\/)*[\w.-]+\.(?:sh|[cm]?[jt]sx?|py)\b/g) ?? [])];
      // A test file that names a workflow only reads it as text; it executes code it imports. So a workflow counts as
      // run only when the run's own workflow or a script it runs names it, and code also through a test file it runs.
      const isTest = (f) => /(^|\/)tests?\/|\.test\.[cm]?[jt]sx?$/.test(f);
      // A comment runs nothing: only code may name what a run executed.
      const code = (t) => t.replace(/^\s*(#|\/\/|\/?\*).*$/gm, '');
      const read = named.map((f) => ({ f, text: code(textAt(f, r.head_sha) ?? '') }));
      corpus.set(r.id, {
        isolated: !!wf && !NOT_ISOLATED.test(wf),
        text: [code(wf), ...read.map((x) => x.text)].join('\n'),
        scripts: [code(wf), ...read.filter((x) => !isTest(x.f)).map((x) => x.text)].join('\n'),
      });
    }
    return corpus.get(r.id);
  };
  const runs = (ghAll(`repos/${g.slug}/actions/runs?branch=${encodeURIComponent(pr.head.ref)}`, 'workflow_runs') ?? [])
    .filter((r) => r.status === 'completed' && r.head_branch === pr.head.ref && r.path)
    .sort((a, b) => Date.parse(b.created_at ?? 0) - Date.parse(a.created_at ?? 0));
  for (const file of ownerOnly) {
    if (!EXECUTABLE.test(file)) {
      notes.push(`${file}: not executable`);
      continue;
    }
    const want = blobAt(file, pr.head.sha);
    if (!want) {
      notes.push(`${file}: removed by the pull request`);
      continue;
    }
    const base = path.basename(file);
    const workflow = /\.ya?ml$/.test(file);
    // A run of the workflow itself executed it, though a workflow never names its own file. Another workflow runs it
    // only by its path in the repository: `actions/workflows/<name>/dispatches` asks the canonical branch's copy to run.
    const covering = runs.filter((r) => blobAt(file, r.head_sha) === want && runCorpus(r).isolated && (r.path === file || (workflow ? runCorpus(r).scripts.includes(file) : runCorpus(r).text.includes(base))));
    const latest = covering[0];
    if (!latest) failures.push(`VALIDATED: no isolated run on ${pr.head.ref} executed ${file} at the pull request's content (blob ${want.slice(0, 7)})`);
    else if (latest.conclusion !== 'success') failures.push(`EXHAUSTED: the latest isolated run of ${file} at this content, run ${latest.id}, ended ${latest.conclusion}`);
    else {
      const needs = [...new Set((workflow ? textAt(file, pr.head.sha) ?? '' : '').match(/secrets\.([A-Z0-9_]+)/g) ?? [])].map((s) => s.slice(8)).filter((s) => s !== 'GITHUB_TOKEN');
      notes.push(`${file}: run ${latest.id}${needs.length ? `; only production can exercise ${needs.join(', ')}` : ''}`);
    }
  }

  // 4. CONSOLIDATED — every owner ask on this ledger names this pull request or one that is no longer open.
  const asks = [...l.requirements, ...Object.values(l.autoMarks ?? {})]
    .flatMap((m) => [m?.block?.code === 'MISSING_AUTHORITY' ? m.block.detail : '', m?.wait?.wake ?? '', m?.wait?.on ?? ''])
    .join('\n');
  const others = [...new Set([...asks.matchAll(PR_REF)].map((m) => Number(m[1])))].filter((n) => n !== pr.number);
  const stillOpen = others.filter((n) => gh(`repos/${g.slug}/pulls/${n}`)?.state === 'open');
  if (stillOpen.length) failures.push(`CONSOLIDATED: the owner is asked about PR #${pr.number} and also #${stillOpen.join(', #')} — fold them into one`);

  return failures.length
    ? { pr: pr.number, ok: false, detail: `RETURNED FOR CORRECTION — the owner may not be asked to land PR #${pr.number} yet: ${failures.join(' | ')}` }
    : { pr: pr.number, ok: true, detail: `owner request verified for PR #${pr.number}: owner-only ${ownerOnly.join(', ')}; ${notes.join('; ')}` };
}

/** Whether a run the ask cites failed, and one of its failed jobs' logs shows a credential refused. */
function forgeShowsAuthFailure(g, text) {
  if (!g.slug) return false;
  for (const id of citedRuns(text)) {
    if (gh(`repos/${g.slug}/actions/runs/${id}`)?.conclusion !== 'failure') continue;
    const jobs = gh(`repos/${g.slug}/actions/runs/${id}/jobs`)?.jobs ?? [];
    for (const job of jobs.filter((j) => j?.conclusion === 'failure')) {
      if (AUTH_FAILURE.test(run('gh', ['api', `repos/${g.slug}/actions/jobs/${job.id}/logs`], { timeout: 30_000 }).out)) return true;
    }
  }
  return false;
}

/**
 * The one decision on a MISSING_AUTHORITY block, made where it is asked (`block`) and again at every `check` (owner's
 * objective, 2026-12-04: "Eliminate unnecessary owner intervention, avoidable handoffs, repeated approval requests, and
 * externalization of operational responsibility"). `ownerRequestGate` judges an ask to land this branch's open pull
 * request; every other MISSING_AUTHORITY was honoured on its words, and the claim trial rejected all of them (claims
 * 0f65e2ad-*, 63517c4b-*; engineering-trial-records, 2026-12-03/04): a merge with no pull request the gate could judge
 * (ac1ba316a087, ae8b7c6b8206), a "401-shaped" token fault the forge contradicted, a Settings change to a scheduled
 * carrier's environment (1708d3cc54ee), an acceptance rule to decide (1357a350b7f1), a duplicate of such a block, and a
 * report ("Give me the exact activation commands").
 *
 * It reads the ask as the engineering connector does (server/domain/ownerAsk.ts: LANDING, CHORE, DECISION, SPECULATIVE,
 * CREDENTIAL_CLAIM) and adds what only the ledger and the forge can answer:
 *   - REPORT     the requirement asks for a report, and a report needs no authority;
 *   - LANDING    a merge is left to `ownerRequestGate` while this branch has an open pull request; with none, every
 *                pull request the ask names is one the gate did not pass;
 *   - CREDENTIAL a credential fault stands only on a cited run whose log shows it;
 *   - DEPENDENCY a block that names another requirement is as good as that requirement's: not when it is done, not
 *                blocked, blocked in a cycle, or blocked on something that is not the owner's;
 *   - UNNAMED    with none of the above, it must name what only the owner holds (a secret, credential, login, account,
 *                payment, signature or admin permission).
 * The reason it is not the owner's, or null when it is a privilege only the owner holds.
 */
export function ownerAskRefusal(l, id, detail, gate, g, done = new Set()) {
  const reasons = askFaults(l, id, String(detail ?? ''), gate, g, done, new Set());
  return reasons.length ? `RETURNED FOR CORRECTION — not an authority only the owner holds (CLAUDE.md rule 11): ${[...new Set(reasons)].join(' | ')}` : null;
}

function askFaults(l, id, detail, gate, g, done, seen) {
  const reasons = [];
  const req = l.requirements.find((r) => r.id === id);
  const instruction = String(req?.text ?? '').replace(/^\s*(?:\d+[.)]|[-*•])\s+/, '').replace(/^[^:\n]{1,80}:\s+/, '');
  if (req && REPORT_ASK.test(instruction)) {
    reasons.push(`REPORT: ${id} asks for a report, and a report needs no authority: write it now — what is known, what is not and why — and attach its proof`);
  }
  const findings = ownerAskFindings(detail);
  for (const f of findings) {
    if (f.kind === 'LANDING') {
      // A pull request from this branch is judged by the owner-request gate (§131), which holds the row while it fails.
      const named = [...new Set([...detail.matchAll(PR_REF)].map((m) => Number(m[1])))];
      // Only the pull request the gate judged: an open PR on this branch must not carry a merge ask for another one
      // (found in operation 2026-12-05: with #1639 open and passing, "the owner must merge PR #1640" was accepted).
      // The ask must name that PR: one naming none would let a passing gate cover any merge (merge judge, #1655).
      const passed = gate();
      if (passed && named.length && named.every((n) => n === passed.pr)) continue;
      reasons.push(`LANDING ("${f.matched}"): a merge is this session's own (owner's standing order, 2026-11-01); the owner is asked to land a change only when the owner-request gate passes for this branch's open pull request (§131)${named.length ? `, and #${named.join(', #')} is not one it passed` : passed ? `, and this ask names no pull request — name #${passed.pr}, the one it passed` : ', and none has'} — merge it yourself through the merge judge, or check out its branch and run \`npm run finish -- owner-gate\``);
      continue;
    }
    if (f.kind === 'CREDENTIAL_CLAIM' && forgeShowsAuthFailure(g, detail)) continue;
    reasons.push(`${f.kind} ("${f.matched}"): ${f.reason}`);
  }
  // Every requirement the ask names, not only "needs R1": "OWNER-STEPS.md section 1, R1" defers to R1 as surely.
  const refs = [...new Set([...dependsOn(detail), ...[...detail.matchAll(/\bR(\d+)\b/g)].map((m) => `R${m[1]}`)])].filter((r) => r !== id && l.requirements.some((x) => x.id === r));
  for (const r of refs) {
    const dep = l.requirements.find((x) => x.id === r);
    if (done.has(r)) reasons.push(`DEPENDENCY: ${id} is blocked on ${r}, which is done: ${id} is actionable`);
    else if (seen.has(r)) reasons.push(`DEPENDENCY: ${id}'s block and ${r}'s depend on each other: neither names what only the owner holds`);
    else if (!dep.block) reasons.push(`DEPENDENCY: ${id} is blocked on ${r}, which is not blocked${dep.wait ? ` (it waits on ${dep.wait.wake}: wait on that instead)` : ''} — work on ${r}`);
    else if (dep.block.code === 'MISSING_AUTHORITY') {
      const inner = askFaults(l, r, String(dep.block.detail ?? ''), gate, g, done, new Set([...seen, id]));
      if (inner.length) reasons.push(`DEPENDENCY: it defers to ${r}, which is not the owner's either — ${id} rests on ${r}'s block, which does not hold: ${inner.join(' | ')}`);
    }
  }
  // A merge is judged above (by the gate or as LANDING), and a dependency by what it depends on; anything else that
  // names no owner-only privilege is refused on that alone, beside whatever else it is.
  if (!findings.some((f) => f.kind === 'LANDING') && !refs.length && !OWNER_ONLY.test(detail)) {
    reasons.push(`UNNAMED: MISSING_AUTHORITY must name what only the owner holds — a secret, credential, token, login, account, payment, signature or admin permission (rule 11); "${short(detail, 140)}" names none. A Settings change, an approval, an earlier instruction, a merge or a wait is not one: do the work, or put the change to the owner through a tool that asks him directly`);
  }
  return reasons;
}

/**
 * One request to the owner, never several (CONSOLIDATED, outside a pull request too): the distinct asks behind the
 * blocked rows, each once with every requirement it holds. The final report's YOU DO is exactly this and nothing else.
 */
export function ownerRequest(rows) {
  const asks = new Map();
  for (const r of rows.filter((x) => x.status === 'blocked')) {
    const ask = r.detail.replace(/ \[owner request verified[^\]]*\]$/, '');
    asks.set(ask, [...(asks.get(ask) ?? []), r.id]);
  }
  if (!asks.size) return null;
  return [`OWNER REQUEST (one message; the final report's YOU DO is exactly this — never a merge, deploy, setting, scheduled task, branch, worker or decision):`, ...[...asks].map(([ask, ids]) => `  - ${short(ask, 300)} (${ids.join(', ')})`)].join('\n');
}

// ---------------------------------------------------------------- instruction fidelity

/**
 * The instruction-fidelity gate (§128), the same one planning, research and engineering use: `scripts/intent.ts
 * finish-gate` judges this ledger — the registry of owner intents verifies, an intent binding the ledger carries is the
 * governing version and digest, and no requirement asking for a production or live outcome is closed only by tests, a
 * PR, a deploy run or a file. Absent in a repository without the control plane.
 */
/** Evidence as the gate must see it: a command that only reads text this assignment wrote is a file, not a test or a probe. */
function gateEvidence(evidence, l) {
  const ctx = { root: root(), sessionFiles: sessionFiles(l, gitInfo(false)) };
  return evidence.map((e) => {
    if (e.kind !== 'cmd') return e;
    const j = commandEvidence(e.run ?? '', ctx);
    return j.refuse ? { kind: 'refused', run: e.run } : j.kind === 'ARTIFACT' ? { kind: 'file', path: j.files.join(','), run: e.run } : e;
  });
}

export function intentGate(l) {
  if (!fs.existsSync(path.join(root(), 'scripts/intent.ts'))) return null;
  const tmp = path.join(os.tmpdir(), `finish-intent-${process.pid}-${Date.now()}.json`);
  try {
    fs.writeFileSync(tmp, JSON.stringify({ sessionId: l.sessionId ?? null, requirements: l.requirements.map((r) => ({ id: r.id, text: r.text, evidence: gateEvidence(r.evidence, l) })), intent: l.intent ?? null }));
    const r = spawnSync('npx', ['tsx', 'scripts/intent.ts', 'finish-gate', '--ledger', tmp], { cwd: root(), encoding: 'utf8', timeout: 120_000 });
    let out = null;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      return { ok: false, detail: `the intent gate did not answer: ${short((r.stderr || r.stdout || '').trim(), 300)}` };
    }
    return out.verdict === 'PASS'
      ? { ok: true, detail: `governing ${out.intent?.intentId ?? '?'} v${out.intent?.version ?? '?'} ${String(out.intent?.digest ?? '').slice(0, 12)}${out.referee ? ` — referee ${out.referee.verdict}` : ''}` }
      : { ok: false, detail: `refused: ${short(out.refusals.join(' | '), 900)}` };
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* gone */ }
  }
}

// ---------------------------------------------------------------- premature stopping

/*
 * The stop is released by WAITING, BLOCKED or STALLED. Each was reachable while authorized work remained (engineering
 * claim trial, engineering-trial-records, 2026-12-03/04): MISSING_AUTHORITY on a merge the session may make itself
 * (ac1ba316a087 R8-R11, ae8b7c6b8206 R8-R11), on a Settings change (1708d3cc54ee R35/R36/R117), on a superseded
 * instruction (1357a350b7f1 R58-R112), on a duplicate of such a block (R91/R92) and on a report (R11 "Give me the exact
 * activation commands"); a wait accepted on any `trigger:`/`task:`/`monitor:` text, on a PR or run that does not exist,
 * and on a background task that had already finished; STALLED reached by re-running `check` with nothing attempted
 * between. These refuse each at the check, so the stop stays refused and the requirement is returned as actionable.
 */

/** What only the owner holds (rule 11, MISSING_AUTHORITY): a secret, a credential, a login, an account, a payment, a signature. */
const OWNER_ONLY = /\b(?:secrets?|credentials?|tokens?|api[ -]?keys?|passwords?|passphrases?|log ?ins?|logins?|sign(?:ed|ing)?[ -]?(?:in|up|on)|signups?|accounts?|oauth|2fa|mfa|otp|one[- ]time codes?|verification codes?|payments?|pay|cards?|billing|bank\w*|purchases?|kyc|identity|passports?|signatures?|contracts?|admin(?:istrator)?s?)\b/i;
/** A requirement whose instruction is a report: answering it needs no authority. */
const REPORT_ASK = /^(?:(?:give|tell|send|show) me\b|(?:report|explain|describe|summari[sz]e|answer)\b)/i;
/** Wakes the forge can confirm exist. */
const FORGE_WAKE = /^(run|workflow|pr)[:\s]+#?(\d+)/i;

const activityPath = (sid) => path.join(root(), LEDGER_DIR, `${sid}.activity.jsonl`);
/** What the hook saw this session do: `act` (a tool call), `wake` (a call that arms a wake), `check`, `ended` (a task finished). Null before the hook saw anything. */
export function activity(sid) {
  let text;
  try {
    text = fs.readFileSync(activityPath(sid), 'utf8');
  } catch {
    return null;
  }
  return text.split('\n').flatMap((line) => {
    try {
      return line ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
}
function noteActivity(sid, entry) {
  try {
    fs.mkdirSync(path.dirname(activityPath(sid)), { recursive: true });
    fs.appendFileSync(activityPath(sid), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  } catch { /* a hook never fails the session */ }
}
/** A harness notice that a background task finished: a wait on it can no longer be woken by it. */
function noteEndedTasks(sid, prompt) {
  for (const n of prompt.split(/<\/task-notification>/)) {
    const task = n.match(/<task-id>\s*([^<\s]+)\s*<\/task-id>/)?.[1];
    if (task && /<status>\s*(completed|failed|killed|stopped|cancell?ed|error)\s*<\/status>/i.test(n)) noteActivity(sid, { kind: 'ended', task });
  }
}

/** Why a wait cannot wake the session for this item, or null when it can. */
export function waitFault(w, g, l) {
  const m = String(w.wake).match(FORGE_WAKE);
  if (m) {
    if (!g?.slug) return null;
    const pr = m[1].toLowerCase() === 'pr';
    if (gh(pr ? `repos/${g.slug}/pulls/${m[2]}` : `repos/${g.slug}/actions/runs/${m[2]}`)) return null;
    // Unreadable is not absent: only when the repository itself reads does a missing item mean "no such".
    return gh(`repos/${g.slug}`) ? `${w.wake} names no ${pr ? 'pull request' : 'run'} in ${g.slug}: a wake that does not exist never fires` : null;
  }
  const seen = activity(l.sessionId) ?? [];
  const task = String(w.wake).match(/^task[:\s]+(\S+)/i)?.[1];
  if (task && seen.some((a) => a.kind === 'ended' && a.task === task)) {
    return `task ${task} has already finished, so it will not wake this session again — act on its result`;
  }
  if (!seen.some((a) => a.kind === 'wake' && String(a.at) <= String(w.at ?? ''))) {
    return `no wake was armed in this session before this wait was recorded (send_later, a scheduled task, a Monitor, a background task or a PR subscription), so ${w.wake} cannot fire — arm it first, then wait on it`;
  }
  return null;
}

// ---------------------------------------------------------------- check

export function check(l, { fetch = true } = {}) {
  const g = gitInfo(fetch);
  l.checks += 1;
  pullReturned(l, { force: true });
  keepLease(l);
  const rows = [];
  const done = new Set();
  // Asked at most once a check, and only when something would put a question to the owner.
  let gate;
  const ownerGate = () => (gate === undefined ? (gate = ownerRequestGate(l, g)) : gate);
  const asksOwner = (mark) =>
    mark?.block?.code === 'MISSING_AUTHORITY' || (mark?.wait && /^pr[:\s]+#?\d+/i.test(mark.wait.wake) && Number(mark.wait.wake.match(/\d+/)[0]) === ownerGate()?.pr);
  const judge = (id, text, results, mark) => {
    const ok = results.length > 0 && results.every((r) => r.ok);
    let status = ok ? 'done' : 'open';
    let detail = results.map((r) => r.detail).join('; ') || 'no evidence attached';
    const held = !ok && asksOwner(mark) && ownerGate()?.ok === false;
    // One decision on an owner ask: the same `ownerAskRefusal` that refused it at `block`, now with what is done.
    const refused = !held && !ok && mark?.block?.code === 'MISSING_AUTHORITY' ? ownerAskRefusal(l, id, mark.block.detail, ownerGate, g, done) : null;
    let fault = null;
    if (held) {
      detail = ownerGate().detail;
    } else if (refused) {
      detail = `BLOCK REFUSED — ${refused}. ${detail}`;
    } else if (!ok && mark?.wait && !mark?.block && (fault = waitFault(mark.wait, g, l))) {
      detail = `WAIT REFUSED — ${fault}. ${detail}`;
    } else if (!ok && mark?.block) {
      status = 'blocked';
      detail = `${mark.block.code}: ${mark.block.detail}${mark.block.code === 'MISSING_AUTHORITY' && ownerGate()?.ok ? ` [${ownerGate().detail}]` : ''}`;
    } else if (!ok && mark?.wait) {
      if (waitLive(mark.wait, g)) {
        status = 'waiting';
        detail = `on ${mark.wait.on} (wake ${mark.wait.wake})`;
      } else detail = `the wait on ${mark.wait.wake} has ended — act on its result. ${detail}`;
    }
    if (status === 'done') done.add(id);
    rows.push({ id, text, status, detail, results });
  };
  // Covered-by evidence depends on other rows: judge plain ones first, then the
  // covered ones until nothing changes, so a heading covered by an item that is
  // itself covered is judged after that item (one pass left it open for ever).
  const isCovered = (r) => r.evidence.some((e) => e.kind === 'covered');
  for (const r of l.requirements.filter((x) => !isCovered(x))) judge(r.id, r.text, r.evidence.map((e) => verify(e, l, g, done)), r);
  const covered = l.requirements.filter(isCovered);
  for (let pass = 0; pass <= covered.length; pass += 1) {
    const before = done.size;
    for (const r of covered) {
      if (done.has(r.id)) continue;
      const results = r.evidence.map((e) => verify(e, l, g, done));
      if (results.every((x) => x.ok)) judge(r.id, r.text, results, r);
    }
    if (done.size === before) break;
  }
  for (const r of covered.filter((x) => !done.has(x.id))) judge(r.id, r.text, r.evidence.map((e) => verify(e, l, g, done)), r);
  for (const a of repoChecks(g, l.base)) {
    const hint = a.pending ? ` — watch it (Monitor) and \`npm run finish -- wait ${a.id} --on "${a.pending}" --wake ${a.pending}\`` : '';
    judge(a.id, a.text, [{ ok: a.ok, detail: `${a.detail}${hint}` }], l.autoMarks[a.id]);
  }
  holdUnmerged(l, rows, done, g);
  const intent = intentGate(l);
  if (intent) judge('INTENT', 'The DONE claim answers the governing owner intent: current version and digest, and no live or production outcome closed by proxy evidence (§128)', [intent], l.autoMarks?.INTENT);
  applyReturned(l, rows, done);
  stampItems(l, rows);
  const dl = deadlineState(l, clock(), done);
  if (dl && dl.phase !== 'DELIVERED') {
    trackRisk(l, dl);
    const gate = deadlineState(l, clock(), done)?.gate;
    const registered = !['UNSET', 'UNREGISTERED'].includes(dl.phase);
    rows.push({ id: 'DEADLINE', text: `Deadline ${l.deadline.at ?? '(not set)'} is registered with the independent scheduler and on track`, status: registered && !gate ? 'done' : 'open', detail: dl.detail, results: [] });
  }
  // The scheduled continuation prompt is not an assignment. Its ledger ends only by `dismiss` (nothing to continue)
  // or by being replaced through `trial continue`; evidence on it never makes it DONE or BLOCKED.
  if (isScheduledLedger(l) && !l.continuation) {
    rows.push({ id: 'CONTINUATION', text: 'The scheduled continuation run takes an assignment (`npm run -s trial -- continue`) or, with nothing to continue, is dismissed', status: 'open', detail: 'this ledger is the scheduler\'s prompt, not an owner\'s assignment', results: [] });
  }
  const by = (s) => rows.filter((r) => r.status === s);
  const verdict = { open: by('open'), waiting: by('waiting'), blocked: by('blocked'), done: by('done') };
  let word = verdict.open.length ? 'CONTINUE' : verdict.waiting.length ? 'WAITING' : verdict.blocked.length ? 'BLOCKED' : 'DONE';
  // Past the deadline the only next act is the delivery, whatever else is open.
  const due = dl?.phase === 'DUE' && word !== 'DONE';
  if (due) word = 'DELIVER';
  const fp = sha(JSON.stringify([g.head, sha(g.dirty ?? ''), rows.map((r) => [r.id, r.status, r.detail.replace(/ \(cached for this tree\)/g, '')])]));
  // Tool calls the hook saw since the session began; null where it saw none (the CLI run outside a session).
  const attempts = activity(l.sessionId)?.filter((a) => a.kind === 'act' || a.kind === 'wake').length ?? null;
  // Progress (a requirement newly verified) renews the loop's budget: the
  // iteration limit bounds unproductive stops, never a long objective that keeps
  // moving, and an objective that moved earns its strategy changes back.
  const progressed = l.doneCount !== undefined && done.size > l.doneCount;
  l.doneCount = done.size;
  if (progressed) l.strategyShifts = 0;
  let shift = false;
  if (word === 'CONTINUE' || word === 'DELIVER') {
    l.same = fp === l.lastFp ? l.same + 1 : 0;
    // STALLED counts failed attempts, not checks: a re-check with no tool call since the last one attempted nothing.
    if (fp === l.lastFp && attempts !== null && attempts === l.lastAttempts) {
      l.same -= 1;
      l.unattemptedChecks = (l.unattemptedChecks ?? 0) + 1;
    } else l.unattemptedChecks = 0;
    if (l.same >= STALL_LIMIT - 1) {
      // A repeated identical failure is first a demand for a different approach,
      // and only after that has also failed a reason to release the stop.
      if ((l.strategyShifts ?? 0) < MAX_STRATEGY_SHIFTS) {
        l.strategyShifts = (l.strategyShifts ?? 0) + 1;
        l.same = 0;
        shift = true;
      } else word = 'STALLED';
    }
  } else l.same = 0;
  l.lastFp = fp;
  l.lastAttempts = attempts;
  if (word === 'WAITING') {
    l.unchangedParks = fp === l.lastParkFp ? l.unchangedParks + 1 : 0;
    l.lastParkFp = fp;
  }
  if (due) word = 'DELIVER';
  l.status = word === 'CONTINUE' || word === 'DELIVER' ? 'ACTIVE' : word;
  if (word === 'DELIVER') arm(l, deliverPrompt(l));
  else if (word === 'CONTINUE') arm(l, continuePrompt(l, verdict, shift), { renew: progressed });
  else disarm(l);
  l.lastCheck = { at: new Date().toISOString(), word, revision: g.ok ? g.head : null, rows: rows.map(({ id, status, detail }) => ({ id, status, detail })) };
  saveLedger(l);
  // After the save: a Bash timeout during the capture can then lose only the capture, never the check's own result.
  if (word === 'DONE' || word === 'BLOCKED') {
    captureClaim(l, g);
    saveLedger(l);
  }
  return { word, verdict, rows, shift };
}

/**
 * The engineering claim trial (scripts/engineering-trial.ts): every DONE or BLOCKED check is recorded, with the owner's
 * verbatim words from the transcript, for a judge and an adjudicator that are not this session. Non-blocking: it never
 * changes the check's word, and a capture that cannot run is noted on the ledger, not raised. One record per distinct
 * claim (the same rows checked twice are one claim).
 */
/** Read native Codex owner turns only from the session rollout. Assistant and tool events are not authority. */
export function codexClaimOwner(jsonl, sessionId, digests) {
  const expected = new Set(digests ?? []);
  if (expected.size === 0) return [];
  const messages = new Map();
  let bound = false;
  for (const line of jsonl.split('\n')) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry?.type === 'session_meta') {
      if (entry.payload?.id !== sessionId) return [];
      bound = true;
    }
    const text = entry?.type === 'event_msg' && entry.payload?.type === 'user_message' ? entry.payload.message : null;
    if (!bound || typeof text !== 'string' || /^FINISH-JOB CODEX CONTINUATION\b|^Continuation run\b/.test(text.trim())) continue;
    const digest = createHash('sha256').update(text.trim()).digest('hex');
    if (expected.has(digest) && !messages.has(digest)) messages.set(digest, { at: entry.timestamp ?? '', text });
  }
  return messages.size === expected.size ? [...expected].map((digest) => messages.get(digest)) : [];
}

function assignmentOwner(l) {
  const native = process.env.FINISH_JOB_STOP_DRIVER === 'codex';
  const t = native ? process.env.FINISH_JOB_CODEX_TRANSCRIPT : transcriptFor(l.sessionId);
  if ((!t && !(native && l.continuation?.owner?.length)) || !fs.existsSync(path.join(root(), 'scripts/engineering-trial.ts'))) {
    throw new Error(t ? 'no trial script in this checkout' : 'no session transcript, so no owner words');
  }
  // The owner's words of this assignment: from its first message on, not earlier finished assignments in the session.
  const first = l.requirements.map((r) => String(r.source)).find((x) => x.startsWith('owner '))?.slice(6) ?? '';
  // The ledger dates a message by the hook's clock, a moment after the transcript does: allow ten minutes.
  const from = first && Number.isFinite(Date.parse(first)) ? Date.parse(first) - 10 * 60_000 : null;
  // A continuation's owner words are the assignment's, from its claim record, plus anything the owner said here; the
  // scheduled prompt that started this session is not the owner's.
  const inherited = l.continuation?.owner ?? [];
  const inheritedDigests = new Set(inherited.map((m) => createHash('sha256').update(m.text.trim()).digest('hex')));
  const localDigests = (l.ownerDigests ?? []).filter((digest) => !inheritedDigests.has(digest));
  const said = native
    ? (t ? codexClaimOwner(fs.readFileSync(t, 'utf8'), l.sessionId, localDigests) : [])
    : (t ? humanMessages(fs.readFileSync(t, 'utf8')).filter((m) => from === null || !Date.parse(m.at) || Date.parse(m.at) >= from) : []);
  if (native && said.length !== localDigests.length) {
    throw new Error('Codex owner turns could not be matched to the active ledger');
  }
  const since = Date.parse(l.createdAt) - 10 * 60_000;
  const owner = l.continuation ? [...l.continuation.owner, ...said.filter((m) => !/^Continuation run\b/.test(String(m.text)) && (!Date.parse(m.at) || Date.parse(m.at) >= since))] : said;
  // A ledger whose only owner words are the scheduler's (a scheduled session that dismissed and wrote its own) is
  // nobody's assignment: no claim, so it can never become one the next session continues.
  if (!l.continuation && owner.every((m) => /^Continuation run\b/.test(String(m.text).trim()))) {
    throw new Error('no owner words but the scheduler\'s; no record written');
  }
  return owner;
}

/** A failed renewal permits only explicitly read-only reconciliation, never a dispatch or a write. */
function checkpointReadOnly(e) {
  if (/^(Read|Grep|Glob|LS)$/.test(String(e.tool_name))) return true;
  if (e.tool_name !== 'Bash') return false;
  const command = String(e.tool_input?.command ?? '').trim();
  // No shell chaining, substitution, files written through redirection, or arbitrary flags.
  return /^(?:pwd|git status(?: --short| --branch| --porcelain)?|git remote -v|git rev-parse HEAD|git log -[1-9][0-9]?(?: --oneline)?|gh (?:issue|pr|run) view [0-9]+|gh run list|npm run -s trial -- (?:status(?: [a-zA-Z0-9_-]+)?|unfinished))$/.test(command);
}

const privateTrialConfigured = () => process.env.ENGINEERING_TRIAL_PRIVATE_REPO !== undefined ||
  process.env.ENGINEERING_TRIAL_PRIVATE_REPO_ID !== undefined;
const trialDestinationMismatch = (ledger) => ledger?.trialPrivateDestinationId != null &&
  (!privateTrialConfigured() || String(ledger.trialPrivateDestinationId) !== process.env.ENGINEERING_TRIAL_PRIVATE_REPO_ID);

/** Reuse the trial carrier to checkpoint active owner work before a terminal claim exists. */
function checkpointAssignment(sid, { force = false } = {}) {
  const l = loadLedger(sid);
  if (trialDestinationMismatch(l)) {
    return 'assignment checkpoint refused: the private destination configured for this assignment is missing or changed';
  }
  if (process.env.ENGINEERING_TRIAL_CHECKPOINTS !== '1') {
    return l?.trialPrivateDestinationId != null && isOpen(l)
      ? 'assignment checkpoint refused: a private assignment requires checkpoint enforcement'
      : '';
  }
  if (!l) return 'assignment checkpoint ledger could not be read';
  if ((!isOpen(l) && !(force && l.status === 'CANCELLED')) || (isScheduledLedger(l) && !l.continuation)) return '';
  const privateTrial = privateTrialConfigured();
  if (!privateTrial && !process.env.ENGINEERING_TRIAL_STORE && (process.env.ENGINEERING_TRIAL_PUBLIC_SAFE_ASSIGNMENT !== '1' ||
      !/^[a-f0-9]{64}$/.test(process.env.ENGINEERING_TRIAL_PUBLIC_OWNER_SHA256 ?? ''))) {
    return 'assignment checkpoint refused: explicit public-safe assignment authorization is required for the records branch';
  }
  const now = clock();
  const elapsed = now - Date.parse(l.checkpoint?.attemptedAt ?? '');
  let destinationId = null;
  if (privateTrial) {
    try {
      const destination = verifyPrivateTrialDestination(root());
      if (!destination) return 'assignment checkpoint refused: private destination could not be verified';
      privateTrialGitArgs(root(), destination);
      destinationId = destination.id;
    } catch {
      return 'assignment checkpoint refused: private destination could not be verified';
    }
  }
  if (!force && elapsed >= 0 && (l.checkpoint?.destinationId ?? null) === destinationId) {
    // A recent successful renewal is a bounded receipt of a six-hour lease.
    // Unknown or failed attempts never borrow that receipt, and can retry promptly.
    if (l.checkpoint?.savedAt === l.checkpoint?.attemptedAt && !l.checkpoint?.failure && elapsed < 10 * 60_000 &&
        l.checkpoint.publicOwnerSha === (process.env.ENGINEERING_TRIAL_PUBLIC_OWNER_SHA256 ?? null)) return '';
    if (l.checkpoint?.failure && elapsed < 15_000) return l.checkpoint.failure;
  }
  if (destinationId !== null) l.trialPrivateDestinationId = destinationId;
  l.checkpoint = { attemptedAt: new Date(now).toISOString(), destinationId, publicOwnerSha: process.env.ENGINEERING_TRIAL_PUBLIC_OWNER_SHA256 ?? null };
  try {
    const owner = assignmentOwner(l);
    const g = gitInfo(false);
    const git = g.ok ? { repo: g.slug, branch: g.branch, head: g.head, canonical: g.canonical, canonicalHead: g.canonicalHead } : null;
    const result = spawnSync('timeout', ['-k', '3', '15', 'npx', '--yes', 'tsx', 'scripts/engineering-trial.ts', 'checkpoint', '--ledger', '-'], {
      cwd: root(), encoding: 'utf8', input: JSON.stringify({ ...l, owner, git }), timeout: 20_000,
      env: { ...process.env, ...(process.env.FINISH_JOB_STOP_DRIVER === 'codex' ? { CODEX_THREAD_ID: sid } : { CLAUDE_CODE_SESSION_ID: sid }) },
    });
    if (result.status === 0 && result.stdout.trim() === 'checkpoint saved') l.checkpoint.savedAt = l.checkpoint.attemptedAt;
    else l.checkpoint.failure = short((result.stdout || result.stderr || 'checkpoint write returned no receipt').trim(), 300);
  } catch (error) {
    l.checkpoint.failure = short(String(error.message ?? error), 300) || 'checkpoint ownership could not be established';
  }
  saveLedger(l);
  return l.checkpoint.failure ?? '';
}

function captureClaim(l, g) {
  try {
    if (trialDestinationMismatch(l)) {
      throw new Error('claim capture refused: the private destination configured for this assignment is missing or changed');
    }
    const fp = sha(JSON.stringify([l.lastCheck.word, l.lastCheck.rows.map((r) => [r.id, r.status]), ...(l.trial?.returned ? [l.trial.returned.claimId] : [])]));
    l.trial ??= { captured: [] };
    l.trial.attempts ??= {};
    if (l.trial.captured.includes(fp)) return;
    // The scheduled continuation prompt is not an owner's assignment: a claim on it would put the scheduler's words in
    // the trial as the owner's. `init --continuation` replaces it with the assignment's own requirements.
    if (isScheduledLedger(l) && !l.continuation) {
      l.trial.skipped = { at: l.lastCheck.at, why: 'a ledger of the scheduled continuation prompt is not an assignment; no claim recorded' };
      return;
    }
    // A capture that keeps failing the same way is not retried for ever: three attempts per claim, then it is left noted.
    if ((l.trial.attempts[fp] ?? 0) >= 3) return;
    const owner = assignmentOwner(l);
    // Over stdin, not a temp file: a file has a window in which another process can rewrite it (review 4, H1).
    const input = JSON.stringify({
      ...l, owner,
      git: g.ok ? { repo: g.slug, branch: g.branch, head: g.head, canonical: g.canonical, canonicalHead: g.canonicalHead } : null,
    });
    // Synchronous: a DONE is usually the session's last check, so a capture left running in the background could fail
    // with nobody left to see or retry it (re-verification, 2026-12-03). DONE and BLOCKED checks are rare; the cost is
    // one capture's GitHub and production readings, once per distinct claim.
    l.trial.attempts[fp] = (l.trial.attempts[fp] ?? 0) + 1;
    saveLedger(l);
    // `timeout` signals the whole process group, so npx's tsx grandchild cannot write on after the attempt is over;
    // 75 s keeps a DONE check inside a Bash call's default 120 s. The readings have their own 45 s budget.
    const r = spawnSync('timeout', ['-k', '5', '75', 'npx', '--yes', 'tsx', 'scripts/engineering-trial.ts', 'capture', '--ledger', '-', '--fp', fp], { cwd: root(), encoding: 'utf8', input, timeout: 90_000 });
    l.trial.last = short(`${r.stdout ?? ''}${r.stderr ?? ''}`.trim(), 300);
    if (r.status === 0 && /^captured \S+ \(/m.test(r.stdout ?? '')) l.trial.captured.push(fp);
    else l.trial.failed = { at: new Date().toISOString(), why: l.trial.last || 'The trial writer returned no capture receipt.' };
  } catch (e) {
    l.trial = { ...(l.trial ?? { captured: [] }), skipped: { at: new Date().toISOString(), why: short(String(e?.message ?? e), 200) } };
  }
}

/** An explicit CLI check may have finished before the native hook supplied its rollout path. */
export function captureCodexTerminal(sessionId) {
  const ledger = loadLedger(sessionId);
  if (!ledger?.lastCheck || !['DONE', 'BLOCKED'].includes(ledger.lastCheck.word)) return;
  captureClaim(ledger, gitInfo(false));
  saveLedger(ledger);
}

// ---------------------------------------------------------------- the correction loop

/**
 * Rejected work returns to the session that can correct it (owner, 2026-12-04: "Ensure rejected work automatically
 * returns for correction, undergoes independent re-verification, and continues across interruptions and sessions").
 *
 * Until this, a verdict was the end of the line: it was written to engineering-trial-records and nothing carried it
 * back. Session 0f65e2ad claimed BLOCKED six times on 2026-12-04, every claim rejected; its 21:46Z claim repeated the
 * R13 deficiency the 21:26Z verdict had named twenty minutes earlier (the gate only in unmerged PR 1591), because the
 * session never saw that verdict. A continuing session got the findings only as a temp file `trial continue` wrote,
 * gone with its container and absent from every check.
 *
 * Now the ledger reads the verdict of its own newest claim (this session's, or the claim a continuation took over)
 * from the records, and an unaccepted one comes back as the judge's findings: each named requirement is held open,
 * with the finding as its detail, until its evidence, wait or block changes; the stop is re-armed; and the next claim
 * gets a fingerprint of its own, so it is recorded and judged afresh by a session that is not party to it.
 */
export const RETURN_POLL_MS = 10 * 60_000;
/** A continuation lease is renewed while the session works, this long before it would lapse. */
export const LEASE_RENEW_BEFORE_MS = 2 * 3_600_000;
const ACCEPTED_WORDS = new Set(['ACCEPT', 'BLOCKED_LEGITIMATE']);
const reqState = (r) => sha(JSON.stringify([r?.evidence ?? [], r?.wait ?? null, r?.block ?? null]));

/** The trial's records as this checkout reads them: the store `ENGINEERING_TRIAL_STORE` names, else the data branch. */
function trialRecords(ledger) {
  if (trialDestinationMismatch(ledger)) return null;
  const base = process.env.ENGINEERING_TRIAL_STORE;
  if (base && !privateTrialConfigured()) {
    const readRec = (p) => { try { return JSON.parse(fs.readFileSync(path.join(base, p), 'utf8')); } catch { return null; } };
    const list = (dir) => (fs.existsSync(path.join(base, dir)) ? fs.readdirSync(path.join(base, dir)) : []);
    return { readRec, list };
  }
  const rec = continuationRecords(ledger.sessionId);
  return !rec.stale && rec.readRec ? rec : null;
}

/** The ledger's own claims, newest first: this session's on this assignment, and the claim a continuation took over. */
function ownClaims(l, rec) {
  const digests = new Set(l.ownerDigests ?? []);
  const fullSha = (t) => createHash('sha256').update(String(t).trim()).digest('hex');
  // This assignment's: made since the ledger opened, or (a ledger rebuilt after a restart) carrying its owner words.
  const created = Date.parse(l.createdAt) - 10 * 60_000;
  return rec.list('claims')
    .filter((id) => id.startsWith(`${l.sessionId}-`) || id === l.continuation?.claimId)
    .map((id) => rec.readRec(`claims/${id}/claim.json`))
    .filter((c) => c && typeof c.claimedAt === 'string' && (c.id === l.continuation?.claimId
      || Date.parse(c.claimedAt) >= created
      || (Array.isArray(c.owner) && c.owner.some((m) => m && digests.has(fullSha(m.text))))))
    .sort((a, b) => b.claimedAt.localeCompare(a.claimedAt));
}

/**
 * Reads the verdict on this ledger's newest claim. Returns the return it newly records (an unaccepted verdict not seen
 * before), or null. `force` skips the poll interval (a check); hooks poll at most every RETURN_POLL_MS.
 */
export function pullReturned(l, { force = false } = {}) {
  if (!l?.trial?.captured?.length && !l?.continuation) return null;
  const now = clock();
  if (!force && l.trial?.returnPolledAt && now - Date.parse(l.trial.returnPolledAt) < RETURN_POLL_MS) return null;
  const rec = trialRecords(l);
  l.trial ??= { captured: [] };
  l.trial.returnPolledAt = new Date(now).toISOString();
  if (!rec) return null;
  const newest = ownClaims(l, rec)[0];
  if (!newest) return null;
  const v = rec.readRec(`claims/${newest.id}/verdict.json`);
  // Not judged yet: the claim awaits its independent verdict, and an older rejection is superseded by it.
  if (!v || typeof v.word !== 'string' || (v.claimId !== undefined && v.claimId !== newest.id)) return null;
  if (ACCEPTED_WORDS.has(v.word)) {
    if (l.trial.returned) (l.trial.returnsClosed ??= []).push({ claimId: l.trial.returned.claimId, by: newest.id, word: v.word });
    l.trial.returned = null;
    return null;
  }
  if (l.trial.returned?.claimId === newest.id) return null;
  const ownerDigests = new Set(l.ownerDigests ?? []);
  const knownTurns = (Array.isArray(newest.owner) ? newest.owner : [])
    .filter((m) => typeof m?.text === 'string' && ownerDigests.has(createHash('sha256').update(m.text.trim()).digest('hex')));
  const findings = (Array.isArray(v.findings) ? v.findings : []).filter((f) => f && f.status !== 'MET' && f.status !== 'NOT_MATERIAL')
    .map((f) => {
      const requirementId = String(f.requirementId);
      const quote = typeof f.text === 'string' ? f.text.trim() : '';
      const omission = /^X\d+$/.test(requirementId) && quote.length >= 8 && knownTurns.some((m) => m.text.includes(quote));
      return { requirementId, status: String(f.status), why: short(String(f.why ?? ''), 400), ...(omission ? { ownerQuote: quote } : {}) };
    });
  const byId = new Map(l.requirements.map((r) => [r.id, r]));
  l.trial.returned = {
    claimId: newest.id, word: v.word, judgedAt: v.at ?? null, returnedAt: new Date(now).toISOString(),
    firstDivergence: short(String(v.firstDivergence ?? ''), 400), findings,
    state: Object.fromEntries(findings.map((f) => [f.requirementId, reqState(byId.get(f.requirementId))])),
  };
  return l.trial.returned;
}

/** Holds each returned finding's requirement open, with the judge's words, until the session changes it. */
function applyReturned(l, rows, done) {
  const ret = l.trial?.returned;
  if (!ret) return;
  for (const f of ret.findings) {
    const row = rows.find((r) => r.id === f.requirementId);
    const r = l.requirements.find((x) => x.id === f.requirementId);
    if (!row || !r || reqState(r) !== ret.state[f.requirementId]) continue;
    row.status = 'open';
    done.delete(row.id);
    row.detail = `RETURNED FOR CORRECTION — the independent judge's ${ret.word} of claim ${ret.claimId}: ${f.status}: ${f.why} (held open until its evidence, wait or block changes; the next claim is judged afresh)`;
  }
}

function correctionPrompt(l, ret) {
  return [
    `RETURNED FOR CORRECTION — an independent judge did not accept claim ${ret.claimId} (${ret.word}${ret.judgedAt ? `, ${ret.judgedAt}` : ''}).`,
    ...(ret.firstDivergence ? [`First divergence: ${ret.firstDivergence}`] : []),
    'Each finding is a deficiency to correct, not a point to argue:',
    ...ret.findings.map((f) => `- ${f.requirementId} ${f.status}: ${f.why}${f.ownerQuote ? `\n  Omitted owner text: ${JSON.stringify(f.ownerQuote)}` : ''}`),
    '',
    continuePrompt(l, null),
  ].join('\n');
}

/**
 * Brings an unaccepted verdict back to the session whose ledger made the claim — on its next prompt or tool call,
 * whichever comes first, and after a restart or compaction too (the records are on origin, not in the container).
 * The ledger is reopened (even a DONE one) and the stop re-armed with the findings.
 */
export function returnRejected(sid) {
  try {
    const l = sid && loadLedger(sid);
    if (!l || ['CANCELLED', 'DISMISSED', 'DELIVERED'].includes(l.status)) return '';
    const polledBefore = l.trial?.returnPolledAt;
    const ret = pullReturned(l);
    if (!ret) {
      if (l.trial?.returnPolledAt !== polledBefore) saveLedger(l);
      return '';
    }
    l.status = 'ACTIVE';
    const prompt = correctionPrompt(l, ret);
    arm(l, prompt);
    saveLedger(l);
    return prompt;
  } catch {
    return '';
  }
}

/**
 * Keeps a continuation's lease while the session is still working on it. Session bbe9ab2c's lease on 63517c4b lapsed
 * at 2026-12-04T14:09Z mid-work and was re-taken only at 18:38Z: for 4.5 h the assignment was open to a second
 * session. Renewal is `trial continue <origin>` (the one lease writer), run from the check, at most every 10 minutes,
 * once the lease is within LEASE_RENEW_BEFORE_MS of lapsing.
 */
function keepLease(l) {
  try {
    if (!l.continuation?.origin || !isOpen(l)) return;
    const now = clock();
    if (l.continuation.renewTriedAt && now - Date.parse(l.continuation.renewTriedAt) < RETURN_POLL_MS) return;
    if (!fs.existsSync(path.join(root(), 'scripts/engineering-trial.ts'))) return;
    const rec = trialRecords(l);
    if (!rec) return;
    const last = rec.readRec(`continuations/${l.continuation.origin}.json`)?.leases?.at?.(-1);
    if (last && last.session === l.sessionId && Date.parse(last.until) - now > LEASE_RENEW_BEFORE_MS) return;
    if (last && last.session !== l.sessionId && Date.parse(last.until) > now) {
      l.continuation.lostTo = last.session;
      return;
    }
    l.continuation.renewTriedAt = new Date(now).toISOString();
    const r = spawnSync('timeout', ['-k', '5', '75', 'npx', '--yes', 'tsx', 'scripts/engineering-trial.ts', 'continue', l.continuation.origin],
      { cwd: root(), encoding: 'utf8', timeout: 90_000, env: { ...process.env, CLAUDE_CODE_SESSION_ID: l.sessionId } });
    let out = null;
    try { out = JSON.parse(r.stdout); } catch { /* a refusal, or nothing to continue */ }
    l.continuation.lease = out?.leaseUntil ? { until: out.leaseUntil } : { refused: short(`${r.stdout ?? ''}${r.stderr ?? ''}`.trim(), 200) };
  } catch { /* the check's own result never depends on the lease write */ }
}

export function report(l, res) {
  const say = {
    CONTINUE: res.shift
      ? `CHANGE STRATEGY (${l.strategyShifts}/${MAX_STRATEGY_SHIFTS}) — the same failing state ${STALL_LIMIT} checks running. The approach behind the open items below does not work: take a different root-cause hypothesis, a different path, or another owner (the Factory, or the maintainer route for a protected file) before checking again. Independent items do not wait on these.`
      : 'Actionable work remains. The stop stays refused: do it.',
    WAITING: `Every open item waits on an armed wake. The stop is released; the objective is NOT done and the next tool call re-arms it.${l.unchangedParks ? ` Unchanged since the last wait (${l.unchangedParks}x): a re-armed check-in must be ≥ ${minDelay(l)} min out.` : ''}`,
    BLOCKED: 'Everything left is blocked by a rule-11 reason. Report NOT DONE with each blocker.',
    STALLED: `The same failing state ${STALL_LIMIT} checks in a row. The stop is released; report NOT DONE with each open item. Do not repeat the same attempt.`,
    DONE: `Every requirement and repository check passed. Report DONE.${l.deadline?.scheduler ? ` Delete the deadline's scheduled task(s) ${[l.deadline.scheduler.trigger, l.deadline.scheduler.warn].filter(Boolean).join(', ')}.` : ''}`,
    DELIVER: 'The deadline has passed. Deliver now: `npm run finish -- deadline deliver`, and send its report as the final message. No extension, no further engineering.',
  }[res.word];
  const lines = [`FINISH-JOB ${res.word} — ${say}`];
  if (res.word === 'CONTINUE' && l.unattemptedChecks) lines.push(`  Nothing was attempted since the last check (${l.unattemptedChecks}x): a re-check is not an attempt and does not count toward STALLED. Work an open item.`);
  for (const r of res.rows) lines.push(`  [${r.status.toUpperCase().padEnd(7)}] ${r.id}: ${short(r.text, 70)} — ${short(r.detail, 200)}`);
  const ask = ownerRequest(res.rows);
  if (ask) lines.push(ask);
  const { cache, ...portable } = l;
  lines.push(`FINISH-JOB-LEDGER ${Buffer.from(JSON.stringify(portable)).toString('base64')}`);
  return lines.join('\n');
}

export const minDelay = (l) => Math.min(1440, 45 * 2 ** Math.max(0, l.unchangedParks));

// ---------------------------------------------------------------- deadline

/*
 * A deadline the owner names is a delivery commitment the session cannot move
 * (owner's permanent operating rule, 2026-11-17; §112). The ledger holds it; an
 * independent scheduler — a one-shot Claude Code Remote scheduled task the
 * session must register, firing whatever the session is doing and even after
 * its container is gone — enforces it; and this hook's clock enforces it
 * mid-turn. Past the deadline nothing but delivery runs.
 */

/** Minutes assumed for an open requirement with no estimate on the critical path. */
export const DEFAULT_ESTIMATE_MIN = 30;
/** The prompt the scheduler delivers begins with this, so it is never read as the owner's words. */
export const DEADLINE_FIRE = /^\s*\[DEADLINE SCHEDULER\]/;
const TIME_AFTER =
  '(?:today|tonight|tomorrow|noon|midnight|eod|cob|end\\s+of\\s+(?:the\\s+)?(?:day|week|month)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|' +
  '\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)\\b|\\d{1,2}:\\d{2}|\\d{4}-\\d{2}-\\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}|' +
  '(?:in\\s+)?\\d+\\s*(?:min|minute|hour|hr|day)s?\\b)';
/** A deadline word followed by a time: "deadline: 5pm", "by Friday", "due 2026-11-20", "within 3 hours". A rule about deadlines names none. */
const DEADLINE_WORDS = new RegExp(`\\b(?:hard\\s+deadline|deadline|due|no\\s+later\\s+than|by|within|before)\\b[\\s:—–-]*(?:is\\s+|at\\s+|on\\s+|of\\s+)?(?:the\\s+)?${TIME_AFTER}`, 'i');

/**
 * A money target over a window — "$10,000 customer cash within 30 days" — is a
 * constraint of the goal being worked on, not a time the session must deliver
 * by. The clause leading up to the deadline words names an amount of money.
 */
const MONEY_TARGET = /(?:[$€£]\s?\d[\d,.]*\s*[kKmM]?\b|\b\d[\d,.]*\s*(?:usd|dollars|eur|gbp)\b)[^.;,\n]*$/i;

/** The line of the owner's message that names a deadline, or null. */
export function deadlineIn(text) {
  text = String(text);
  const all = new RegExp(DEADLINE_WORDS.source, 'gi');
  let m = null;
  for (const hit of text.matchAll(all)) {
    const clause = text.slice(Math.max(0, hit.index - 80), hit.index);
    if (!MONEY_TARGET.test(clause)) {
      m = hit;
      break;
    }
  }
  if (!m) return null;
  const start = text.lastIndexOf('\n', m.index) + 1;
  const end = text.indexOf('\n', m.index);
  return short(text.slice(start, end < 0 ? undefined : end).trim(), 240);
}

const AUTO_IDS = ['GIT-COMMIT', 'GIT-PUSH', 'MERGE', 'CI', 'DEPLOY'];

/** Kinds the ledger's own ids are measured as; an owner requirement is REQUIREMENT. */
const ID_KIND = { 'GIT-COMMIT': 'GIT', 'GIT-PUSH': 'GIT', MERGE: 'MERGE', CI: 'CI', DEPLOY: 'DEPLOY' };
/** Where every finished deadline's per-item minutes are appended, and read back as history (§113). */
export const DURATIONS_FILE = path.join('.claude', 'finish-job', 'durations.jsonl');

function durationHistory() {
  try {
    return fs.readFileSync(path.join(root(), DURATIONS_FILE), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

/**
 * The open items as a dependency graph — owner requirements in parallel, then
 * commit → push → merge → CI → deploy, which wait on all of them — scheduled
 * on the deadline's workers. An item's minutes are its explicit estimate, else
 * its kind's measured history, else DEFAULT_ESTIMATE_MIN.
 */
export function deadlinePath(d, open, remaining) {
  const history = durationHistory();
  const owners = open.filter((id) => !AUTO_IDS.includes(id));
  const autos = AUTO_IDS.filter((id) => open.includes(id));
  const tasks = [
    ...owners.map((id) => ({ id, kind: 'REQUIREMENT', deps: [] })),
    ...autos.map((id, i) => ({ id, kind: ID_KIND[id], deps: i === 0 ? owners : [autos[i - 1]] })),
  ];
  const minutes = (t) => {
    if (d.estimates?.[t.id]) return d.estimates[t.id];
    const e = estimateKind(t.kind, history, DEFAULT_ESTIMATE_MIN);
    return e.measured ? e.plannedMin : DEFAULT_ESTIMATE_MIN;
  };
  const workers = Math.max(1, Number(d.workers) || 1);
  const plan = schedule(tasks, workers, minutes);
  const staff = staffing(tasks, remaining, Math.max(workers, 10), minutes);
  return { needed: Math.ceil(plan.elapsedMin), work: Math.ceil(plan.workMin), workers, fitWorkers: staff.minimumWorkers, usefulWorkers: staff.usefulWorkers, chain: plan.criticalPath };
}

/**
 * Where the deadline stands now. `done` is the set of verified ids (the last
 * check's, unless a fresher one is given). `gate` names what must happen before
 * any other work may: register the deadline, escalate a risk, or deliver.
 */
export function deadlineState(l, now = clock(), done = null) {
  const d = l?.deadline;
  if (!d) return null;
  if (d.delivered) return { phase: 'DELIVERED', detail: `delivered ${d.delivered.at}${d.delivered.met ? '' : ' (AFTER the deadline)'}` };
  if (!d.at) {
    return { phase: 'UNSET', gate: 'register', detail: `the owner named a deadline ("${short(d.ownerText ?? '', 100)}") and it is not set: \`npm run finish -- deadline set --at <ISO> --deliverable "<…>" --accept R1,R2\`` };
  }
  const at = Date.parse(d.at);
  const remaining = Math.floor((at - now) / 60_000);
  if (remaining <= 0) return { phase: 'DUE', gate: 'deliver', remaining, detail: `the deadline ${d.at} has passed: deliver now — \`npm run finish -- deadline deliver\`` };
  if (!d.scheduler) {
    return { phase: 'UNREGISTERED', gate: 'register', remaining, detail: `the deadline ${d.at} has no independent scheduler: create the scheduled task(s) \`npm run finish -- deadline status\` prints, then \`npm run finish -- deadline register …\`` };
  }
  const verified = done ?? new Set((l.lastCheck?.rows ?? []).filter((r) => r.status === 'done').map((r) => r.id));
  const ids = [...new Set([...l.requirements.map((r) => r.id), ...(l.lastCheck?.rows ?? []).map((r) => r.id).filter((id) => AUTO_IDS.includes(id))])];
  const path_ = ids.filter((id) => !verified.has(id) && !d.deferred?.[id]);
  const { needed, work, workers, fitWorkers, usefulWorkers, chain } = deadlinePath(d, path_, remaining);
  const failingAccept = (d.accept ?? []).filter((id) => !verified.has(id));
  const staffNote = workers > 1 || work !== needed ? ` (work ~${work} min over ${workers} worker(s); chain ${chain.join(' → ')})` : '';
  const helpNote = fitWorkers && fitWorkers > workers
    ? ` — ${fitWorkers} worker(s) would fit: \`npm run finish -- deadline workers --n ${fitWorkers}\` and staff them`
    : usefulWorkers > workers ? ` — more workers would not fit it; ${usefulWorkers} is the most that still shortens it` : '';
  const risk = needed > remaining ? `critical path ${path_.join(', ')} needs ~${needed} min${staffNote}; ${remaining} min remain${helpNote}` : null;
  const escalated = !!risk && !!d.riskSince && (d.escalations ?? []).some((e) => Date.parse(e.at) >= Date.parse(d.riskSince));
  return {
    phase: risk ? 'AT_RISK' : 'ON_TRACK', remaining, needed, path: path_, failingAccept, risk, escalated,
    gate: risk && d.riskSince && !escalated ? 'escalate' : null,
    detail: risk
      ? `AT RISK — ${risk}.${escalated ? ' Escalated to the owner.' : ' Tell the owner now: `npm run finish -- deadline escalate --note "<what will and will not be done by the deadline>"` and a PushNotification.'}`
      : `${remaining} min to ${d.at}; critical path ~${needed} min (${path_.join(', ') || 'nothing open'})`,
  };
}

/** Keeps the risk episode current: a risk first seen now needs an escalation made after now. */
function trackRisk(l, s, now = clock()) {
  const d = l.deadline;
  if (!d || !s) return false;
  if (s.risk && !d.riskSince) {
    d.riskSince = new Date(now).toISOString();
    return true;
  }
  if (!s.risk && d.riskSince && s.phase === 'ON_TRACK') {
    d.riskSince = null;
    return true;
  }
  return false;
}

/** The exact scheduled tasks to create: the deadline itself and an early warning. */
export function schedulerPlan(l, now = clock()) {
  const d = l.deadline;
  const at = Date.parse(d.at);
  const window = at - now;
  const what = short(d.deliverable ?? 'the assignment', 160);
  const deadline = {
    name: `Deadline: ${short(what, 60)}`, run_once_at: new Date(at).toISOString(),
    prompt: `[DEADLINE SCHEDULER] DEADLINE ${d.at} reached for: ${what}. Whatever you are doing, stop it: run \`npm run finish -- deadline deliver\` now and send the owner its report (completed work, unfinished work, failed acceptance criteria). No extension and no further engineering first. If the ledger is already DONE or DELIVERED, reply in one line.`,
  };
  if (window <= 30 * 60_000) return { deadline, warn: null };
  const warnAt = at - Math.max(10 * 60_000, Math.round(window * 0.25));
  return {
    deadline,
    warn: {
      name: `Deadline warning: ${short(what, 52)}`, run_once_at: new Date(warnAt).toISOString(),
      prompt: `[DEADLINE SCHEDULER] WARNING: the deadline ${d.at} for "${what}" is ${Math.round((at - warnAt) / 60_000)} min away. Run \`npm run finish -- check\` and \`npm run finish -- deadline status\`. If completion by the deadline is unlikely, escalate now (\`npm run finish -- deadline escalate --note …\` and tell the owner), defer nonessential work, and keep the acceptance criteria first.`,
    },
  };
}

/** Tools a deadline gate still allows: reading, notifying the owner, the scheduler, and the ledger's own CLI. */
const GATE_TOOLS = /^(Read|Grep|Glob|ToolSearch|Skill|PushNotification|SendUserFile|TaskList|TaskGet)$|send_message|create_trigger|list_triggers|get_trigger|send_later/;

/** Refuses moving or cancelling the registered deadline's own scheduled tasks: no autonomous extension. */
function schedulerTamper(l, tool, input) {
  const s = l.deadline?.scheduler;
  if (!s || l.deadline.delivered || !/update_trigger|delete_trigger/.test(tool)) return '';
  if (![s.trigger, s.warn].includes(String(input.trigger_id ?? ''))) return '';
  if (/delete_trigger/.test(tool) || input.run_once_at || input.cron_expression || input.enabled === false || input.prompt) {
    return `FINISH-THE-JOB DEADLINE: ${input.trigger_id} is the registered deadline's independent scheduler. It is not moved, disabled, rewritten or deleted before delivery — the deadline is not extended by the session (owner's rule 7). Only the owner can change it.`;
  }
  return '';
}

function deadlineGate(l, tool, input, command) {
  const tamper = schedulerTamper(l, tool, input);
  if (tamper) return tamper;
  const s = deadlineState(l);
  if (trackRisk(l, s)) saveLedger(l);
  const gate = deadlineState(l)?.gate;
  if (!gate) return '';
  if (gate === 'deliver') {
    const prev = ralphState();
    if (!prev || !prev.includes('DEADLINE REACHED')) arm(l, deliverPrompt(l));
  }
  if (GATE_TOOLS.test(tool) || (tool === 'Bash' && FINISH_CLI.test(command))) return '';
  const why = {
    register: 'register the deadline with the independent scheduler before any other work',
    escalate: 'completion by the deadline has become unlikely; report that to the owner before any other work',
    deliver: 'the deadline has passed; deliver what exists now. Continued engineering is not a substitute for the deliverable',
  }[gate];
  return `FINISH-THE-JOB DEADLINE: ${why}. ${deadlineState(l).detail}`;
}

function deliverPrompt(l) {
  return [
    `FINISH THE JOB — DEADLINE REACHED (${l.deadline.at}). Deliver now, even though the work may be incomplete.`,
    'Run `npm run finish -- deadline deliver`, then send the owner its report as your final message, verbatim:',
    'completed work, unfinished work and failed acceptance criteria, each listed. Do not extend the deadline and',
    'do not continue engineering instead of delivering.',
  ].join('\n');
}

/** The delivery: what is verified, what is not, and which acceptance criteria failed, at the moment of delivery. */
export function deliveryReport(l, res, now = clock()) {
  const d = l.deadline;
  const text = Object.fromEntries(l.requirements.map((r) => [r.id, r.text]));
  const line = (r) => `- ${r.id}${text[r.id] ? `: ${short(text[r.id], 160)}` : `: ${short(r.text, 160)}`} — ${short(r.detail, 220)}`;
  const accept = new Set(d.accept ?? []);
  const rows = res.rows.filter((r) => r.id !== 'DEADLINE');
  const completed = rows.filter((r) => r.status === 'done');
  const unfinished = rows.filter((r) => r.status !== 'done');
  const failed = unfinished.filter((r) => accept.has(r.id));
  const met = now <= Date.parse(d.at);
  const pass = failed.length === 0 && unfinished.length === 0;
  return [
    `# Deadline delivery — ${pass ? 'ACCEPTED' : failed.length ? 'ACCEPTANCE FAILED' : 'INCOMPLETE'}`,
    '',
    `- Deadline: ${d.at} (${met ? 'delivered on time' : 'delivered AFTER the deadline'}, at ${new Date(now).toISOString()})`,
    `- Deliverable: ${d.deliverable}`,
    `- Acceptance criteria: ${[...accept].join(', ') || 'none named'}`,
    ...(d.escalations?.length ? [`- Escalated: ${d.escalations.map((e) => `${e.at} — ${short(e.note, 120)}`).join('; ')}`] : []),
    '',
    `## Completed work (verified) — ${completed.length}`,
    ...(completed.length ? completed.map(line) : ['- none']),
    '',
    `## Unfinished work — ${unfinished.length}`,
    ...(unfinished.length ? unfinished.map((r) => `${line(r)}${d.deferred?.[r.id] ? ` [deferred as nonessential: ${short(d.deferred[r.id], 100)}]` : ''}`) : ['- none']),
    '',
    `## Failed acceptance criteria — ${failed.length}`,
    ...(failed.length ? failed.map(line) : ['- none']),
    '',
  ].join('\n');
}

/** Each item's first-open and first-done times, so a delivery can say what each actually took (§113). */
function stampItems(l, rows, now = clock()) {
  const d = l.deadline;
  if (!d?.at || d.delivered) return;
  const t = new Date(now).toISOString();
  d.openedAt ??= {};
  d.doneAt ??= {};
  for (const r of rows) {
    if (r.id === 'DEADLINE') continue;
    d.openedAt[r.id] ??= t;
    if (r.status === 'done') d.doneAt[r.id] ??= t;
  }
}

/** Appends what each finished item took, and how the deadline went, to the history the next estimate reads. */
function learnFromDeadline(l, res, now = clock()) {
  const d = l.deadline;
  const lines = [];
  for (const [id, done] of Object.entries(d.doneAt ?? {})) {
    const opened = d.openedAt?.[id];
    if (!opened) continue;
    const minutes = Math.round((Date.parse(done) - Date.parse(opened)) / 6_000) / 10;
    lines.push({ kind: AUTO_IDS.includes(id) ? ID_KIND[id] : 'REQUIREMENT', minutes, failed: false, source: 'finish-job', id, deadline: d.at, session: l.sessionId });
  }
  const unfinished = res.rows.filter((r) => r.id !== 'DEADLINE' && r.status !== 'done').map((r) => r.id);
  lines.push({
    type: 'review', kind: 'DEADLINE', deadline: d.at, session: l.sessionId, acceptance: d.acceptance ?? null,
    deliveredAt: new Date(now).toISOString(), met: now <= Date.parse(d.at), unfinished,
    escalations: (d.escalations ?? []).length, staffing: d.staffing ?? [],
  });
  // A review line is not a duration sample: estimateKind only reads rows whose kind it was asked for.
  try {
    fs.mkdirSync(path.dirname(path.join(root(), DURATIONS_FILE)), { recursive: true });
    fs.appendFileSync(path.join(root(), DURATIONS_FILE), lines.map((x) => JSON.stringify(x)).join('\n') + '\n');
  } catch {
    /* learning is best-effort; the delivery itself must not fail on it */
  }
}

function deadlineCli(l, sub, id, flags, now = clock()) {
  const fail = (m) => ({ code: 1, out: `FINISH-JOB DEADLINE: ${m}` });
  const d = l.deadline;
  const exists = (x) => l.requirements.some((r) => r.id === x) || AUTO_IDS.includes(x);
  const ok = (m) => {
    saveLedger(l);
    return { code: 0, out: `FINISH-JOB DEADLINE: ${m}` };
  };
  if (sub === 'status' || !sub) {
    if (!d) return { code: 0, out: 'FINISH-JOB DEADLINE: this assignment has no deadline.' };
    const s = deadlineState(l, now);
    const lines = [`FINISH-JOB DEADLINE ${s.phase} — ${s.detail}`];
    if (d.at) lines.push(`  deliverable: ${d.deliverable}`, `  acceptance criteria: ${(d.accept ?? []).join(', ')}`);
    if (d.scheduler) lines.push(`  scheduler: ${d.scheduler.trigger} at ${d.scheduler.at}${d.scheduler.warn ? `; warning ${d.scheduler.warn} at ${d.scheduler.warnAt}` : ''}`);
    else if (d.at) {
      const p = schedulerPlan(l, now);
      lines.push('  Register it: call create_trigger (claude-code-remote) with exactly these, then `npm run finish -- deadline register --trigger <trig_…> --at <run_once_at>' + (p.warn ? ' --warn <trig_…> --warn-at <run_once_at>`' : '`'));
      for (const [k, t] of Object.entries(p)) if (t) lines.push(`  ${k}: ${JSON.stringify({ ...t, initiation: 'human_request' })}`);
    }
    return { code: 0, out: lines.join('\n') };
  }
  if (sub === 'set') {
    const at = Date.parse(String(flags.at ?? ''));
    if (!Number.isFinite(at)) return fail('set needs --at <ISO-8601 time with a zone, e.g. 2026-11-17T22:00:00Z>.');
    if (at <= now) return fail(`${new Date(at).toISOString()} is not in the future.`);
    const accept = typeof flags.accept === 'string' ? flags.accept.split(',').map((s) => s.trim()).filter(Boolean) : d?.accept;
    const deliverable = typeof flags.deliverable === 'string' ? flags.deliverable : d?.deliverable;
    if (!deliverable || !accept?.length) return fail('set needs --deliverable "<the final deliverable>" and --accept <requirement ids that are its acceptance criteria>.');
    const unknown = accept.filter((x) => !exists(x));
    if (unknown.length) return fail(`no requirement ${unknown.join(', ')} (add one with \`npm run finish -- add "<criterion>"\`).`);
    const next = l.deadline ?? (l.deadline = { ownerText: null });
    if (next.at && at > Date.parse(next.at)) {
      // Rule 7: only the owner moves a deadline later, in a message after it was set.
      const rev = next.ownerRevision;
      if (!rev || Date.parse(rev.at) <= Date.parse(next.setAt)) {
        return fail(`refused: ${new Date(at).toISOString()} is later than the deadline ${next.at}. The session never extends a deadline; only a new owner message naming one can.`);
      }
      next.ownerRevision = { ...rev, usedAt: new Date(now).toISOString() };
    }
    if (next.at && next.delivered) return fail('this deadline was already delivered.');
    (next.history ??= []).push({ at: new Date(now).toISOString(), from: next.at ?? null, to: new Date(at).toISOString() });
    const moved = next.at && Date.parse(next.at) !== at;
    Object.assign(next, { at: new Date(at).toISOString(), setAt: new Date(now).toISOString(), deliverable, accept, estimates: next.estimates ?? {}, deferred: next.deferred ?? {}, escalations: next.escalations ?? [] });
    if (moved || !next.scheduler) next.scheduler = null;
    // Accepting a deadline is a forecast (§113): what the open work needs, on how many workers, against the window.
    const window = Math.floor((at - now) / 60_000);
    const open = [...new Set([...l.requirements.map((r) => r.id), ...AUTO_IDS])].filter((x) => !(l.lastCheck?.rows ?? []).some((r) => r.id === x && r.status === 'done') && !next.deferred?.[x]);
    const f = deadlinePath(next, open, window);
    next.acceptance = { at: new Date(now).toISOString(), windowMin: window, neededMin: f.needed, workMin: f.work, workers: f.workers, fitWorkers: f.fitWorkers };
    saveLedger(l);
    const verdict = f.needed <= window
      ? `FEASIBLE: ~${f.needed} min on ${f.workers} worker(s) (work ~${f.work} min) in a ${window}-min window.`
      : f.fitWorkers
        ? `NEEDS RESOURCES: ~${f.needed} min on ${f.workers} worker(s) misses the ${window}-min window; ${f.fitWorkers} worker(s) fit — \`npm run finish -- deadline workers --n ${f.fitWorkers}\` and staff them.`
        : `INFEASIBLE AT ACCEPTANCE: ~${f.needed} min even on ${f.usefulWorkers} worker(s) (chain ${f.chain.join(' → ')}); the window is ${window} min. Tell the owner now — the limiting chain, the earliest completion, the alternatives — with \`npm run finish -- deadline escalate\`.`;
    return { code: 0, out: `FINISH-JOB DEADLINE: set to ${next.at}. ${verdict}\n${deadlineCli(l, 'status', null, {}, now).out}` };
  }
  if (!d?.at) return fail('no deadline is set (`npm run finish -- deadline set …`).');
  if (sub === 'register') {
    const p = schedulerPlan(l, now);
    const near = (a, b) => Math.abs(Date.parse(String(a)) - Date.parse(b)) <= 60_000;
    if (!/^trig_\w+$/.test(String(flags.trigger ?? ''))) return fail('register needs --trigger <the trig_… id create_trigger returned>.');
    if (!near(flags.at, d.at)) return fail(`--at must be the trigger's run_once_at, and it must be the deadline ${d.at}.`);
    if (p.warn) {
      if (!/^trig_\w+$/.test(String(flags.warn ?? ''))) return fail(`a deadline more than 30 minutes out needs an early-warning task too: --warn <trig_…> --warn-at ${p.warn.run_once_at}.`);
      const w = Date.parse(String(flags['warn-at']));
      if (!(w > now && w <= Date.parse(p.warn.run_once_at) + 60_000)) return fail(`--warn-at must be between now and ${p.warn.run_once_at}.`);
    }
    d.scheduler = { trigger: flags.trigger, at: d.at, warn: p.warn ? flags.warn : null, warnAt: p.warn ? new Date(Date.parse(String(flags['warn-at']))).toISOString() : null, registeredAt: new Date(now).toISOString() };
    return ok(`registered — ${d.scheduler.trigger} fires at ${d.at}${d.scheduler.warn ? `, ${d.scheduler.warn} warns at ${d.scheduler.warnAt}` : ''}. Neither may be moved or removed by the session.`);
  }
  if (sub === 'workers') {
    const n = Number(flags.n);
    if (!(Number.isInteger(n) && n >= 1 && n <= 50)) return fail('workers needs --n <1-50>: how many workers (sessions, agents, Factory lanes) are on this deadline now.');
    d.workers = n;
    (d.staffing ??= []).push({ at: new Date(now).toISOString(), workers: n });
    return ok(`${n} worker(s). ${deadlineState(l, now).detail}`);
  }
  if (sub === 'estimate') {
    const min = Number(flags.min);
    if (!exists(id) || !(min > 0)) return fail('estimate needs a requirement id and --min <minutes left on it>.');
    d.estimates[id] = min;
    return ok(`${id} ~${min} min. ${deadlineState(l, now).detail}`);
  }
  if (sub === 'defer') {
    if (!exists(id) || typeof flags.reason !== 'string') return fail('defer needs a requirement id and --reason.');
    if ((d.accept ?? []).includes(id)) return fail(`${id} is an acceptance criterion: it is never deferred to protect the deadline.`);
    d.deferred[id] = flags.reason;
    return ok(`${id} deferred as nonessential; it leaves the critical path and is reported as unfinished. ${deadlineState(l, now).detail}`);
  }
  if (sub === 'escalate') {
    if (typeof flags.note !== 'string' || flags.note.length < 10) return fail('escalate needs --note "<what will and will not be done by the deadline, and why>".');
    d.escalations.push({ at: new Date(now).toISOString(), note: flags.note });
    return ok(`escalation recorded. Send it to the owner now (PushNotification, and in your next message): ${flags.note}`);
  }
  if (sub === 'deliver') {
    const due = now >= Date.parse(d.at);
    const res = check(l);
    if (!due && !['DONE', 'BLOCKED', 'STALLED'].includes(res.word)) {
      return fail(`the deadline is ${d.at} and executable work remains (${res.word}): keep working; delivery is mandatory at the deadline, not before it.\n${report(l, res)}`);
    }
    const body = deliveryReport(l, res, now);
    const file = path.join(LEDGER_DIR, `${l.sessionId}.delivery.md`);
    fs.writeFileSync(path.join(root(), file), body);
    d.delivered = { at: new Date(now).toISOString(), met: now <= Date.parse(d.at), file };
    learnFromDeadline(l, res, now);
    l.status = res.word === 'DONE' ? 'DONE' : 'DELIVERED';
    disarm(l);
    saveLedger(l);
    return { code: 0, out: `FINISH-JOB DELIVERED — written to ${file}. Send this to the owner as your final message now:\n\n${body}\n\nThen record it in Brain so the next estimate is measured (§113): call brain_deadline_record with deadline_ref "${l.sessionId}:${d.at}", each finished task's kind, started_at and finished_at, and a review (forecast ${d.acceptance ? `~${d.acceptance.neededMin} min at acceptance` : 'none'}, met ${d.delivered.met}, causes).` };
  }
  return fail(`unknown deadline command ${sub}. Use status, set, register, workers, estimate, defer, escalate or deliver.`);
}

// ---------------------------------------------------------------- recovery

/** The last ledger a check printed into the transcript: a fresh container's only copy. */
export function ledgerFromTranscript(jsonl) {
  const m = [...jsonl.matchAll(/FINISH-JOB-LEDGER ([A-Za-z0-9+/=]+)/g)].pop();
  if (!m) return null;
  try {
    return { cache: {}, ...JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')) };
  } catch {
    return null;
  }
}

export function unfinishedReport(l) {
  const rows = new Map((l.lastCheck?.rows ?? []).map((row) => [row.id, row]));
  const returned = l.trial?.returned;
  const findings = new Map((returned?.findings ?? []).map((finding) => [finding.requirementId, finding]));
  return {
    sessionId: l.sessionId,
    origin: l.continuation?.origin ?? l.sessionId,
    ownerDigests: l.ownerDigests ?? [],
    localStatus: l.status,
    checkedAt: l.lastCheck?.at ?? null,
    checkedRevision: l.lastCheck?.revision ?? null,
    requirements: l.requirements.map((requirement) => {
      const row = rows.get(requirement.id);
      const finding = findings.get(requirement.id);
      const evidence = requirement.evidence ?? [];
      const status = finding ? 'returned_for_correction'
        : requirement.block ? 'blocker_claimed'
        : row?.status === 'done' ? 'locally_checked'
        : evidence.length || requirement.wait ? 'in_progress'
        : !row || row.status === 'open' ? 'no_work_recorded' : 'cannot_determine';
      return {
        id: requirement.id, text: requirement.text, source: requirement.source, status,
        localCheck: row ?? null, evidence, claimedBlocker: requirement.block ?? null,
        wait: requirement.wait ?? null,
        returnedFinding: finding ? { claimId: returned.claimId, ...finding } : null,
        nextAction: finding?.why || (requirement.block ? 'Verify the claimed prerequisite independently.'
          : row?.status === 'done' ? 'Obtain independent evidence for this requirement.'
          : row?.detail || 'Identify and implement the missing outcome.'),
      };
    }),
  };
}

function brief(l) {
  const rows = l.lastCheck?.rows ?? l.requirements.map((r) => ({ id: r.id, status: 'open', detail: 'not yet checked' }));
  const text = Object.fromEntries(l.requirements.map((r) => [r.id, r.text]));
  return [
    `FINISH-THE-JOB LEDGER (${l.status}, ${l.requirements.length} owner requirement(s)) — enforced by \`npm run finish -- check\`; ${process.env.FINISH_JOB_STOP_DRIVER === 'codex' ? 'the Codex Stop hook' : 'Ralph Loop'} refuses the stop until it releases it.`,
    ...rows.map((r) => `  [${r.status.toUpperCase()}] ${r.id}${text[r.id] ? `: ${short(text[r.id], 90)}` : ''} — ${short(r.detail, 110)}`),
    ...(l.deadline ? [`  DEADLINE ${deadlineState(l).phase}: ${short(deadlineState(l).detail, 300)}`] : []),
  ].join('\n').slice(0, 2800);
}

/** For restore-objective.mjs: put the ledger back after compaction or resume, and re-arm it. */
export function sessionContext(event) {
  const sid = event.session_id;
  if (!sid) return '';
  const correction = returnRejected(sid);
  let l = loadLedger(sid);
  if (!l && event.transcript_path) {
    try {
      l = ledgerFromTranscript(fs.readFileSync(event.transcript_path, 'utf8'));
      if (l) l.sessionId = sid;
    } catch { /* no transcript */ }
  }
  if (!isOpen(l)) return '';
  if (l.status !== 'BLOCKED') {
    l.status = 'ACTIVE';
    arm(l);
  }
  saveLedger(l);
  return [correction, brief(l)].filter(Boolean).join('\n\n');
}

// ---------------------------------------------------------------- hooks

/** The scheduler fired. It is not the owner and adds no requirement; it demands the delivery or a fresh risk reading. */
function deadlineFired(e, kind) {
  let l = loadLedger(e.session_id);
  if (!l && e.transcript_path) {
    // A fired task can resume a session whose container was reclaimed: the ledger comes back from the transcript.
    try {
      l = ledgerFromTranscript(fs.readFileSync(e.transcript_path, 'utf8'));
      if (l) l.sessionId = e.session_id;
    } catch { /* no transcript */ }
  }
  if (!isOpen(l) || !l.deadline || l.deadline.delivered) {
    return `FINISH-THE-JOB: the deadline scheduler fired (${kind}) for an assignment that is ${l?.status ?? 'not on record'}. Reply in one line; nothing is due.`;
  }
  (l.deadline.firings ??= []).push({ at: new Date(clock()).toISOString(), kind });
  if (l.status !== 'ACTIVE') l.status = 'ACTIVE';
  const s = deadlineState(l);
  trackRisk(l, s);
  arm(l, s.phase === 'DUE' ? deliverPrompt(l) : undefined);
  saveLedger(l);
  return `${brief(l)}\n${s.phase === 'DUE' ? deliverPrompt(l) : 'DEADLINE WARNING: run `npm run finish -- check`; if completion is unlikely escalate now (`npm run finish -- deadline escalate --note …`, PushNotification), defer nonessential work, acceptance criteria first.'}`;
}

function hookUserPrompt(e) {
  const sid = e.session_id;
  const prompt = String(e.prompt ?? '');
  if (!sid || !prompt.trim()) return '';
  if (DEADLINE_FIRE.test(prompt)) return deadlineFired(e, /WARNING/.test(prompt.slice(0, 40)) ? 'warning' : 'deadline');
  // A harness notice (a finished background task or subagent, a reminder) arrives as a
  // prompt but is not the owner's words: 2026-11-04 a subagent's report became R8-R72,
  // and 2026-11-11 a subagent hand-back (`<agent-message …>`) became R18-R33.
  if (HARNESS_NOTICE.test(prompt)) noteEndedTasks(sid, prompt);
  if (HARNESS_NOTICE.test(prompt)) return isOpen(loadLedger(sid)) ? brief(loadLedger(sid)) : '';
  let l = loadLedger(sid);
  if (isOpen(l) && /^\s*(stop|cancel|abort|abandon)\b/i.test(prompt) && prompt.length < 120) {
    l.status = 'CANCELLED';
    disarm(l);
    saveLedger(l);
    return 'FINISH-THE-JOB: the owner cancelled the assignment; the stop is released.';
  }
  if (!isOpen(l)) {
    if (!isAssignment(prompt) && !(process.env.FINISH_JOB_STOP_DRIVER === 'codex' && laterInstruction(prompt))) return '';
    if (l) fs.renameSync(ledgerPath(sid), ledgerPath(`${sid}.${l.createdAt.replace(/\W/g, '')}`));
    l = newLedger(sid, [{ at: new Date().toISOString(), text: prompt }]);
    const named = deadlineIn(prompt);
    if (named) l.deadline = { ownerText: named, detectedAt: new Date().toISOString(), at: null };
    arm(l);
    saveLedger(l);
    return `${brief(l)}\nThese are the owner's words, split by list item. Attach evidence to each; \`npm run finish -- check\` decides DONE.`;
  }
  addOwnerMessage(l, prompt, new Date().toISOString());
  const named = deadlineIn(prompt);
  // Only the owner's own later message can move a deadline (rule 7); it unlocks one `deadline set`.
  if (named && l.deadline?.at) l.deadline.ownerRevision = { text: named, at: new Date(clock()).toISOString() };
  else if (named && !l.deadline) l.deadline = { ownerText: named, detectedAt: new Date().toISOString(), at: null };
  if (l.status !== 'ACTIVE') {
    l.status = 'ACTIVE';
    arm(l);
  }
  saveLedger(l);
  return brief(l);
}

/** Returns a refusal message, or '' to allow. Also re-arms a parked wait on the first act after a wake. */
function hookPreTool(e) {
  const tool = String(e.tool_name ?? '');
  const input = e.tool_input ?? {};
  const target = String(input.file_path ?? input.notebook_path ?? '');
  const isLedgerPath = (s) => s.includes('ralph-loop.local.md') || s.includes('.claude/finish-job');
  // The transcript: `init --force` rebuilds the owner's requirements from it, so writing it is writing them. Four
  // reviews (2026-12-03) showed a list of write forms is never complete, so this is a list of read forms instead: a
  // Bash command may name a path under ~/.claude/projects only in a segment that starts with a reader, and may not
  // redirect into that directory. Anything else is refused (the Read and Grep tools read it without Bash). A path
  // built at run time (a variable, string concatenation) is not seen: this is a guard against the plain forms, not a
  // security boundary (docs/engineering-trial/README.md, admin/APPLY.md step 0).
  const TRANSCRIPT = /\.claude\/projects\/[^\s'"]*\.jsonl/;
  const PROJECTS = /\.claude\/projects\//;
  const READER = /^(?:cat|head|tail|jq|grep|egrep|fgrep|rg|wc|ls|stat|sha256sum|md5sum|file|less|more|uniq|cut|tr|diff|cmp|xxd|od|strings|base64|echo|printf|test|\[|nl|tac|column)$/;
  const writesTranscript = (c) => {
    if (!PROJECTS.test(c)) return false;
    if (/>>?\|?\s*['"]?[^\s'"|;&]*\.claude\/projects\//.test(c)) return true;
    return c.split(/\|\||&&|[|;&\n]|\$\(|`|\(/).some((seg) => {
      if (!PROJECTS.test(seg)) return false;
      const word = (seg.trim().match(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(\S+)/)?.[1] ?? '').replace(/^.*\//, '');
      return !READER.test(word);
    });
  };
  // The session the trial reads to refuse a self-judge (scripts/engineering-trial.ts) is not the session's to restate
  // or clear. Likewise a list of read forms: a command may name the variable only to print it. Quoting, `bash -c`,
  // `eval` and `process.env` all name it, so all are refused (review 4: stripping quotes let `bash -c "…"` through).
  const setsSession = (c) => /CLAUDE_CODE_SESSION_ID/.test(c) && !/^\s*(?:printenv\s+CLAUDE_CODE_SESSION_ID|echo\s+"?\$\{?CLAUDE_CODE_SESSION_ID\}?"?)\s*$/.test(c);
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool) && TRANSCRIPT.test(target)) {
    return 'FINISH-THE-JOB: the session transcript holds the owner\'s words; it is not edited. Read it with the Read tool.';
  }
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool) && isLedgerPath(target)) {
    return 'FINISH-THE-JOB: the ledger and the Ralph state are written only by `npm run finish`. Attach evidence instead.';
  }
  const command = String(input.command ?? '');
  if (tool === 'Bash' && writesTranscript(command)) {
    return 'FINISH-THE-JOB: a Bash command may touch ~/.claude/projects only to read it (cat, head, tail, jq, grep, rg, wc, …), and never redirect into it: the transcript holds the owner\'s words. Use the Read or Grep tool.';
  }
  if (tool === 'Bash' && setsSession(command)) {
    return 'FINISH-THE-JOB: CLAUDE_CODE_SESSION_ID is set by the harness; a command names it only to print it (printenv). Search for it with the Grep tool.';
  }
  if (tool === 'Bash' && isLedgerPath(command) && !FINISH_CLI.test(command)) {
    return 'FINISH-THE-JOB: the ledger and the Ralph state are written only by `npm run finish` (`npm run finish -- status` to read it).';
  }
  const sid = e.session_id;
  const l = sid && loadLedger(sid);
  if (!isOpen(l)) return '';
  if (l.deadline) {
    const refusal = deadlineGate(l, tool, input, command);
    if (refusal) return refusal;
  }
  if (/send_later/.test(tool) && l.unchangedParks > 0) {
    const minutes = input.delay_minutes ? Number(input.delay_minutes) : input.at ? (Date.parse(String(input.at).replace(/\[.*\]$/, '')) - Date.now()) / 60_000 : 0;
    if (minutes < minDelay(l)) {
      return `FINISH-THE-JOB: nothing changed since the last wait (${l.unchangedParks}x). A further check-in must be at least ${minDelay(l)} minutes out — or watch the real event (a run, a PR) instead of polling.`;
    }
  }
  // What the session did, for the wait and stall checks: arming a wake, checking, or anything else (an attempt).
  noteActivity(sid, { kind: WAKE_TOOLS.test(tool) || input.run_in_background === true ? 'wake' : tool === 'Bash' && FINISH_CLI.test(command) ? 'check' : 'act', tool });
  // A background subagent's tool call reaches this hook under the parent's session_id, with
  // `agent_id` set (observed 2026-12-03: the main thread's calls carry no agent_id). The
  // subagent acting is not the session waking: re-arming on it un-parked a genuine wait.
  const bySubagent = typeof e.agent_id === 'string' && e.agent_id !== '';
  if (!bySubagent && (l.status === 'WAITING' || l.status === 'STALLED') && !WAKE_TOOLS.test(tool) && !(tool === 'Bash' && FINISH_CLI.test(command))) {
    l.status = 'ACTIVE';
    arm(l);
    saveLedger(l);
  }
  return '';
}

function ensureRalphInstalled() {
  try {
    const reg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude/plugins/installed_plugins.json'), 'utf8'));
    if (reg.plugins?.['ralph-loop@claude-plugins-official']) return;
  } catch { /* not installed */ }
  const child = spawnSync('sh', ['-c', 'claude plugin marketplace add anthropics/claude-plugins-official >/dev/null 2>&1; claude plugin install ralph-loop@claude-plugins-official --scope project >/dev/null 2>&1'], { cwd: root(), timeout: 50_000 });
  return child.status;
}

// ---------------------------------------------------------------- subagent stops
// REPORT-2026-12-05: the opening-dedup subagent ended its run on "Waiting for the test run." with its work uncommitted
// and nothing armed; its parent received that sentence as the result, and only a person noticed. A subagent has no
// ledger and no Ralph, so its stop was the one stop nothing refused. A subagent's last message IS its result: one that
// announces a step still to come, or a wait, is a stop despite an available action. It is sent back to do that step
// (in the foreground, to the end) or to report what stops it — at most SUBAGENT_STOP_LIMIT times per subagent, so a
// genuine report is never held for ever.
export const SUBAGENT_STOP_LIMIT = 3;
const PENDING_TAIL = new RegExp([
  String.raw`\bwaiting (for|on|until)\b`,
  String.raw`\b(still|now) (running|in progress)\b`,
  String.raw`\bonce (the|it|this|that)\b[^.]{0,60}\b(finish|finishes|complete|completes|pass|passes|land|lands|return|returns|done)\b`,
  String.raw`\b(i'll|i will|i'm going to|let me|next,? i(?:'ll| will)?)\s+(now |then |next )?(run|re-?run|check|verify|wait|watch|monitor|continue|push|commit|merge|finish|fix|look|poll|try)\b`,
  String.raw`\bcheck (back|again) (in|later|after)\b`,
].join('|'), 'i');

export function subagentPending(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const tail = text.trim().slice(-400);
  const m = tail.match(PENDING_TAIL);
  return m ? m[0] : null;
}

function subagentStop(e) {
  const pending = subagentPending(e.last_assistant_message);
  if (!pending) return {};
  const file = path.join(root(), LEDGER_DIR, 'subagent-stops.json');
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
  const key = String(e.agent_id ?? 'unknown');
  const n = (seen[key]?.refused ?? 0) + 1;
  const record = { refused: n, at: new Date().toISOString(), session: e.session_id ?? null, type: e.agent_type ?? null, pending };
  seen[key] = record;
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(seen, null, 2)); } catch { /* a hook never fails the session */ }
  if (n > SUBAGENT_STOP_LIMIT) return {};
  return {
    out: JSON.stringify({
      decision: 'block',
      reason: `FINISH-JOB (subagent stop ${n}/${SUBAGENT_STOP_LIMIT}): your last message ends on a step still to come ("${pending}"). Your parent receives that message as your result and nothing will wake you. Do the step now — run it in the foreground and wait for it to end, commit what you changed — then report its outcome. If something outside your reach stops it, say exactly what and why.`,
    }),
  };
}

export function hook(e) {
  const name = e.hook_event_name;
  if (name === 'SubagentStop') return subagentStop(e);
  if (name === 'UserPromptSubmit') {
    const back = returnRejected(e.session_id);
    const prompt = hookUserPrompt(e);
    const checkpoint = prompt && checkpointAssignment(e.session_id, { force: true });
    const ctx = [back, prompt, checkpoint && `Assignment checkpoint pending: ${checkpoint}`].filter(Boolean).join('\n\n');
    return { out: ctx ? JSON.stringify({ hookSpecificOutput: { hookEventName: name, additionalContext: ctx } }) : '' };
  }
  if (name === 'PreToolUse') {
    try {
      const refusal = hookPreTool(e);
      if (refusal) return { err: refusal, code: 2 };
      returnRejected(e.session_id);
      const checkpoint = checkpointAssignment(e.session_id);
      if (checkpoint && !checkpointReadOnly(e)) return { code: 2, err: `FINISH-JOB: assignment ownership is not verified; side-effecting work is refused. ${checkpoint}` };
      return {};
    } catch (error) {
      // The legacy hook can remain non-blocking on incidental errors, but an opted-in
      // pilot must never turn an ownership check failure into permission to mutate.
      if (process.env.ENGINEERING_TRIAL_CHECKPOINTS === '1' && !checkpointReadOnly(e)) {
        return { code: 2, err: 'FINISH-JOB: assignment ownership check failed; read-only reconciliation is permitted.' };
      }
      throw error;
    }
  }
  if (name === 'SessionStart' && e.source === 'startup') ensureRalphInstalled();
  return {};
}

// ---------------------------------------------------------------- CLI

function args(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else pos.push(argv[i]);
  }
  return { pos, flags };
}

function currentSid(flags) {
  if (flags.session) return flags.session;
  if (process.env.CLAUDE_CODE_SESSION_ID || process.env.CODEX_THREAD_ID) return process.env.CLAUDE_CODE_SESSION_ID || process.env.CODEX_THREAD_ID;
  const dir = path.join(root(), LEDGER_DIR);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^[^.]+\.json$/.test(f)) : [];
  files.sort((a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs);
  return files[0]?.replace(/\.json$/, '') ?? null;
}

function transcriptFor(sid) {
  const slug = root().replace(/[^A-Za-z0-9]/g, '-');
  const p = path.join(os.homedir(), '.claude/projects', slug, `${sid}.jsonl`);
  return fs.existsSync(p) ? p : null;
}

export function cli(argv) {
  const { pos, flags } = args(argv);
  const [cmd, id] = pos;
  const sid = currentSid(flags);
  if (!sid) return { code: 1, out: 'FINISH-JOB: no session id (set CLAUDE_CODE_SESSION_ID or pass --session).' };
  let l = loadLedger(sid);
  const fail = (m) => ({ code: 1, out: `FINISH-JOB: ${m}` });

  if (cmd === 'init' && flags.continuation) {
    // A continuation (docs/engineering-trial/CONTINUATION.md). The requirements are the ones recorded on the newest claim
    // of the assignment whose continuation lease this session holds — the same claim `trial continue` hands over, with
    // the same ids the judge's findings cite — read from the configured data branch, never from text the session
    // supplies. It replaces only the ledger the hook opened from the scheduled prompt, while that ledger is untouched.
    // Trust boundary, said plainly: a session that can push to the data branch can write a lease and a claim there;
    // what this refuses is a session replacing an owner's own assignment, or choosing an older claim.
    const rec = continuationRecords(sid);
    if (rec.stale) return fail('could not fetch the configured engineering trial records; a continuation is not built from a stale copy.');
    if (rec.mines.length > 1) return fail(`this session holds ${rec.mines.length} continuation leases; a session continues one assignment.`);
    const { mine, ref, readRec, list } = rec;
    if (!mine) return fail('this session holds no live continuation lease (`npm run trial -- continue` takes one).');
    // The same claims `trial continue` groups under the assignment: the origin's own, and a lease session's that say
    // they continued it.
    const sessions = new Set(mine.leases.map((x) => x.session));
    const newest = list('claims').map((id) => readRec(`claims/${id}/claim.json`))
      .filter((c) => c && (c.sessionId === mine.origin || (sessions.has(c.sessionId) && c.continuation?.origin === mine.origin)) && typeof c.claimedAt === 'string' && Array.isArray(c.requirements))
      .sort((x, y) => y.claimedAt.localeCompare(x.claimedAt))[0];
    // The lease identifies the checkpoint selected by trial continue, even if an older claim exists.
    const selectedLease = mine.leases.at(-1);
    const selected = selectedLease?.checkpointId;
    if (selected && (mine.checkpoint?.id !== selected ||
      createHash('sha256').update(JSON.stringify(mine.checkpoint)).digest('hex') !== selectedLease.checkpointVersion)) {
      return fail('the leased checkpoint version is no longer available.');
    }
    const claim = selected ? mine.checkpoint : newest ?? mine.checkpoint;
    if (!claim) return fail(`no claim of ${mine.origin} on ${ref}.`);
    if (l?.continuation) return fail(`this ledger is already the continuation of ${l.continuation.origin}.`);
    if (isOpen(l)) {
      const untouched = l.requirements.every((r) => !r.evidence.length && !r.wait && !r.block);
      if (!isScheduledLedger(l)) return fail('the open ledger holds an owner\'s assignment, not the scheduled continuation prompt; it is not replaced.');
      if (!untouched) return fail('the open ledger already carries work; a continuation ledger replaces only an untouched one.');
    }
    const reqs = claim.requirements.filter((r) => r && typeof r.id === 'string' && typeof r.text === 'string' && String(r.source).startsWith('owner '));
    const owner = (Array.isArray(claim.owner) ? claim.owner : []).filter((m) => m && typeof m.text === 'string' && typeof m.at === 'string');
    if (!reqs.length || !owner.length) return fail(`claim ${claim.id} carries no owner requirement.`);
    if (l) fs.renameSync(ledgerPath(sid), ledgerPath(`${sid}.${l.createdAt.replace(/\W/g, '')}`));
    l = newLedger(sid, [owner[0]]);
    l.requirements = reqs.map((r) => ({ id: r.id, text: r.text, source: r.source, evidence: [], wait: null, block: null }));
    l.ownerDigests = owner.map((m) => createHash('sha256').update(m.text.trim()).digest('hex'));
    l.continuation = { origin: mine.origin, claimId: claim.id, owner };
    if (rec.destinationId !== null) l.trialPrivateDestinationId = rec.destinationId;
    arm(l);
    saveLedger(l);
    return { code: 0, out: brief(l) };
  }
  if (cmd === 'init') {
    if (isOpen(l) && !flags.force) return { code: 0, out: brief(l) };
    // A continuing session's requirements are its assignment's, from the record: never text or a file it supplies.
    if (l?.continuation) return fail('this session continues an assignment: its ledger comes only from `npm run finish -- init --continuation`.');
    {
      const rec = continuationRecords(sid);
      // Unknown is not "no lease" where there is no owner ledger of the session's own to protect.
      const supplied = flags.text || flags.file || flags.transcript;
      if (rec.mine || (rec.stale && supplied && (!l || isScheduledLedger(l)))) return fail(rec.mine ? 'this session continues an assignment: its ledger comes only from `npm run finish -- init --continuation`.' : 'could not read the continuation records from the configured destination; a scheduled session does not build a ledger of its own while they are unknown.');
    }
    // An open ledger holds the owner's words. Replacing it with text the session supplies
    // (--text, --file, or a --transcript it chose) would let the session rewrite the
    // conditions its own work is judged by; a forced rebuild reads only this session's transcript.
    if (isOpen(l) && (flags.text || flags.file || flags.transcript)) {
      return fail('an open ledger is rebuilt only from this session\'s own transcript: `npm run finish -- init --force` with no --text, --file or --transcript.');
    }
    let messages;
    if (flags.text || flags.file) messages = [{ at: new Date().toISOString(), text: flags.text ?? fs.readFileSync(flags.file, 'utf8') }];
    else {
      const t = flags.transcript ?? transcriptFor(sid);
      messages = t ? humanMessages(fs.readFileSync(t, 'utf8')) : [];
    }
    if (!messages.length) return fail('no owner message to build requirements from (pass --text or --file).');
    l = newLedger(sid, messages);
    arm(l);
    saveLedger(l);
    return { code: 0, out: brief(l) };
  }
  if (!l) return fail('no ledger for this session. `npm run finish -- init` builds one from the owner\'s messages.');
  if (cmd === 'status' || !cmd) return { code: 0, out: flags.json ? JSON.stringify(unfinishedReport(l), null, 2) : brief(l) };
  if (cmd === 'deadline') {
    if (!isOpen(l) && pos[1] !== 'status') return fail(`the assignment is ${l.status}; its deadline is closed.`);
    return deadlineCli(l, pos[1], pos[2], flags, clock());
  }
  if (cmd === 'check') {
    const res = check(l);
    return { code: res.word === 'DONE' ? 0 : 1, out: report(l, res) };
  }
  if (cmd === 'owner-gate') {
    // Read-only: whether the owner may be asked to land this branch's open pull request now (§131). Exit 0 only when
    // the forge shows all four conditions; 1 when it is returned for correction; 2 when no pull request awaits.
    const gate = ownerRequestGate(l, gitInfo());
    if (!gate) return { code: 2, out: 'FINISH-JOB owner-gate: no open pull request from this branch into the canonical branch.' };
    return { code: gate.ok ? 0 : 1, out: `FINISH-JOB owner-gate ${gate.ok ? 'PASS' : 'RETURNED'}: ${gate.detail}` };
  }
  if (cmd === 'add') {
    const text = pos.slice(1).join(' ') || flags.text;
    if (!text) return fail('add needs the requirement text.');
    l.requirements.push({ id: `R${nextReqNumber(l)}`, text, source: 'session', evidence: [], wait: null, block: null });
    l.status = 'ACTIVE';
    arm(l);
    saveLedger(l);
    return { code: 0, out: brief(l) };
  }
  if (cmd === 'dismiss') {
    // The scheduled prompt's ledger is replaced by `init --continuation`, and a continuation ledger is the owner's
    // assignment: dismissing either would let the session follow it with words of its own.
    if (l?.continuation) return fail('a continuation is not dismissed.');
    if (isScheduledLedger(l)) {
      // "nothing to continue" ends here; a session holding a lease (or that cannot tell) replaces it instead.
      // After this, `trial continue` refuses this session: a lease goes only to a session still holding the
      // scheduled prompt's untouched ledger.
      const rec = continuationRecords(sid);
      if (rec.mine || rec.stale) return fail(rec.mine ? 'this session holds a continuation lease: `npm run finish -- init --continuation` replaces the scheduled prompt\'s ledger.' : 'could not read the continuation records from the configured destination; not dismissed while a lease is unknown.');
    }
    const young = Date.now() - Date.parse(l.createdAt) < 15 * 60_000;
    const untouched = l.requirements.every((r) => !r.evidence.length && !r.wait && !r.block);
    const g = gitInfo(false);
    const noCommits = !g.ok || !l.base || git('rev-list', '--count', `${l.base}..HEAD`).out === '0';
    // The scheduled prompt's ledger is no owner's assignment and can never end DONE, so with no lease held it may be
    // dismissed whatever was attached to it; the window and the untouched test protect an owner's words, not it.
    if (!(isScheduledLedger(l) || (young && untouched && noCommits)) || typeof flags.reason !== 'string') {
      return fail('dismiss is only for a message that was not an assignment: within 15 minutes, before any evidence or commit, with --reason.');
    }
    l.status = 'DISMISSED';
    l.dismissed = flags.reason;
    disarm(l);
    saveLedger(l);
    return { code: 0, out: `FINISH-JOB DISMISSED: ${flags.reason}` };
  }

  // INTENT is judged from `autoMarks` like the repository checks (§128), so its production evidence can be waited on
  // or blocked like theirs; refusing the id left a ledger whose production outcome is pending unable to park at all.
  const auto = ['GIT-COMMIT', 'GIT-PUSH', 'MERGE', 'CI', 'DEPLOY', 'INTENT'].includes(id);
  const req = l.requirements.find((r) => r.id === id);
  if (!req && !auto) return fail(`no requirement ${id}. Ids: ${l.requirements.map((r) => r.id).join(', ')}, GIT-COMMIT, GIT-PUSH, MERGE, CI, DEPLOY, INTENT.`);
  const mark = req ?? (l.autoMarks[id] ??= {});

  if (cmd === 'evidence') {
    if (!req) return fail(`${id} is checked from the repository itself; it takes no evidence.`);
    let ev;
    if (typeof flags.cmd === 'string') {
      if (TRIVIAL.test(flags.cmd) || !/[a-z]/i.test(flags.cmd)) return fail('that command passes whatever the world looks like; give one that can fail.');
      const judged = commandEvidence(flags.cmd, { root: root(), sessionFiles: sessionFiles(l, gitInfo(false)) });
      if (judged.refuse) return fail(`that command cannot establish the outcome. ${judged.refuse}`);
      ev = { kind: 'cmd', run: flags.cmd, ...(flags.timeout ? { timeoutSec: Number(flags.timeout) } : {}) };
    } else if (typeof flags.workflow === 'string') ev = { kind: 'workflow', workflow: flags.workflow, pr: flags.pr ? Number(flags.pr) : undefined, sha: flags.sha };
    else if (flags.pr) ev = { kind: 'pr', pr: Number(flags.pr) };
    else if (typeof flags.http === 'string' && typeof flags.expect === 'string') {
      if (VACUOUS_EXPECT(flags.expect)) return fail('--expect must name text only the outcome produces (3 characters or more); an empty or tiny one is in every page.');
      ev = { kind: 'http', url: flags.http, expect: flags.expect };
    }
    else if (typeof flags.file === 'string') ev = { kind: 'file', path: flags.file, contains: flags.contains };
    else if (typeof flags.covered === 'string') {
      const ids = flags.covered.split(',').map((s) => s.trim()).filter(Boolean);
      if (!ids.length || ids.includes(id) || ids.some((x) => !l.requirements.some((r) => r.id === x))) return fail('--covered takes other existing requirement ids.');
      if (!coverable(req.text, ids.map((x) => l.requirements.find((r) => r.id === x).text))) {
        return fail(`${id} states an instruction of its own ("${short(req.text, 100)}"). --covered closes only a title, a lead-in, a fragment of ≤${COVERABLE_WORDS} words or a duplicate; attach a proof that tests ${id}'s own words.`);
      }
      ev = { kind: 'covered', ids };
    } else return fail('evidence needs --cmd, --pr, --workflow, --http with --expect, --file or --covered.');
    req.evidence.push(ev);
  } else if (cmd === 'wait') {
    if (typeof flags.on !== 'string' || typeof flags.wake !== 'string' || !WAKE.test(flags.wake)) {
      return fail('wait needs --on "<what>" and --wake "<kind>:<id>" (kind: task, monitor, pr, run, workflow, trigger, send_later, wakeup) naming a wake you already armed.');
    }
    mark.wait = { on: flags.on, wake: flags.wake, at: new Date().toISOString() };
  } else if (cmd === 'block') {
    if (!RULE11.includes(flags.code) || typeof flags.detail !== 'string') return fail(`block needs --code one of ${RULE11.join(', ')} and --detail.`);
    if (flags.code === 'MISSING_AUTHORITY') {
      // Refused where it is asked, not only at the next check: the session hears at once that the work is its own.
      const g = gitInfo(false);
      let gate;
      const why = ownerAskRefusal(l, id, flags.detail, () => (gate === undefined ? (gate = ownerRequestGate(l, g)) : gate), g);
      if (why) return fail(`BLOCK REFUSED — ${why}. Not recorded: do it, or name only the secret, login, payment or admin permission the owner alone holds.`);
    }
    mark.block = { code: flags.code, detail: flags.detail };
  } else if (cmd === 'withdraw') {
    // A proof attached by mistake (the wrong range, the wrong file) would hold the
    // requirement open for ever. Only one that fails now may go: a passing proof
    // is never withdrawn, so this cannot turn a requirement from done to anything.
    if (!req) return fail(`${id} takes no evidence.`);
    if (typeof flags.reason !== 'string') return fail('withdraw needs --reason.');
    const g = gitInfo(false);
    const failing = req.evidence.filter((ev) => !verify(ev, l, g, new Set()).ok);
    if (!failing.length) return fail(`every proof on ${id} passes; nothing to withdraw.`);
    req.evidence = req.evidence.filter((ev) => !failing.includes(ev));
    (req.withdrawn ??= []).push(...failing.map((ev) => ({ ...ev, reason: flags.reason, at: new Date().toISOString() })));
  } else if (cmd === 'clear') {
    mark.wait = null;
    mark.block = null;
  } else return fail(`unknown command ${cmd}.`);
  saveLedger(l);
  return { code: 0, out: `FINISH-JOB: ${cmd} recorded on ${id}. Run \`npm run finish -- check\`.` };
}

/** Read the configured trial data branch and locate this session's live continuation lease. */
function continuationRecords(sid) {
  // The same ref the trial's store writes and reads (scripts/engineering-trial.ts gitStore), fetched with an explicit
  // refspec so a single-branch clone sees it too: one copy of the records, not two that can disagree.
  const RECORDS = 'engineering-trial-records';
  let remote = 'origin';
  let config = [];
  let destinationId = null;
  let ref = `refs/trial/${RECORDS}`;
  if (privateTrialConfigured()) {
    try {
      const destination = verifyPrivateTrialDestination(root());
      if (!destination) return { mines: [], mine: null, stale: true };
      remote = PRIVATE_TRIAL_REMOTE;
      config = privateTrialGitArgs(root(), destination);
      destinationId = destination.id;
      ref = `refs/trial/private/${destination.id}/${RECORDS}`;
    } catch {
      return { mines: [], mine: null, stale: true };
    }
  }
  const fetched = git(...config, 'fetch', '-q', '--no-tags', remote, `+refs/heads/${RECORDS}:${ref}`);
  if (!fetched.ok) {
    // Fetch failure must never expose records from a previously verified destination.
    const absent = run('git', [...config, 'ls-remote', '--exit-code', remote, `refs/heads/${RECORDS}`], { timeout: 30_000 });
    return { mines: [], mine: null, stale: absent.status !== 2 };
  }
  const head = git('rev-parse', '-q', '--verify', ref);
  if (!head.ok) return { mines: [], mine: null, stale: true };
  ref = head.out;
  const readRec = (p) => { const r = git('show', `${ref}:${p}`); if (!r.ok) return null; try { return JSON.parse(r.out); } catch { return null; } };
  const list = (dir) => git('ls-tree', '--name-only', `${ref}:${dir}`).out.split('\n').filter(Boolean);
  const conts = list('continuations').map((f) => readRec(`continuations/${f}`)).filter((k) => k && typeof k.origin === 'string' && Array.isArray(k.leases));
  const mines = conts.filter((k) => { const h = k.leases.at(-1); return h && h.session === sid && Date.parse(h.until) > clock(); });
  return { mines, mine: mines[0] ?? null, ref, readRec, list, stale: false, destinationId };
}

function main() {
  const argv = process.argv.slice(2);
  // The canonical branch's enforcement, when this branch did not change it (canonical.mjs).
  const local = delegateToCanonical('finish-job.mjs', { readStdin: argv[0] === 'hook' });
  if (argv[0] === 'hook') {
    let res = {};
    try {
      res = hook(JSON.parse(local?.stdin ?? fs.readFileSync(0, 'utf8')));
    } catch {
      /* a hook never fails the session */
    }
    if (res.out) process.stdout.write(res.out);
    if (res.err) process.stderr.write(`${res.err}\n`);
    process.exit(res.code ?? 0);
  }
  const res = cli(argv);
  process.stdout.write(`${res.out}\n`);
  process.exit(res.code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
