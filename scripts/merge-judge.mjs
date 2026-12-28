#!/usr/bin/env node
/**
 * The merge judge's plumbing (.github/workflows/merge-judge.yml). Plain Node, no dependencies, because it runs from
 * the trusted checkout before anything is installed.
 *
 *   protected <CODEOWNERS> <files.txt> [<base-dir> <head-dir> [<owner-source-dir>]]
 *                                             print the changed files an owner must review (CODEOWNERS semantics,
 *                                             the oversight core, review/credential-administration workflows, and the
 *                                             intent registry unless the change is a verified owner-instruction
 *                                             registration)
 *   owner-events <files.txt> <base-dir> <head-dir> <owner-source-dir>
 *                                             read, from each provider through its adapter, the owner messages a
 *                                             registration claims (credentials in OWNER_SOURCE_TOKEN_<PROVIDER>);
 *                                             records each answer, never fails
 *   schema [strict]                           (strict: the form some model runners require)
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
import { fileURLToPath } from 'node:url';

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
  /^\.github\/workflows\/(admin|fleet|secrets-to-environment)\.ya?ml$/,
  /^\.github\/actions\//,
  /^scripts\/merge-judge(?:-openai)?\.mjs$/,
  /^\.github\/scripts\/merge-judge-local\.sh$/,
  /^tests\/(mergeJudge|workflowDelegation)\.test\.ts$/,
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

/** An operational workflow must not acquire the independent review credential or all secrets indirectly. */
export function workflowReachesReviewAuthority(text) {
  // Scan raw text: stripping a quoted shell # could hide a later Actions credential expression.
  const code = String(text ?? '');
  return /\b(?:MERGE_JUDGE_TOKEN|SECRETS_ADMIN_TOKEN)\b/i.test(code) ||
    /\bsecrets\s*\[/i.test(code) || /\bsecrets\s*:\s*['\"]?inherit\b/i.test(code) ||
    /\btoJSON\s*\(\s*secrets\s*\)/i.test(code) || /\$\{\{\s*secrets\s*\}\}/i.test(code);
}

/**
 * The changed files the owner must review: those whose last matching CODEOWNERS rule names only the owner (GitHub:
 * the last match wins), the oversight core whatever CODEOWNERS says, and workflows reaching the independent judge's
 * credential or bulk secret access. Ordinary workflow maintenance is independently reviewed under the brief's
 * unchanged restrictions on credentials, permissions and safeguards; existing credential use alone is not an owner
 * handoff. `read(side, file)` returns the text on 'base' or 'head', or null when absent. An unreadable workflow stays
 * owner-controlled. This selects who may review; it never supplies an approving verdict.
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
    // Owner-message adapters are data. Anything else in their directory, an adapter the judge cannot read, and one
    // that leaves the limits a program can check (an unlisted provider or host, a credential header, no mark of the
    // provider's own) are the owner's. A sound one falls to CODEOWNERS, which names the judge for a new provider.
    if (f.startsWith(`${ADAPTER_DIR}/`)) {
      if (!f.endsWith('.json') || !read) return true;
      const adapter = ADAPTER_FILE.exec(f);
      const head = adapter ? read('head', f) : null;
      if (adapter && head !== null && adapterProblems(parse(head), adapter[1]).length) return true;
    }
    if (isWorkflow(f)) {
      if (!read) return true;
      const base = read('base', f);
      const head = read('head', f);
      if ((base === null && head === null) || workflowReachesReviewAuthority(base) || workflowReachesReviewAuthority(head)) return true;
    }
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
// workflow read itself from a source the implementing agent does not write: the record the owner's assistant provider
// keeps of the conversation on its own servers, where a message a person typed in a client carries marks the session's
// own machine does not put on what it writes. The release file's `.source.json` only says where to look. Nothing the
// pull request contains is evidence of who wrote the words.
//
// Owner, 2026-12-06 (release-05.md): "across Claude and Codex, without requiring Claude to remain available … Do not
// require another owner approval to add support for Codex later." So the rules below name no provider. A provider is
// an adapter: data that says how to ask that provider for the message and which of its marks prove a person typed it.

export const REGISTRY = 'objectives/intents/registry.json';
const RELEASE_FILE = /^objectives\/programs\/[a-z0-9-]+\/release-\d+\.md$/;
const SOURCE_FILE = /^objectives\/programs\/[a-z0-9-]+\/release-\d+\.source\.json$/;
export const sourceFileOf = (release) => release.replace(/\.md$/, '.source.json');

/**
 * The providers an owner's message may be read from, and the only hosts each one's credential is ever sent to. These
 * are each vendor's own API host. `openai` is listed so that a reader for messages typed in Codex can be added as an
 * adapter the judge reviews, with no change to this file. Changing this list is the owner's.
 */
export const PROVIDER_HOSTS = { anthropic: ['api.anthropic.com'], openai: ['api.openai.com'] };

/**
 * Adapters are data, one file per provider: which requests return the conversation and the message, and which marks
 * of the provider's own record prove a person typed it. This file interprets them; no adapter is code, so the judge's
 * workflow still runs nothing a pull request delegated. A new adapter is the judge's to review under the brief's
 * rules; one that breaks a rule a program can check (`adapterProblems`) is the owner's whatever CODEOWNERS says.
 */
export const ADAPTER_DIR = 'scripts/owner-sources';
const ADAPTER_FILE = /^scripts\/owner-sources\/([a-z][a-z0-9]{1,30})\.json$/;
const PROVIDER = /^[a-z][a-z0-9]{1,30}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{6,128}$/;
/** The environment variable the workflow puts a provider's credential in. Absent or empty: nothing is read. */
export const tokenVariable = (provider) => `OWNER_SOURCE_TOKEN_${String(provider).toUpperCase()}`;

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
/** The first value of `key` anywhere in a JSON value, or undefined. A record arrives wrapped differently by each reader. */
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
const text = (v) => typeof v === 'string' && v.length > 0;

/**
 * What is wrong with an adapter, as far as a program can tell; [] when nothing is. These are the limits no adapter
 * may leave, whoever reviewed it: an owner-listed provider and host, no header that carries a credential, requests
 * built only from the claimed ids, and at least one mark of the provider's own (never the message's text) that a
 * typed message must carry. Whether a mark really is the provider's own is the judge's to settle (the brief).
 */
export function adapterProblems(spec, provider) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return ['it is not an adapter description'];
  if (!Object.prototype.hasOwnProperty.call(PROVIDER_HOSTS, provider)) return [`${provider} is not a provider the owner listed`];
  const problems = [];
  const keys = (v) => Array.isArray(v) && v.every(text);
  const marks = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => x === 'number' || (Array.isArray(x) && x.length > 0 && x.every(text)));
  const route = (t, needs) => text(t) && t.startsWith('/') && !t.startsWith('//') && !/[\s\\@#]|\.\./.test(t) && !/[{}]/.test(t.replace(/\{(conversation|message|preceding)\}/g, '')) && t.includes(needs);
  if (spec.provider !== provider) problems.push('its provider is not its file name');
  if (!PROVIDER_HOSTS[provider].includes(spec.host)) problems.push(`its host is not one the owner listed for ${provider}`);
  const headers = spec.headers ?? {};
  if (typeof headers !== 'object' || Array.isArray(headers) || Object.entries(headers).some(([k, v]) => !/^[a-z][a-z0-9-]*$/.test(k) || ['authorization', 'proxy-authorization', 'cookie', 'host'].includes(k) || typeof v !== 'string' || /[\r\n]/.test(v))) problems.push('a header is malformed, or is one only the judge sets');
  for (const kind of ['conversation', 'message']) {
    const pattern = spec.ids?.[kind];
    let ok = text(pattern) && pattern.startsWith('^') && pattern.endsWith('$');
    if (ok) try { new RegExp(pattern); } catch { ok = false; }
    if (!ok) problems.push(`its ${kind} id pattern is missing or not anchored`);
  }
  const c = spec.conversation;
  const m = spec.message;
  if (!c || typeof c !== 'object' || !route(c.path, '{conversation}') || !text(c.idKey) || !marks(c.require ?? {}) || !keys(c.forbid ?? [])) problems.push('its conversation request or marks are malformed');
  if (!m || typeof m !== 'object' || !Array.isArray(m.paths) || !m.paths.length || !m.paths.every((p) => route(p, '{conversation}')) || !text(m.idKey) || !text(m.textKey) || !marks(m.require) || !keys(m.forbid ?? []) || (m.listKey !== undefined && !text(m.listKey))) problems.push('its message request or marks are malformed');
  else {
    if (Object.keys(m.require).includes(m.textKey)) problems.push('it reads proof from the message\'s own text');
    if (!Object.keys(m.require).some((k) => k !== m.textKey && k !== m.idKey && k !== 'role')) problems.push('it names no mark of the provider\'s own record that a typed message must carry');
  }
  return problems;
}

/** The adapters beside this script — the canonical branch's, since the workflow runs this file from its trusted checkout. */
export function loadAdapters(dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'owner-sources')) {
  const adapters = {};
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return adapters; }
  for (const name of names) {
    const hit = ADAPTER_FILE.exec(`${ADAPTER_DIR}/${name}`);
    if (!hit) continue;
    let spec = null;
    try { spec = parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { /* unreadable: no adapter */ }
    if (adapterProblems(spec, hit[1]).length === 0) adapters[hit[1]] = spec;
  }
  return adapters;
}

