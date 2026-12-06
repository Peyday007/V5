#!/usr/bin/env node
/**
 * The merge judge's plumbing (.github/workflows/merge-judge.yml). Plain Node, no dependencies, because it runs from
 * the trusted checkout before anything is installed.
 *
 *   protected <CODEOWNERS> <files.txt> [<base-dir> <head-dir> [<owner-source-dir>]]
 *                                             print the changed files an owner must review (CODEOWNERS semantics,
 *                                             the oversight core, any workflow that holds credentials, and the
 *                                             intent registry unless the change is a verified owner-instruction
 *                                             registration)
 *   owner-events <files.txt> <base-dir> <head-dir> <owner-source-dir>
 *                                             read, from the authenticated source, the owner messages a registration
 *                                             claims (token in OWNER_SOURCE_TOKEN); writes what it read, never fails
 *   owner-registration <files.txt> <base-dir> <head-dir> <owner-source-dir>
 *                                             the verdict on an owner-instruction registration, for the judge's case
 *   schema                                    the JSON schema the judge's answer must satisfy
 *   verdict <claude-result.json>              extract the judge's structured answer; anything malformed is ERROR
 *   review <verdict.json> <protected.txt> <judge-step-outcome>
 *                                             the review to post: APPROVE only for an APPROVE verdict with no
 *                                             blocking finding, no owner-reviewed path and a successful judge step
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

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
 *
 * The intent registry is the owner's too, whatever CODEOWNERS says, with one exception: `registrationVerified`, which
 * is true only when `verifyOwnerRegistration` found the whole change to be the registration of owner messages the
 * workflow read from the authenticated source itself.
 */