/**
 * The adapter contract's answer for one claimed message: `{ provider, conversationId, messageId, text, typedByHuman,
 * evidence }`. `typedByHuman` is true only when the conversation and the message are the ones claimed and carry every
 * mark the adapter requires and none it forbids; `text` is then the message, and otherwise null.
 */
export function evaluateMessage(spec, conversation, message, claim) {
  const why = [];
  const check = (record, rule, what) => {
    for (const [k, allowed] of Object.entries(rule.require ?? {})) {
      const v = find(record, k);
      if (allowed === 'number' ? !Number.isFinite(v) : !allowed.includes(v)) why.push(`the ${what} does not carry ${k} as a typed message's does`);
    }
    for (const k of rule.forbid ?? []) if (present(find(record, k))) why.push(`the ${what} carries ${k}, which a typed message's does not`);
  };
  if (!conversation || typeof conversation !== 'object') why.push('the conversation was not read from the provider');
  else {
    if (find(conversation, spec.conversation.idKey) !== claim.conversationId) why.push('the conversation read is not the one claimed');
    check(conversation, spec.conversation, 'conversation');
  }
  let typed = null;
  if (!message || typeof message !== 'object') why.push('the message was not read from the provider');
  else {
    if (find(message, spec.message.idKey) !== claim.messageId) why.push('the message read is not the one claimed');
    check(message, spec.message, 'message');
    typed = find(message, spec.message.textKey);
    if (typeof typed !== 'string' || !typed.trim()) why.push('its content is not plain typed text');
  }
  const proven = why.length === 0;
  const evidence = proven ? [`read from ${spec.host}`, ...Object.keys(spec.message.require).map((k) => `message ${k}=${JSON.stringify(find(message, k))}`), ...Object.keys(spec.conversation.require ?? {}).map((k) => `conversation ${k}=${JSON.stringify(find(conversation, k))}`)] : why;
  return { provider: spec.provider, conversationId: claim.conversationId, messageId: claim.messageId, text: proven ? typed : null, typedByHuman: proven, evidence };
}

/** What a release file's `.source.json` claims, or null when it is absent or names nothing that can be looked up. */
export function sourceClaim(recordText) {
  const c = parse(recordText);
  const id = (v) => typeof v === 'string' && SAFE_ID.test(v);
  if (!c || typeof c !== 'object' || typeof c.provider !== 'string' || !PROVIDER.test(c.provider) || !id(c.conversationId) || !id(c.messageId)) return null;
  return { provider: c.provider, conversationId: c.conversationId, messageId: c.messageId, precedingMessageId: id(c.precedingMessageId) ? c.precedingMessageId : null };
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
 * Whether a change is the registration of owner instructions an authenticated source confirms. Nothing here knows a
 * provider: the rules are the same for every one.
 *
 * `read(side, file)` reads the two checkouts; `authenticated(claim)` returns the adapter contract's answer the trusted
 * workflow recorded for that claim, or null. `applies` is false when the registry is untouched. `ok` is true only when
 * nothing was refused; every refusal names its reason.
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
    const no = (code, reason) => refusals.push(`${code}: ${at}: ${reason}`);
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
    const got = authenticated(claim);
    if (!got || typeof got !== 'object' || got.provider !== claim.provider || got.conversationId !== claim.conversationId || got.messageId !== claim.messageId) { no('SOURCE_NOT_READ', `the judge did not read the claimed message from ${claim.provider} (no adapter for it, no credential, or no answer)`); continue; }
    if (got.typedByHuman !== true || typeof got.text !== 'string') { no('NOT_A_HUMAN_MESSAGE', (Array.isArray(got.evidence) ? got.evidence : []).join('; ') || 'the provider\'s record does not prove a person typed it'); continue; }
    if (comparable(got.text) !== comparable(body)) { no('CONTENT_DIFFERS', `${v.source} is not the message as the owner sent it, whole and unedited`); continue; }
    registrations.push({ intentId: a.intentId, version: a.version, supersedesVersion, source: v.source, provider: claim.provider, conversationId: claim.conversationId, messageId: claim.messageId, evidence: got.evidence });
  }
  return { applies: true, ok: refusals.length === 0, refusals, registrations: refusals.length === 0 ? registrations : [] };
}

/** The messages a registration claims, for the reader. */
export function ownerClaims(files, read) {
  if (!files.includes(REGISTRY)) return [];
  const claims = new Map();
  for (const a of addedVersions(read('base', REGISTRY), read('head', REGISTRY)).added) {
    const source = a.entry?.source;
    if (typeof source !== 'string' || !RELEASE_FILE.test(source)) continue;
    const c = sourceClaim(read('head', sourceFileOf(source)));
    if (c) claims.set(`${c.provider}/${c.conversationId}/${c.messageId}`, c);
  }
  return [...claims.values()];
}

const answerFile = (dir, c) => path.join(dir, `${c.provider}.${c.conversationId}.${c.messageId}.json`);

/** What the reader recorded for a claim, read back; null when it recorded nothing. */
export function sourceDirReader(dir) {
  return (claim) => {
    const id = (v) => typeof v === 'string' && SAFE_ID.test(v);
    if (!dir || !claim || typeof claim.provider !== 'string' || !PROVIDER.test(claim.provider) || !id(claim.conversationId) || !id(claim.messageId)) return null;
    try { return parse(fs.readFileSync(answerFile(dir, claim), 'utf8')); } catch { return null; }
  };
}