export function protectedFiles(codeowners, files, read = null, registrationVerified = false) {
  const rules = ownerRules(codeowners);
  return files.filter((f) => {
    if (!f) return false;
    if (OVERSIGHT_CORE.some((re) => re.test(f))) return true;
    if (f === REGISTRY) return registrationVerified !== true;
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

// ------------------------------------------------------------------------------ owner-instruction registration
//
// Owner, 2026-12-06 (objectives/programs/instruction-fidelity/release-04.md): "Eliminate recurring owner GitHub approval
// for registering explicitly authorized owner instructions … Do not treat an agent-written release file, self-reported
// owner identity or matching hash alone as proof of owner authorization."
//
// A registration is a change that only appends owner-intent versions to the registry, each quoting a preserved owner
// release file. The registry stays the owner's to review unless every appended version rests on a message this
// workflow read itself from the source the implementing agent does not write: the Claude Code session transcript held
// on Anthropic's servers, where a message a person typed in a client carries marks the session's own machine does not
// put on what it writes. The release file's `.source.json` only says where to look. Nothing the pull request contains
// is evidence of who wrote the words.

export const REGISTRY = 'objectives/intents/registry.json';
const RELEASE_FILE = /^objectives\/programs\/[a-z0-9-]+\/release-\d+\.md$/;
const SOURCE_FILE = /^objectives\/programs\/[a-z0-9-]+\/release-\d+\.source\.json$/;
export const sourceFileOf = (release) => release.replace(/\.md$/, '.source.json');
const SESSION_ID = /^session_[A-Za-z0-9]{10,64}$/;
const EVENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The clients a person types in, as the server names them on a message (`client_platform`) and on a session
 * (`origin`). Only what has been observed on the owner's own messages is listed (2026-12-06: `ios`); a session started
 * by another session reads `claude_code_mcp_seed` and carries `parent_session_id`. Adding a value is the owner's change.
 */
export const HUMAN_CLIENTS = ['ios'];

/** Marks only the session's own machine, a hook, a tool or another session puts on an event. Any of them refuses. */
const MACHINE_MARKS = ['isSynthetic', 'isReplay', 'isMeta', 'isCompactSummary', 'parent_tool_use_id', 'agent_id', 'subagent_type', 'tool_use_result', 'tool_result_meta', 'local_command_run', 'inbound_origin', 'session_id', 'timestamp', 'task_id'];

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
/** The same canonical form `server/domain/instructionFidelity.ts` digests (tests/mergeJudge.test.ts holds them equal). */
const canonical = (v) => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
};
export function intentDigest(i) {
  return sha256(canonical({ intentId: i.intentId, version: i.version, verbatim: i.verbatim, sourceLocator: i.sourceLocator, actor: i.actor, actorKind: 'OWNER', createdAt: i.createdAt, scope: i.scope, supersedesVersion: i.supersedesVersion, observableOutcome: i.observableOutcome, prevDigest: i.prevDigest }));
}

const parse = (text) => {
  try { return text == null ? null : JSON.parse(text); } catch { return null; }
};
/** The first value of `key` anywhere in a JSON value, or undefined. Events arrive wrapped differently by each reader. */
function find(value, key) {
  if (!value || typeof value !== 'object') return undefined;
  if (!Array.isArray(value) && Object.prototype.hasOwnProperty.call(value, key)) return value[key];
  for (const v of Object.values(value)) {
    const hit = find(v, key);
    if (hit !== undefined) return hit;
  }
  return undefined;
}
const present = (v) => v !== undefined && v !== null && v !== false;
const comparable = (text) => String(text).replace(/\r\n/g, '\n').replace(/\s+$/, '');

/**
 * Why an event is not a message a person typed in a client, or [] when it is. `event` is one transcript event and
 * `session` its session, both as the authenticated source returned them.
 */
export function notAHumanMessage(event, session, claim) {
  if (!event || typeof event !== 'object') return ['the event was not read from the authenticated source'];
  if (!session || typeof session !== 'object') return ['the session was not read from the authenticated source'];
  const why = [];
  for (const kind of ['assistant', 'system', 'control_request', 'control_response', 'result', 'tool_progress']) if (present(event[kind])) why.push(`it is a ${kind} event`);
  if (!present(event.user) && event.type !== 'user') why.push('it is not a user event');
  if (find(event, 'uuid') !== claim.eventUuid) why.push('its id is not the one claimed');
  const message = find(event, 'message');
  if (!message || message.role !== 'user') why.push('its role is not user');
  if (typeof message?.content !== 'string') why.push('its content is not plain typed text');
  for (const mark of MACHINE_MARKS) if (present(find(event, mark))) why.push(`it carries ${mark}, which a typed message does not`);
  if (!HUMAN_CLIENTS.includes(find(event, 'client_platform'))) why.push('it carries no client a person types in');
  if (!Number.isFinite(find(event, 'server_received_wall_ms'))) why.push('the server did not record receiving it from a client');
  if (find(session, 'id') !== claim.sessionId) why.push('the session read is not the one claimed');
  if (!HUMAN_CLIENTS.includes(find(session, 'origin'))) why.push('its session was not started by a person in a client');
  if (present(find(session, 'parent_session_id'))) why.push('its session was started by another session');
  return why;
}

/** What a release file's `.source.json` claims, or null when it is absent or names nothing readable. */
export function sourceClaim(text) {
  const c = parse(text);
  if (!c || c.kind !== 'claude-code-session-event' || !SESSION_ID.test(String(c.sessionId)) || !EVENT_UUID.test(String(c.eventUuid))) return null;
  return { sessionId: c.sessionId, eventUuid: c.eventUuid, precedingEventUuid: EVENT_UUID.test(String(c.precedingEventUuid)) ? c.precedingEventUuid : null };
}

/** The versions the head registry adds to the base registry, and why it is not a pure append when it is not. */
export function addedVersions(baseText, headText) {
  const base = parse(baseText);
  const head = parse(headText);
  const problems = [];
  const added = [];
  if (!base || !Array.isArray(base.intents) || !head || !Array.isArray(head.intents)) return { added, problems: ['REGISTRY_UNREADABLE: the registry does not parse on both sides'] };
  const rest = (r) => canonical({ ...r, intents: null });
  if (rest(base) !== rest(head)) problems.push('HISTORY_REWRITTEN: something other than the intent list changed (note, bindings or recorded requirements)');
  base.intents.forEach((b, i) => {
    const h = head.intents[i];
    if (!h || h.intentId !== b.intentId || !Array.isArray(h.versions) || canonical(h.versions.slice(0, b.versions.length)) !== canonical(b.versions)) problems.push(`HISTORY_REWRITTEN: ${b.intentId} no longer holds its recorded versions unchanged, in order`);
  });
  const seen = new Set();
  head.intents.forEach((h, i) => {
    if (typeof h?.intentId !== 'string' || !/^INT-[A-Z0-9-]+$/.test(h.intentId) || seen.has(h.intentId) || !Array.isArray(h.versions) || canonical(Object.keys(h).sort()) !== canonical(['intentId', 'versions'])) { problems.push(`REGISTRY_UNREADABLE: intent ${i + 1} is malformed or repeated`); return; }
    seen.add(h.intentId);
    const kept = base.intents[i]?.intentId === h.intentId ? base.intents[i].versions.length : 0;
    h.versions.forEach((v, n) => {
      if (n >= kept) added.push({ intentId: h.intentId, version: n + 1, previous: n > 0 ? h.versions[n - 1] : null, entry: v });
    });
  });
  return { added, problems };
}

/**
 * Whether a change is the registration of owner instructions the authenticated source confirms.
 *
 * `read(side, file)` reads the two checkouts; `authenticated(kind, sessionId, eventUuid)` returns what the trusted
 * workflow read from the source ('session' or 'event'), or null. `applies` is false when the registry is untouched.
 * `ok` is true only when nothing was refused; every refusal names its reason.
 */
export function verifyOwnerRegistration(files, read, authenticated = () => null) {
  const changed = files.filter(Boolean);
  if (!changed.includes(REGISTRY)) return { applies: false, ok: false, refusals: [], registrations: [] };
  const refusals = [];
  // Scope: a registration changes the registry and adds source records, and nothing else rides along with it.
  for (const f of changed) {
    if (f === REGISTRY) continue;
    if (!RELEASE_FILE.test(f) && !SOURCE_FILE.test(f)) refusals.push(`OUT_OF_SCOPE: ${f} is not the registry, an owner release file or its source record`);
    else if (read('base', f) !== null) refusals.push(`IMMUTABLE_SOURCE_CHANGED: ${f} is already preserved on the canonical branch; a source record is never edited or removed`);
  }
  const { added, problems } = addedVersions(read('base', REGISTRY), read('head', REGISTRY));
  refusals.push(...problems);
  if (!problems.length && !added.length) refusals.push('NOTHING_REGISTERED: the registry changed without adding an owner-intent version');
  const registrations = [];
  for (const a of added) {
    const v = a.entry && typeof a.entry === 'object' ? a.entry : {};
    const at = `${a.intentId} v${a.version}`;
    const no = (code, text) => refusals.push(`${code}: ${at}: ${text}`);
    if (typeof v.source !== 'string' || !RELEASE_FILE.test(v.source)) { no('NOT_A_RELEASE_FILE', 'its source is not a preserved owner release file'); continue; }
    const body = read('head', v.source);
    if (body === null) { no('SOURCE_MISSING', `${v.source} does not exist`); continue; }
    if (sha256(body) !== v.sourceSha256) no('HASH_MISMATCH', `${v.source} is not the file its sha256 pins`);
    if (v.actor !== 'owner') no('NOT_OWNER', 'its actor is not the owner');
    if (typeof v.verbatim !== 'string' || !v.verbatim.trim() || !body.includes(v.verbatim)) no('NOT_VERBATIM', `its words are not in ${v.source} verbatim`);
    if (typeof v.observableOutcome !== 'string' || !v.observableOutcome.trim()) no('NO_OUTCOME', 'it names no observable outcome');
    const supersedesVersion = a.previous ? a.version - 1 : null;
    const digest = intentDigest({ ...v, intentId: a.intentId, version: a.version, supersedesVersion, prevDigest: a.previous?.digest ?? null });
    if (digest !== v.digest) no('DIGEST_MISMATCH', 'its digest does not chain to the version before it');
    // Provenance. A release file and a matching hash are what the implementing agent wrote; only the source decides.
    const claim = sourceClaim(read('head', sourceFileOf(v.source)));
    if (!claim) { no('NO_AUTHENTICATED_SOURCE', `${sourceFileOf(v.source)} names no authenticated owner message; a release file and its hash alone are not the owner's authorization`); continue; }
    const event = authenticated('event', claim.sessionId, claim.eventUuid);
    const session = authenticated('session', claim.sessionId, claim.eventUuid);
    if (!event || !session) { no('SOURCE_NOT_READ', 'the judge could not read the claimed message from the authenticated source'); continue; }
    const why = notAHumanMessage(event, session, claim);
    if (why.length) { no('NOT_A_HUMAN_MESSAGE', why.join('; ')); continue; }
    if (comparable(find(event, 'message').content) !== comparable(body)) { no('CONTENT_DIFFERS', `${v.source} is not the message as the owner sent it, whole and unedited`); continue; }
    registrations.push({ intentId: a.intentId, version: a.version, supersedesVersion, source: v.source, sessionId: claim.sessionId, eventUuid: claim.eventUuid, receivedAtMs: find(event, 'server_received_wall_ms') });
  }
  return { applies: true, ok: refusals.length === 0, refusals, registrations: refusals.length === 0 ? registrations : [] };
}

/** The messages a registration claims, for the reader: only well-formed ids ever reach a request. */
export function ownerClaims(files, read) {
  if (!files.includes(REGISTRY)) return [];
  const claims = new Map();
  for (const a of addedVersions(read('base', REGISTRY), read('head', REGISTRY)).added) {
    const source = a.entry?.source;
    if (typeof source !== 'string' || !RELEASE_FILE.test(source)) continue;
    const c = sourceClaim(read('head', sourceFileOf(source)));
    if (c) claims.set(`${c.sessionId}/${c.eventUuid}`, c);
  }
  return [...claims.values()];
}

/** What the reader wrote for a claim, read back: a file per session and per event, absent when it could not be read. */
export function sourceDirReader(dir) {
  return (kind, sessionId, eventUuid) => {
    if (!dir || !SESSION_ID.test(sessionId) || !EVENT_UUID.test(eventUuid)) return null;
    const file = path.join(dir, kind === 'session' ? `${sessionId}.session.json` : `${sessionId}.${eventUuid}.event.json`);
    try { return parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  };
}

/** One event out of a page of them, whatever envelope the page came in. */
export function eventIn(page, uuid) {
  if (!page || typeof page !== 'object') return null;
  const list = find(page, 'data');
  const items = Array.isArray(list) ? list : [page];
  return items.find((e) => e && typeof e === 'object' && find(e, 'uuid') === uuid && present(find(e, 'message'))) ?? null;
}

export const OWNER_SOURCE = 'https://api.anthropic.com';

/**
 * Read each claimed session and event from the authenticated source and write them under `dir`. It never throws and
 * never prints the token: what it could not read is simply absent, and an absent source registers nothing.
 */
export async function readOwnerEvents(claims, dir, token, request = fetch) {
  if (!token) return ['no token: nothing read'];
  const log = [];
  fs.mkdirSync(dir, { recursive: true });
  const get = async (url) => {
    try {
      const r = await request(url, { headers: { authorization: `Bearer ${token}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'ccr-byoc-2025-07-29' } });
      log.push(`${r.status} ${url.replace(OWNER_SOURCE, '')}`);
      return r.status === 200 ? await r.json() : null;
    } catch (error) {
      log.push(`failed ${url.replace(OWNER_SOURCE, '')}: ${String(error?.message ?? error).slice(0, 120)}`);
      return null;
    }
  };
  for (const c of claims.slice(0, 20)) {
    const base = `${OWNER_SOURCE}/v1/sessions/${c.sessionId}`;
    const session = await get(base);
    if (session) fs.writeFileSync(path.join(dir, `${c.sessionId}.session.json`), JSON.stringify(session));
    let event = c.precedingEventUuid ? eventIn(await get(`${base}/events?after_id=${c.precedingEventUuid}&limit=20`), c.eventUuid) : null;
    event ??= eventIn(await get(`${base}/events/${c.eventUuid}`), c.eventUuid);
    if (event) fs.writeFileSync(path.join(dir, `${c.sessionId}.${c.eventUuid}.event.json`), JSON.stringify(event));
  }
  return log;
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
  const [cmd, a, b, c, d, e] = argv;
  if (cmd === 'protected') {
    const files = fs.readFileSync(b, 'utf8').split('\n').map((s) => s.trim());
    // With both checkouts (production, then the head) a workflow is read on each side; without them every one is the owner's.
    const read = c && d ? checkoutReader(c, d) : null;
    // The registry leaves the list only for a registration verified against what the workflow read from the source.
    const verified = !!(read && e) && verifyOwnerRegistration(files.filter(Boolean), read, sourceDirReader(e)).ok;
    return protectedFiles(fs.readFileSync(a, 'utf8'), files, read, verified).join('\n');
  }
  if (cmd === 'owner-registration') {
    const files = fs.readFileSync(a, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
    return JSON.stringify(verifyOwnerRegistration(files, checkoutReader(b, c), sourceDirReader(d)), null, 2);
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
  throw new Error('usage: merge-judge.mjs protected|owner-events|owner-registration|schema|verdict|review');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  if (argv[0] === 'owner-events') {
    const files = fs.readFileSync(argv[1], 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
    const claims = ownerClaims(files, checkoutReader(argv[2], argv[3]));
    const log = claims.length ? await readOwnerEvents(claims, argv[4], String(process.env.OWNER_SOURCE_TOKEN ?? '').replace(/\s+/g, '')) : ['no owner-instruction registration in this change'];
    process.stdout.write(`${log.join('\n')}\n`);
  } else {
    const out = main(argv);
    if (out) process.stdout.write(`${out}\n`);
  }
}