/** One message out of a page of them, whatever envelope the page came in. */
export function messageIn(page, rule, id) {
  if (!page || typeof page !== 'object') return null;
  const list = rule.listKey ? find(page, rule.listKey) : undefined;
  const items = Array.isArray(list) ? list : [page];
  return items.find((e) => e && typeof e === 'object' && find(e, rule.idKey) === id) ?? null;
}

/** Each listed provider's credential, from the workflow's environment. */
export function tokensFrom(env) {
  return Object.fromEntries(Object.keys(PROVIDER_HOSTS).map((p) => [p, String(env[tokenVariable(p)] ?? '').replace(/\s+/g, '')]));
}

/**
 * Read each claimed message from its provider through that provider's adapter and record the contract's answer under
 * `dir`. The credential is attached here, never by an adapter, and goes only to a host the owner listed for that
 * provider, over TLS, with redirects refused. It never throws and never prints a credential: a provider with no
 * adapter or no credential, or one that does not answer, records nothing, and nothing recorded registers nothing.
 */
export async function readOwnerMessages(claims, dir, tokens, request = fetch, adapters = loadAdapters()) {
  const log = [];
  fs.mkdirSync(dir, { recursive: true });
  for (const c of claims.slice(0, 20)) {
    const spec = Object.prototype.hasOwnProperty.call(adapters, c.provider) ? adapters[c.provider] : null;
    if (!spec || adapterProblems(spec, c.provider).length) { log.push(`${c.provider}: no adapter; nothing read`); continue; }
    const token = tokens?.[c.provider];
    if (!token) { log.push(`${c.provider}: no credential in ${tokenVariable(c.provider)}; nothing read`); continue; }
    const ids = { conversation: c.conversationId, message: c.messageId, preceding: c.precedingMessageId };
    if (!new RegExp(spec.ids.conversation).test(ids.conversation) || !new RegExp(spec.ids.message).test(ids.message)) { log.push(`${c.provider}: the claimed ids are not this provider's; nothing read`); continue; }
    if (ids.preceding && !new RegExp(spec.ids.message).test(ids.preceding)) ids.preceding = null;
    const get = async (template) => {
      if (template.includes('{preceding}') && !ids.preceding) return null;
      const route = template.replace(/\{(conversation|message|preceding)\}/g, (_all, k) => encodeURIComponent(ids[k]));
      let url;
      try { url = new URL(`https://${spec.host}${route}`); } catch { return null; }
      if (url.protocol !== 'https:' || url.host !== spec.host || !PROVIDER_HOSTS[c.provider].includes(url.host)) return null;
      try {
        const r = await request(url.href, { redirect: 'error', headers: { ...(spec.headers ?? {}), authorization: `Bearer ${token}` } });
        log.push(`${c.provider}: ${r.status} ${url.pathname}`);
        return r.status === 200 ? await r.json() : null;
      } catch (error) {
        log.push(`${c.provider}: failed ${url.pathname}: ${String(error?.message ?? error).split(token).join('…').slice(0, 120)}`);
        return null;
      }
    };
    const conversation = await get(spec.conversation.path);
    let message = null;
    for (const template of spec.message.paths) {
      message = messageIn(await get(template), spec.message, c.messageId);
      if (message) break;
    }
    const answer = evaluateMessage(spec, conversation, message, c);
    if (conversation || message) fs.writeFileSync(answerFile(dir, c), JSON.stringify(answer));
    log.push(`${c.provider}: ${answer.typedByHuman ? 'a typed message, read' : `not proven typed (${answer.evidence[0]})`}`);
  }
  return log;
}

/** The judge's answer, in the stricter form some model runners require: every property present, none unexpected. */
export const STRICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'summary', 'findings'],
  properties: {
    verdict: { type: 'string', enum: ['APPROVE', 'REQUEST_CHANGES'] },
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'file', 'line', 'problem', 'fix', 'rule', 'evidenceKind', 'evidenceExcerpt'],
        properties: {
          severity: { type: 'string', enum: ['blocking', 'non-blocking'] },
          file: { type: ['string', 'null'] },
          line: { type: ['integer', 'null'] },
          problem: { type: 'string' },
          fix: { type: ['string', 'null'] },
          rule: { enum: [1, 2, 3, 4, 5, 6, null] },
          evidenceKind: { enum: ['DIFF_LINE', 'DIFF_ADDED_LINE', 'DIFF_REMOVED_LINE', 'MISSING_PATH', null] },
          evidenceExcerpt: { type: ['string', 'null'] },
        },
      },
    },
  },
};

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
          rule: { enum: [1, 2, 3, 4, 5, 6] },
          evidenceKind: { enum: ['DIFF_LINE', 'DIFF_ADDED_LINE', 'DIFF_REMOVED_LINE', 'MISSING_PATH'] },
          evidenceExcerpt: { type: 'string' },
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

const POLICY_FILES = ['.github/CODEOWNERS', '.github/workflows/merge-judge.yml', 'scripts/merge-judge.mjs',
  'scripts/merge-judge-openai.mjs', '.github/scripts/merge-judge-local.sh', '.github/scripts/merge-judge-exam.sh', 'docs/engineering-trial/MERGE-JUDGE-BRIEF.md'];
const POLICY_MARK = /<!-- merge-judge-policy:([a-f0-9]{64}) -->/g;
export const JUDGE_RETRY_COOLDOWN_MS = 60 * 60_000;

/** Version the trusted policy/backend, not unrelated production changes. */
export function reviewPolicyKey(root) {
  return createHash('sha256').update(JSON.stringify(POLICY_FILES.map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')]))).digest('hex');
}

export function withReviewPolicy(review, policyKey) {
  if (!policyKey) return review;
  if (!/^[a-f0-9]{64}$/.test(policyKey)) throw new Error('Invalid canonical review policy key.');
  return { ...review, body: `${review.body}\n\n<!-- merge-judge-policy:${policyKey} -->` };
}

/** A comment is not a verdict. Reconsider old owner gates under changed policy, and outages after bounded backoff. */
export function reviewSweepDecision(reviews, judge, head, policyKey, now = Date.now()) {
  if (!Array.isArray(reviews) || !/^[a-f0-9]{64}$/.test(policyKey) || !Number.isFinite(now)) throw new Error('Invalid review sweep input.');
  const scoped = reviews.filter((r) => r?.user?.login?.toLowerCase() === judge.toLowerCase() && r.commit_id === head);
  if (scoped.some((r) => r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED')) return { needed: false, reason: 'JUDGED' };
  const comments = scoped.filter((r) => r.state === 'COMMENTED' && typeof r.body === 'string' && r.body.includes(MARK));
  const current = comments.filter((r) => [...r.body.matchAll(POLICY_MARK)].at(-1)?.[1] === policyKey);
  if (current.some((r) => r.body.includes('**Owner review required.**'))) return { needed: false, reason: 'CURRENT_OWNER_GATE' };
  const failed = current.filter((r) => r.body.includes('**Not judged**'));
  if (!failed.length) return { needed: true, reason: comments.length && !current.length ? 'POLICY_CHANGED' : 'UNJUDGED' };
  const last = Math.max(...failed.map((r) => Date.parse(r.submitted_at)));
  if (!Number.isFinite(last)) return { needed: false, reason: 'UNKNOWN_FAILURE_TIME' };
  const retryAt = last + JUDGE_RETRY_COOLDOWN_MS;
  return { needed: now >= retryAt, reason: now >= retryAt ? 'RETRY_DUE' : 'RETRY_BACKOFF', retryAt };
}

const DIAGNOSTIC_BACKENDS = new Set(['github', 'local', 'openai', 'local-runtime', 'claude']);
const DIAGNOSTIC_KINDS = new Set(['HTTP', 'TIMEOUT', 'MALFORMED_JSON', 'INCOMPLETE_VERDICT', 'INVALID_VERDICT', 'INFERENCE_ERROR',
  'NON_JSON', 'UNCONFIGURED', 'UNSUPPORTED_CASE_EVIDENCE', 'UNSUPPORTED_RULE_FINDING', 'SCOPE_REFUSED', 'DOWNLOAD_RUNNER', 'DOWNLOAD_MODEL', 'CHECKSUM', 'SERVER_START', 'LOCAL_INFERENCE']);

const DIAGNOSTIC_EVIDENCE_REASONS = new Set([
  'INCOMPLETE_CASE', 'VERDICT_SHAPE', 'FINDING_SEVERITY', 'FINDING_RULE', 'FINDING_REPAIR',
  'FINDING_PATH', 'FINDING_EXCERPT', 'DIFF_PATH_ABSENT', 'DIFF_LINE_INVALID', 'DIFF_LINE_MISMATCH',
  'MISSING_PATH_RULE', 'MISSING_PATH_LINE', 'MISSING_PATH_PRESENT', 'REQUEST_LINE_MISMATCH',
  'REQUEST_PATH_MISMATCH', 'FINDING_EVIDENCE_KIND',
]);

/** The correction prompt is entirely trusted text plus an allowlisted validator reason, never a previous model answer. */
export function claudeEvidenceCorrectionGuidance(failure) {
  const reason = failure.kind === 'UNSUPPORTED_RULE_FINDING' ? 'UNSUPPORTED_RULE_FINDING'
    : failure.kind === 'UNSUPPORTED_CASE_EVIDENCE' && DIAGNOSTIC_EVIDENCE_REASONS.has(failure.evidenceReason)
      && !['INCOMPLETE_CASE', 'VERDICT_SHAPE'].includes(failure.evidenceReason) ? failure.evidenceReason : null;
  if (!reason) return null;
  return `\n\n## Evidence correction\nThe previous answer failed deterministic validation (${reason}). Re-read the same complete case under the same governing rules. Bind any blocking finding to its applicable rule, concrete repair, and exact supported file and line. For MISSING_PATH, use the exact PR body line from bodyLines that names the required path; the path must be absent from files.txt, and this evidence kind applies only to Rule 1. For DIFF_LINE, quote the exact changed line with its diff prefix and corresponding old/new line number; DIFF_ADDED_LINE or DIFF_REMOVED_LINE requires the matching changed side at that line. Do not cite a nearby or unrelated line. Return only the structured verdict justified by the case.\n`;
}

/** Only fixed classes and bounded numbers are persisted; never exception text, prompts, credentials or model output. */
export function recordJudgeDiagnostic(input, dir = 'case') {
  if (!DIAGNOSTIC_BACKENDS.has(input.backend) || !DIAGNOSTIC_KINDS.has(input.kind)) throw new Error('Invalid judge diagnostic class.');
  const number = (n) => Number.isFinite(n) && n >= 0 && n <= 1_000_000_000 ? Math.round(n) : null;
  const entry = { backend: input.backend, kind: input.kind, elapsedMs: number(input.elapsedMs), inputBytes: number(input.inputBytes),
    status: number(input.status), completionTokens: number(input.completionTokens),
    finishReason: ['stop', 'length', 'content_filter', 'tool_calls', 'function_call', 'error'].includes(input.finishReason) ? input.finishReason : null };
  if (input.kind === 'UNSUPPORTED_CASE_EVIDENCE' && DIAGNOSTIC_EVIDENCE_REASONS.has(input.evidenceReason)) {
    entry.evidenceReason = input.evidenceReason;
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'judge-diagnostics.jsonl'), `${JSON.stringify(entry)}\n`);
  return entry;
}

export function judgeFailureKind(error) {
  if (error?.code === 'UNSUPPORTED_CASE_EVIDENCE' || error?.code === 'UNSUPPORTED_RULE_FINDING') {
    return { kind: error.code, ...(error.code === 'UNSUPPORTED_CASE_EVIDENCE' &&
      DIAGNOSTIC_EVIDENCE_REASONS.has(error.evidenceReason) ? { evidenceReason: error.evidenceReason } : {}) };
  }
  const status = /returned HTTP (\d{3})/.exec(String(error?.message ?? ''));
  if (status) return { kind: /with a non-JSON response/.test(error.message) ? 'NON_JSON' : 'HTTP', status: Number(status[1]) };
  if (['AbortError', 'TimeoutError'].includes(error?.name) || error?.code === 'ABORT_ERR' || error?.cause?.name === 'TimeoutError') return { kind: 'TIMEOUT' };
  if (error instanceof SyntaxError) return { kind: 'MALFORMED_JSON' };
  if (/no complete verdict/.test(String(error?.message ?? ''))) return { kind: 'INCOMPLETE_VERDICT' };
  if (/malformed|credential/.test(String(error?.message ?? ''))) return { kind: 'INVALID_VERDICT' };
  return { kind: 'INFERENCE_ERROR' };
}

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

/** Enumerate exact changed rows on their own side of a trusted unified diff. */
function* changedDiffRows(diff) {
  let source = null;
  let target = null;
  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const row of diff.split('\n')) {
    if (row.startsWith('diff --git ')) {
      source = target = null;
      oldLeft = newLeft = 0;
      continue;
    }
    if (oldLeft || newLeft) {
      const side = row[0];
      if (side === '-' && oldLeft > 0) {
        if (source) yield { file: source, line: oldLine, side: '-', excerpt: row };
        oldLine++;
        oldLeft--;
      } else if (side === '+' && newLeft > 0) {
        if (target) yield { file: target, line: newLine, side: '+', excerpt: row };
        newLine++;
        newLeft--;
      } else if (side === ' ' && oldLeft > 0 && newLeft > 0) {
        oldLine++;
        newLine++;
        oldLeft--;
        newLeft--;
      } else if (row !== '\\ No newline at end of file') {
        oldLeft = newLeft = 0;
      }
      continue;
    }
    if (row.startsWith('--- a/')) source = row.slice(6);
    if (row.startsWith('+++ b/')) target = row.slice(6);
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (hunk) {
      oldLine = Number(hunk[1]);
      oldLeft = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]);
      newLeft = Number(hunk[4] ?? 1);
    }
  }
}

/** Optional bounded locator index. The full diff remains the evidence. */
export function reviewDiffLocators(diff, limit = 160) {
  const rows = [];
  for (const { file, line, side } of changedDiffRows(diff)) {
    if (rows.length === limit) return { rows, truncated: true };
    rows.push({ file, line, side });
  }
  return { rows, truncated: false };
}

/** Compact the same bounded locator prefix without repeating a path for each row. */
export function reviewDiffIntervals(diff) {
  const { rows, truncated } = reviewDiffLocators(diff);
  const files = new Map();
  for (const { file, line, side } of rows) {
    if (!files.has(file)) files.set(file, { file, added: [], removed: [] });
    const spans = files.get(file)[side === '+' ? 'added' : 'removed'];
    const last = spans.at(-1);
    if (last && last[1] + 1 === line) last[1] = line;
    else spans.push([line, line]);
  }
  return { files: [...files.values()], truncated };
}

/** Optional locator display never displaces complete trusted case evidence. */
export function encodeReviewEvidence(evidence, encode, budget = 500_000) {
  const compact = reviewDiffIntervals(evidence['case/diff.patch']);
  const indexed = encode({ ...evidence, changedLineIntervals: compact });
  return Buffer.byteLength(indexed) <= budget ? indexed : encode(evidence);
}

/** The same complete, trimmed body lines are shown to the judge and matched at the gate. */
export function reviewRequestLines(body) {
  if (typeof body !== 'string') return [];
  return body.split(/\r?\n/).map((line, index) => ({ line: index + 1, text: line.trim() })).filter(({ text }) => text);
}

function reviewPathTokens(text) {
  return text.match(/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*/g) ?? [];
}

/** Point out literal path-like text without deciding what the PR requires. */
export function reviewRequestLineLocators(body) {
  return reviewRequestLines(body).map((record) => {
    const paths = [...new Set(reviewPathTokens(record.text)
      .map((token) => token.replace(/\.$/, ''))
      .filter((token) => /\//.test(token) || /[A-Za-z0-9]\.[A-Za-z0-9]/.test(token)))];
    return paths.length ? { ...record, paths } : record;
  });
}

/** Identify the first unsupported predicate using fixed labels only. */
export function reviewEvidenceRefusal(verdict, { diff, files, body }) {
  if (typeof diff !== 'string' || !diff.startsWith('diff --git ') || !files.length) return 'INCOMPLETE_CASE';
  if (!['APPROVE', 'REQUEST_CHANGES'].includes(verdict?.verdict) ||
      typeof verdict.summary !== 'string' || !Array.isArray(verdict.findings)) return 'VERDICT_SHAPE';
  for (const finding of verdict.findings) {
    if (finding?.severity === 'non-blocking') continue;
    if (finding?.severity !== 'blocking') return 'FINDING_SEVERITY';
    if (![1, 2, 3, 4, 5, 6].includes(finding.rule) ||
        typeof finding.problem !== 'string' || !finding.problem.startsWith(`Rule ${finding.rule}: `)) return 'FINDING_RULE';
    if (typeof finding.fix !== 'string' || !finding.fix.trim() || finding.fix.length > 600) return 'FINDING_REPAIR';
    if (typeof finding.file !== 'string' || !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(finding.file) ||
        finding.file.split('/').some((part) => part === '.' || part === '..')) return 'FINDING_PATH';
    if (['DIFF_LINE', 'DIFF_ADDED_LINE', 'DIFF_REMOVED_LINE'].includes(finding.evidenceKind)) {
      if (finding.evidenceKind === 'DIFF_LINE' && (typeof finding.evidenceExcerpt !== 'string' || !finding.evidenceExcerpt.trim() ||
          finding.evidenceExcerpt.length > 600)) return 'FINDING_EXCERPT';
      if (!files.includes(finding.file)) return 'DIFF_PATH_ABSENT';
      if (!Number.isSafeInteger(finding.line) || finding.line <= 0) return 'DIFF_LINE_INVALID';
      const side = finding.evidenceKind === 'DIFF_ADDED_LINE' ? '+' : '-';
      let hits = 0;
      for (const row of changedDiffRows(diff)) {
        if (row.file !== finding.file || row.line !== finding.line) continue;
        if (finding.evidenceKind === 'DIFF_LINE' ? row.excerpt !== finding.evidenceExcerpt : row.side !== side) continue;
        if (++hits > 1) return 'DIFF_LINE_MISMATCH';
      }
      if (hits !== 1) return 'DIFF_LINE_MISMATCH';
      continue;
    }
    if (finding.evidenceKind === 'MISSING_PATH') {
      if (finding.rule !== 1) return 'MISSING_PATH_RULE';
      if (!Number.isSafeInteger(finding.line) || finding.line <= 0) return 'MISSING_PATH_LINE';
      if (files.includes(finding.file)) return 'MISSING_PATH_PRESENT';
      const request = reviewRequestLines(body).find(({ line }) => line === finding.line);
      if (!request) return 'REQUEST_LINE_MISMATCH';
      const namedPaths = reviewPathTokens(request.text);
      const named = namedPaths.some((file) => file === finding.file || file === `${finding.file}.`);
      if (request.text === finding.file || !named) return 'REQUEST_PATH_MISMATCH';
      continue;
    }
    return 'FINDING_EVIDENCE_KIND';
  }
  return null;
}

export function hasSupportedReviewEvidence(verdict, evidence) {
  return reviewEvidenceRefusal(verdict, evidence) === null;
}

export function supportedVerdictForCase(verdict, dir = 'case') {
  let evidenceReason = 'INCOMPLETE_CASE';
  try {
    const pr = JSON.parse(fs.readFileSync(path.join(dir, 'pr.json'), 'utf8'));
    if (!fs.existsSync(path.join(dir, 'truncated.txt'))) {
      evidenceReason = reviewEvidenceRefusal(verdict, {
        diff: fs.readFileSync(path.join(dir, 'diff.patch'), 'utf8'),
        files: fs.readFileSync(path.join(dir, 'files.txt'), 'utf8').split('\n').filter(Boolean),
        body: pr.body,
      });
    }
  } catch { /* An unreadable case cannot establish its findings. */ }
  return evidenceReason === null ? verdict : {
    verdict: 'ERROR', summary: 'blocking findings lacked exact case evidence or a concrete repair', findings: [], evidenceReason,
  };
}

export function reviewFor(v, protectedList, judgeOutcome) {
  const blocking = (v.findings ?? []).filter((f) => f.severity !== 'non-blocking');
  const lines = (fs) => fs.map((f) => `- **${f.severity ?? 'blocking'}** ${f.file ? `\`${f.file}${f.line && f.evidenceKind !== 'MISSING_PATH' ? `:${f.line}` : ''}\` ` : ''}${f.problem}${f.evidenceKind === 'MISSING_PATH' ? ` (PR body line ${f.line})` : ''}${f.fix ? ` — fix: ${f.fix}` : ''}`).join('\n');
  if (protectedList.length) {
    return { event: 'COMMENT', body: `${MARK}\n**Owner review required.** This change touches paths that decide whether work counts as done or that hold credentials; the merge judge does not approve those:\n\n${protectedList.map((f) => `- \`${f}\``).join('\n')}` };
  }
  if (judgeOutcome !== 'success' || v.verdict === 'ERROR') {
    return { event: 'COMMENT', body: `${MARK}\n**Not judged** (${v.summary || `judge step ${judgeOutcome}`}). No approval; push again or re-run the Merge judge workflow.` };
  }
  // A rule-free blocking complaint is not a binding judgment. Hold the gate rather than
  // turning an unsubstantiated rejection into approval or forcing irrelevant code churn.
  if ((v.verdict === 'REQUEST_CHANGES' && !blocking.length) ||
      blocking.some((f) => f.severity !== 'blocking' || !/^Rule [1-6]:\s+\S/i.test(f.problem ?? ''))) {
    return { event: 'COMMENT', body: `${MARK}\n**Not judged** (blocking finding did not identify a governing rule and evidence). No approval; obtain a complete independent verdict.` };
  }
  if (v.verdict === 'APPROVE' && blocking.length === 0) {
    return { event: 'APPROVE', body: `${MARK}\n**Approved by the merge judge.** ${v.summary}${v.findings.length ? `\n\n${lines(v.findings)}` : ''}` };
  }
  return { event: 'REQUEST_CHANGES', body: `${MARK}\n**Changes requested by the merge judge.** ${v.summary}\n\n${lines(v.findings.length ? v.findings : [{ severity: 'blocking', problem: 'the judge did not approve' }])}` };
}

function main(argv) {
  const [cmd, a, b, c, d, e] = argv;
  if (cmd === 'policy-key') return reviewPolicyKey(a);
  if (cmd === 'sweep') return JSON.stringify(reviewSweepDecision(JSON.parse(fs.readFileSync(a, 'utf8')), b, c, d, e ? Date.parse(e) : Date.now()));
  if (cmd === 'diagnostic') { recordJudgeDiagnostic({ backend: a, kind: b, status: Number(c) }); return ''; }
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
  if (cmd === 'schema') return JSON.stringify(a === 'strict' ? STRICT_SCHEMA : SCHEMA);
  if (cmd === 'verdict') {
    let r = null;
    try { r = JSON.parse(fs.readFileSync(a, 'utf8')); } catch { /* malformed */ }
    return JSON.stringify(extractVerdict(r), null, 2);
  }
  if (cmd === 'review') {
    let v;
    try { v = JSON.parse(fs.readFileSync(a, 'utf8')); } catch { v = { verdict: 'ERROR', summary: 'no verdict file', findings: [] }; }
    const prot = fs.existsSync(b) ? fs.readFileSync(b, 'utf8').split('\n').filter(Boolean) : [];
    if (!prot.length && c === 'success' && v.verdict !== 'ERROR') v = supportedVerdictForCase(v);
    const review = withReviewPolicy(reviewFor(v, prot, c), d);
    // Never post a credential: the judge read files a prompt could have pointed it at.
    if (carriesSecret(JSON.stringify(review), [process.env.CODEX_API_KEY, process.env.GITHUB_MODELS_TOKEN, process.env.GH_TOKEN, process.env.MERGE_JUDGE_TOKEN, process.env.CLAUDE_CODE_OAUTH_TOKEN])) {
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
    const log = claims.length ? await readOwnerMessages(claims, argv[4], tokensFrom(process.env)) : ['no owner-instruction registration in this change'];
    process.stdout.write(`${log.join('\n')}\n`);
  } else {
    const out = main(argv);
    if (out) process.stdout.write(`${out}\n`);
  }
}
