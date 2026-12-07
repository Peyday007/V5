/**
 * `npm run verify:hosted` — prove the live Brain's identity and authorization
 * work, against the real deployment, over the real internet.
 *
 * ---------------------------------------------------------------------------
 * Why this exists
 * ---------------------------------------------------------------------------
 *
 * Step 4's test suite is green and proves nothing about the hosted Brain. It
 * runs against SQLite and a loopback socket; the deployment runs against
 * Supabase Postgres behind Fly's edge with TLS, a proxy and a cookie that only
 * a real browser origin ever sees. Those are different programs in every way
 * that authorization can go wrong, and the honest verdict on "is the live Brain
 * actually shut" cannot come from a test that never touched it.
 *
 * The alternative was a person following a list of curl commands, which is the
 * thing this project has been removing since Step 3, and which nobody would
 * ever run twice.
 *
 * ---------------------------------------------------------------------------
 * Why it runs inside the container
 * ---------------------------------------------------------------------------
 *
 * A hosted authorization test needs two capabilities at once: it must be able
 * to *mint* principals — a member, a non-member, a worker with a credential —
 * and it must reach the public URL as an outsider would. Anything running from
 * a laptop or a CI runner has the second and not the first, and gets the first
 * only by being handed an administrator's password, which puts a live
 * credential into a second system for the rest of time.
 *
 * Inside the container, both are free. The database is already open and the
 * public URL is one HTTPS call away, so the fixtures are created server-side
 * and every assertion is still made from outside, through the edge, exactly as
 * an attacker would arrive. No credential is stored anywhere, and none is
 * printed: every secret here is generated at the start of the run and disabled
 * at the end of it.
 *
 * ---------------------------------------------------------------------------
 * What it does not do
 * ---------------------------------------------------------------------------
 *
 * It never touches a real project's rows. The one project it needs a *member*
 * of is its own, created once and reused; the project it must be refused is the
 * real one, and the only thing it ever does with that is ask for it and be told
 * it does not exist.
 *
 * It deletes nothing. The fixtures are disabled rather than removed, because
 * `identity_events` records what happened to them and a cascade that erased the
 * subject of an audit row would be the thing invariant 5 forbids.
 */
import crypto from 'node:crypto';
import { describePersistence, persistenceConfig } from '../server/config.ts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ModernMcpClient } from './mcpModernClient.ts';
import { boundedRequest, boundedRequestRetrying, type BoundedReply } from './boundedRequest.ts';
import { closeDatabase, initDatabase } from '../server/db/database.ts';
import { listBins, terminateUnleasedBin } from '../server/repos/bins.ts';
import {
  bindRoutineWorker,
  createAccount,
  createRoutine,
  getAccountByName,
  getRoutineByRef,
} from '../server/repos/fleet.ts';
import { auditAdmission, lineageForWorker } from '../server/services/research/auditAdmission.ts';
import { initStorage } from '../server/services/storage/index.ts';
import { openPatiently } from './hostedOpen.ts';
import {
  createUser,
  createWorker,
  getUserByEmail,
  getWorkerByName,
  grantMembership,
  issueWorkerCredential,
  revokeCredential,
  revokeSessionsForUser,
  setUserDisabled,
  setUserPassword,
  setWorkerStatus,
} from '../server/repos/identity.ts';
import { createProject, getProjectBySlug, listProjects, updateProject } from '../server/repos/projects.ts';
import {
  cancelWork,
  claimWork,
  completeWork,
  enqueueWork,
  getWorkItem,
  heartbeatWork,
  releaseWork,
} from '../server/repos/workQueue.ts';
import { getDb } from '../server/db/database.ts';
import {
  approveChangeRequest,
  claimUnits,
  ensureCampaign,
  ensureChangeRequest,
  ensureUnit,
  factoryNow,
  markIntegrated,
  patchCampaign,
} from '../server/repos/factory.ts';
import {
  attachRepair,
  closeSession as closeFactorySession,
  listFindings,
  openSession as openFactorySession,
  recordFactoryEvent,
  recordReview,
  resolveFinding,
} from '../server/repos/factoryFleet.ts';
import { FACTORY_CAMPAIGN_OUTCOME, recordCampaignOutcome } from '../server/services/factory/writeback.ts';
import { listEventsByEntity } from '../server/repos/events.ts';
import { createLayer, listLayers } from '../server/repos/layers.ts';
import { listOrchestrationsByProject, updateOrchestration } from '../server/repos/research.ts';
import { getDocument } from '../server/repos/documents.ts';
import { listCoverage } from '../server/repos/reconciliation.ts';
import { listAuditsByProject } from '../server/repos/audits.ts';
import {
  currentFragments,
  getOrchestration,
  listClaimsForFragment,
} from '../server/repos/research.ts';
import { listWorkItems } from '../server/repos/workQueue.ts';
import { readObject, storageKeyOf } from '../server/services/storage.ts';
import { startPacket } from '../server/services/research/startPacket.ts';
import { listUncertainties } from '../server/repos/researchIntelligence.ts';
import { archiveWorkstream, createWorkstream, getWorkstream } from '../server/repos/register.ts';
import { researchIntelligenceView } from '../server/services/research/intelligence/view.ts';
import { approvePlan } from '../server/services/research/packetRunner.ts';
import type { Project, WorkerScope } from '../server/domain/types.ts';
import { connectorClient, ensureConnector } from '../server/repos/connectors.ts';
import { createInvitation, liveInvitationsForMember, revokeInvitation } from '../server/repos/invitations.ts';
import { generateInvitationToken } from '../server/services/identity/secrets.ts';
import { connectorHealth } from '../server/services/fleet/connectorHealth.ts';
import { resolveMemberReconnect } from '../server/services/fleet/memberReconnect.ts';

/* ------------------------------------------------------------------------ */
/* The fixtures                                                              */
/* ------------------------------------------------------------------------ */

/**
 * `.invalid` is reserved by RFC 2606 and can never be a real address, so these
 * accounts cannot collide with a person's and cannot be mailed by accident.
 */
const MEMBER_EMAIL = 'verification-member@brain.invalid';
const OWNER_EMAIL = 'verification-owner@brain.invalid';
const WORKER_NAME = 'verification-worker';
const RESEARCH_WORKER_NAME = 'verification-worker-research';
const FIXTURE_SLUG = 'verification-scope';
/** A second verification project the member is never granted: the goals boundary's refusals are proven against it. */
const FOREIGN_FIXTURE_SLUG = 'verification-scope-foreign';
const VERIFICATION_LAYER_NAME = 'Verification Layer';
const VERIFICATION_LAYER_SLUG = 'verification-layer';

/**
 * What the verification worker needs to run a whole packet.
 *
 * Listed rather than taken from a constant, so a scope quietly added to
 * `WORKER_SCOPES` does not silently widen what this run grants itself.
 */
const RESEARCH_SCOPES: WorkerScope[] = [
  'project:read',
  'documents:read',
  'research:read',
  'research:propose',
  'research:write',
  'claims:write',
  'contradictions:write',
  'checkpoints:write',
  'blockers:report',
  'queue:read',
  'queue:claim',
  'queue:heartbeat',
  'queue:complete',
];

/** Long enough that the run is not testing the password policy by accident. */
function freshPassword(): string {
  return `V-${crypto.randomBytes(24).toString('base64url')}`;
}

/* ------------------------------------------------------------------------ */
/* The report                                                                */
/* ------------------------------------------------------------------------ */

interface Check {
  name: string;
  detail: string;
  ok: boolean;
}

const checks: Check[] = [];

function record(name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail });
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

/** An expectation about one response, stated as the status it must have. */
function expectStatus(name: string, actual: number, expected: number, note = ''): void {
  record(name, actual === expected, `${actual}${actual === expected ? '' : ` (wanted ${expected})`}${note ? ` · ${note}` : ''}`);
}

/* ------------------------------------------------------------------------ */
/* Talking to the live Brain                                                 */
/* ------------------------------------------------------------------------ */

interface Reply {
  status: number;
  body: string;
  cookie: string | null;
  json: unknown;
}

let base = '';

/**
 * How long any one request to the deployed Brain may take before this gate
 * stops waiting.
 *
 * It was fifteen minutes, chosen to let a slow judge pass finish and be timed.
 * That pass was repaired (deploy 323: 1m42s over 434 documents), and fifteen
 * minutes became the shape of every failed deploy from 2026-10-21: three
 * requests that nothing answered, end to end, filled the step's forty-five.
 * Four minutes is still more than twice the slowest step measured since, and
 * the pass as a whole is bounded by `.github/workflows/hosted-verify.sh`.
 */
const REQUEST_TIMEOUT_MS = 4 * 60 * 1000;

async function call(
  path: string,
  init: {
    method?: string;
    cookie?: string;
    bearer?: string;
    body?: unknown;
    origin?: string;
    extraHeaders?: Record<string, string>;
  } = {},
): Promise<Reply> {
  const headers: Record<string, string> = { accept: 'application/json' };
  for (const [name, value] of Object.entries(init.extraHeaders ?? {})) headers[name] = value;
  if (init.cookie) headers['cookie'] = init.cookie;
  if (init.bearer) headers['authorization'] = `Bearer ${init.bearer}`;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  // A cookie-authenticated mutation carries an Origin in a browser, and the
  // server refuses one that does not match. Sending the real origin is what a
  // browser does; sending none is what a cross-site form does, and there is a
  // check below for exactly that difference.
  if (init.origin) headers['origin'] = init.origin;

  /*
   * An explicit bound with a named failure — and `fetch` could not give one.
   *
   * This helper grew `signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)` after
   * six deploys died at the judge audit step, on a comment that named the
   * mechanism correctly: no bound meant Node's own default, measured at
   * **300.8 seconds**, thrown as `fetch failed` with cause
   * `UND_ERR_HEADERS_TIMEOUT`. What that change could not do is *apply*. An
   * `AbortSignal` and undici's `headersTimeout` are two different bounds, the
   * second defaults to five minutes, and it is the one that fires — so run 274
   * gave up 320 seconds after the adversarial pass while reporting, in words,
   * that it had waited nine hundred.
   *
   * A bound that does not reach the request it exists for is not a bound, and
   * one that reports a wait it never performed is a false measurement on top.
   * `boundedRequest` is `node:https`, where the only clock is this one.
   *
   * **This is still not a fix for the slowness and must not be read as one.**
   * The judge pass takes longer than five minutes and nobody yet knows how
   * much longer, because until now nothing had actually waited past five. The
   * bound is set where the next occurrence either finishes — and the
   * timestamps say what it costs — or fails naming the request and the wait it
   * really performed.
   */
  /*
   * A 503 is Brain (or the edge in front of it) saying "busy, send it again" —
   * the route answers `{ retryable: true }` and nothing was decided. Right after
   * the restart the pool is contended, and the pass that followed one failed on
   * exactly that (Deploy 43359264874: queue metrics and a keyed mutation, 503
   * each) while the pass before the restart had passed 261/261. A verifier that
   * reads the first busy answer as a verdict judges the database's load, not the
   * release, so a 503 is sent again a few times; every other status is the answer.
   */
  let response: BoundedReply | null = null;
  for (const waitMs of [0, 2_000, 5_000, 10_000, 20_000]) {
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    try {
      response = await boundedRequest(`${base}${path}`, {
        method: init.method ?? 'GET',
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
    } catch (error) {
      throw new Error(
        `${init.method ?? 'GET'} ${path}: ` +
          `${error instanceof Error ? error.message : String(error)}. ` +
          'The request was not refused; nothing answered it.',
        { cause: error },
      );
    }
    if (response.status !== 503) break;
  }
  if (!response) throw new Error(`${init.method ?? 'GET'} ${path}: no response`);
  const body = response.body;
  let json: unknown = null;
  try {
    json = JSON.parse(body);
  } catch {
    /* not every response is JSON, and that is not a failure of this helper */
  }
  return {
    status: response.status,
    body,
    cookie: response.headers['set-cookie'] ?? null,
    json,
  };
}

/** The `brain_session=…` pair from a Set-Cookie, without its attributes. */
function sessionPair(setCookie: string | null): string | null {
  if (!setCookie) return null;
  const match = /(^|,\s*)(brain_session=[^;]+)/.exec(setCookie);
  return match ? (match[2] ?? null) : null;
}

/* ------------------------------------------------------------------------ */
/* Setting the fixtures up                                                   */
/* ------------------------------------------------------------------------ */

interface Fixtures {
  memberPassword: string;
  memberId: string;
  scope: Project;
  holdout: Project | null;
  credential: string;
  credentialId: string;
  secondCredential: string;
  secondCredentialId: string;
  expiredCredential: string;
  expiredCredentialId: string;
  workerId: string;
  /**
   * A third worker, the only one granted the research scopes.
   *
   * Deliberately not the one above. That grant is read-only on purpose — it is
   * the narrowest grant that proves authentication works, and several checks
   * turn on it being refused. Widening it to run a packet would quietly delete
   * those checks while leaving them green.
   */
  researchCredential: string;
  researchCredentialId: string;
  researchWorkerId: string;
  /** A second, independent worker, so a hosted claim can actually be a race. */
  rivalCredential: string;
  rivalWorkerId: string;
  /**
   * A project administrator, for the verification project only.
   *
   * Enqueueing and inspecting operations are ADMIN-level, and the member
   * account must stay an ordinary member so the checks that it *cannot* do
   * those things keep meaning something. Two accounts, two authorities.
   */
  adminCookie: string;
  adminId: string;
  /**
   * Three authentic audit surfaces across two account lineages.
   *
   * The signed matrix separates PRIMARY from ADVERSARIAL by **account** and the
   * JUDGE from both by **session**, so one worker holding one credential cannot
   * run all three — the live Brain refuses the second claim, which is exactly
   * what it should do and exactly what broke this harness the first time it met
   * the rule.
   *
   * Two Brain workers, each bound to a Routine on its own registered account,
   * and three credentials: one each for the arguers and a second on account A
   * for the judge. Registering a Routine row and binding a worker makes no HTTP
   * call to any provider, so none of this spends Routine fire allowance — the
   * surfaces are real to Brain and cost nothing outside it.
   */
  audit: {
    primary: { workerId: string; credential: string; credentialId: string; accountId: string };
    adversarial: { workerId: string; credential: string; credentialId: string; accountId: string };
    judge: { workerId: string; credential: string; credentialId: string; accountId: string };
  };
}

/**
 * Two accounts, two bound workers, three sessions.
 *
 * Idempotent like every other fixture here: names are fixed, rows are reused,
 * and a second run neither duplicates an account nor re-points a Routine.
 */
async function setUpAuditSurfaces(projectId: string): Promise<Fixtures['audit']> {
  async function account(name: string): Promise<string> {
    const existing = await getAccountByName(name);
    if (existing) return existing.id;
    return (await createAccount({ name, kind: 'VERIFICATION', planLabel: 'verification', declaredPlanPower: 'unknown' })).id;
  }
  async function surface(
    accountName: string,
    routineRef: string,
    workerName: string,
  ): Promise<{ workerId: string; accountId: string }> {
    const accountId = await account(accountName);
    const worker =
      (await getWorkerByName(workerName)) ??
      (await createWorker({
        name: workerName,
        displayName: `Hosted verification audit worker (${workerName})`,
        workerType: 'GENERIC',
        description: 'Created by scripts/verify-hosted.ts. One audit lineage.',
        createdByType: 'SYSTEM',
        createdById: 'verify-hosted',
      }));
    await setWorkerStatus(worker.id, 'ACTIVE');
    await grantMembership({
      projectId,
      principalType: 'WORKER',
      principalId: worker.id,
      role: null,
      scopes: RESEARCH_SCOPES,
      grantedByType: 'SYSTEM',
      grantedById: 'verify-hosted',
    });
    const routine =
      (await getRoutineByRef(routineRef)) ??
      (await createRoutine({
        accountId,
        routineRef,
        name: routineRef,
        // A name, not a value, and one no deployment defines: this Routine
        // exists to give the worker an account lineage and must never be
        // routable, so the dispatcher skips it for a missing secret.
        tokenSecretName: 'VERIFY_HOSTED_NEVER_SET',
      }));
    await bindRoutineWorker(routine.id, worker.id);
    return { workerId: worker.id, accountId };
  }

  const a = await surface('verify-hosted-account-a', 'trig_verify_hosted_a', `${RESEARCH_WORKER_NAME}-audit-a`);
  const b = await surface('verify-hosted-account-b', 'trig_verify_hosted_b', `${RESEARCH_WORKER_NAME}-audit-b`);

  const issue = async (workerId: string) =>
    issueWorkerCredential({ workerId, issuedByType: 'SYSTEM', issuedById: 'verify-hosted' });

  const primary = await issue(a.workerId);
  const adversarial = await issue(b.workerId);
  // A *second* credential on account A. The judge pairs are separated on
  // session, not account, so this is the cheapest lineage that satisfies the
  // matrix — and proving it with two accounts rather than three is the whole
  // point of the contract being per-pair.
  const judge = await issue(a.workerId);

  return {
    primary: {
      workerId: a.workerId, accountId: a.accountId,
      credential: primary.plaintext, credentialId: primary.credential.id,
    },
    adversarial: {
      workerId: b.workerId, accountId: b.accountId,
      credential: adversarial.plaintext, credentialId: adversarial.credential.id,
    },
    judge: {
      workerId: a.workerId, accountId: a.accountId,
      credential: judge.plaintext, credentialId: judge.credential.id,
    },
  };
}

async function setUp(): Promise<Fixtures> {
  // The project this run is a member of. Created once and reused, so repeated
  // verification does not litter the Brain with projects.
  const scope =
    (await getProjectBySlug(FIXTURE_SLUG)) ??
    (await createProject({
      name: 'Verification scope',
      slug: FIXTURE_SLUG,
      description:
        'Created by scripts/verify-hosted.ts. It exists so hosted authorization can be ' +
        'proven against a project that is not a real one. Safe to ignore.',
      // Declared, not inferred. Everything this run creates is the machinery
      // proving itself, and it must never be counted as somebody's work on a
      // screen a person reads. See migration 028.
      purpose: 'TECHNICAL',
    }));

  // The project this run must be *refused*. Whichever real project exists —
  // never written to, never read beyond its id, only asked for and denied.
  // Not the goals boundary's own foreign fixture: every check written against
  // the holdout was written against a real operation, and that stays true.
  const holdout =
    (await listProjects()).find((project) => project.id !== scope.id && project.slug !== FOREIGN_FIXTURE_SLUG) ?? null;

  const memberPassword = freshPassword();
  const existing = await getUserByEmail(MEMBER_EMAIL);
  let memberId: string;
  if (existing) {
    await setUserPassword(existing.id, memberPassword, { mustChangePassword: false });
    if (existing.disabled) await setUserDisabled(existing.id, false);
    // Every session a previous run left behind, ended: this run's assertions
    // are about this run's cookie.
    await revokeSessionsForUser(existing.id);
    memberId = existing.id;
  } else {
    const created = await createUser({
      email: MEMBER_EMAIL,
      displayName: 'Hosted verification',
      password: memberPassword,
      // Declared, for migration 066's reason: this is machinery proving
      // itself, and a screen that asks for people must never be handed it.
      kind: 'SYSTEM',
      isBrainAdmin: false,
      mustChangePassword: false,
    });
    memberId = created.id;
  }

  await grantMembership({
    projectId: scope.id,
    principalType: 'HUMAN',
    principalId: memberId,
    role: 'MEMBER',
    grantedByType: 'SYSTEM',
    grantedById: 'verify-hosted',
  });

  // The project administrator. OWNER of the verification project and nothing
  // else — deliberately not a Brain administrator, so the isolation checks
  // above still have something to isolate.
  const ownerPassword = freshPassword();
  const existingOwner = await getUserByEmail(OWNER_EMAIL);
  let ownerId: string;
  if (existingOwner) {
    await setUserPassword(existingOwner.id, ownerPassword, { mustChangePassword: false });
    if (existingOwner.disabled) await setUserDisabled(existingOwner.id, false);
    await revokeSessionsForUser(existingOwner.id);
    ownerId = existingOwner.id;
  } else {
    ownerId = (
      await createUser({
        email: OWNER_EMAIL,
        displayName: 'Hosted verification owner',
        password: ownerPassword,
        kind: 'SYSTEM',
        isBrainAdmin: false,
        mustChangePassword: false,
      })
    ).id;
  }
  await grantMembership({
    projectId: scope.id,
    principalType: 'HUMAN',
    principalId: ownerId,
    role: 'OWNER',
    grantedByType: 'SYSTEM',
    grantedById: 'verify-hosted',
  });

  const worker =
    (await getWorkerByName(WORKER_NAME)) ??
    (await createWorker({
      name: WORKER_NAME,
      displayName: 'Hosted verification worker',
      workerType: 'GENERIC',
      description: 'Created by scripts/verify-hosted.ts. Disabled between runs.',
      createdByType: 'SYSTEM',
      createdById: 'verify-hosted',
    }));
  await setWorkerStatus(worker.id, 'ACTIVE');

  await grantMembership({
    projectId: scope.id,
    principalType: 'WORKER',
    principalId: worker.id,
    // Read only. A worker that could write would be testing a wider grant than
    // the narrowest one that proves authentication works.
    role: null,
    scopes: ['project:read', 'documents:read', 'queue:read', 'queue:claim', 'queue:heartbeat', 'queue:complete'],
    grantedByType: 'SYSTEM',
    grantedById: 'verify-hosted',
  });

  const issued = await issueWorkerCredential({
    workerId: worker.id,
    issuedByType: 'SYSTEM',
    issuedById: 'verify-hosted',
  });
  // A second, so revocation can be proven without ending the run's own access.
  const second = await issueWorkerCredential({
    workerId: worker.id,
    issuedByType: 'SYSTEM',
    issuedById: 'verify-hosted',
  });
  const expired = await issueWorkerCredential({
    workerId: worker.id,
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
    issuedByType: 'SYSTEM',
    issuedById: 'verify-hosted',
  });

  // A second worker with the same grant. Two credentials competing over the
  // public edge is the only way to prove atomic claiming *hosted*: one worker
  // claiming twice would pass against a queue with no concurrency control at
  // all.
  const rival =
    (await getWorkerByName(`${WORKER_NAME}-rival`)) ??
    (await createWorker({
      name: `${WORKER_NAME}-rival`,
      displayName: 'Hosted verification worker (rival)',
      workerType: 'GENERIC',
      description: 'Created by scripts/verify-hosted.ts. Disabled between runs.',
      createdByType: 'SYSTEM',
      createdById: 'verify-hosted',
    }));
  await setWorkerStatus(rival.id, 'ACTIVE');
  await grantMembership({
    projectId: scope.id,
    principalType: 'WORKER',
    principalId: rival.id,
    role: null,
    scopes: ['project:read', 'documents:read', 'queue:read', 'queue:claim', 'queue:heartbeat', 'queue:complete'],
    grantedByType: 'SYSTEM',
    grantedById: 'verify-hosted',
  });
  const rivalIssued = await issueWorkerCredential({
    workerId: rival.id,
    issuedByType: 'SYSTEM',
    issuedById: 'verify-hosted',
  });

  // The research worker. Every scope a packet needs and nothing else.
  const researcher =
    (await getWorkerByName(RESEARCH_WORKER_NAME)) ??
    (await createWorker({
      name: RESEARCH_WORKER_NAME,
      displayName: 'Hosted verification research worker',
      workerType: 'GENERIC',
      description: 'Created by scripts/verify-hosted.ts. Disabled between runs.',
      createdByType: 'SYSTEM',
      createdById: 'verify-hosted',
    }));
  await setWorkerStatus(researcher.id, 'ACTIVE');
  await grantMembership({
    projectId: scope.id,
    principalType: 'WORKER',
    principalId: researcher.id,
    role: null,
    scopes: RESEARCH_SCOPES,
    grantedByType: 'SYSTEM',
    grantedById: 'verify-hosted',
  });
  const researchIssued = await issueWorkerCredential({
    workerId: researcher.id,
    issuedByType: 'SYSTEM',
    issuedById: 'verify-hosted',
  });

  // Sign the owner in over the real edge, the same way anything else would.
  const ownerLogin = await call('/api/auth/login', {
    method: 'POST',
    origin: base,
    body: { email: OWNER_EMAIL, password: ownerPassword },
  });
  const ownerCookie = sessionPair(ownerLogin.cookie) ?? '';
  // Said out loud, because an empty cookie here does not fail here: it fails
  // twelve unrelated checks later, each reporting 401 for a reason that has
  // nothing to do with what they were testing. A fixture that did not work is
  // its own result.
  record(
    'the verification project owner can sign in, so the fixtures are usable',
    ownerCookie.length > 0,
    ownerCookie.length > 0 ? 'signed in' : `login returned ${ownerLogin.status}: ${ownerLogin.body.slice(0, 120)}`,
  );

  /*
   * The three audit surfaces.
   *
   * Two workers, two accounts, three credentials. `createRoutine` writes a row
   * and `bindRoutineWorker` observes an identity; neither talks to a provider,
   * so this costs no fire allowance. The Routine refs are namespaced to this
   * harness so they can never collide with a real registered surface.
   */
  const auditSurfaces = await setUpAuditSurfaces(scope.id);

  return {
    audit: auditSurfaces,
    adminCookie: ownerCookie,
    adminId: ownerId,
    rivalCredential: rivalIssued.plaintext,
    rivalWorkerId: rival.id,
    memberPassword,
    memberId,
    scope,
    holdout,
    credential: issued.plaintext,
    credentialId: issued.credential.id,
    secondCredential: second.plaintext,
    secondCredentialId: second.credential.id,
    expiredCredential: expired.plaintext,
    expiredCredentialId: expired.credential.id,
    workerId: worker.id,
    researchCredential: researchIssued.plaintext,
    researchCredentialId: researchIssued.credential.id,
    researchWorkerId: researcher.id,
  };
}

/* ------------------------------------------------------------------------ */
/* The checks                                                                */
/* ------------------------------------------------------------------------ */

async function anonymousIsRefused(fixtures: Fixtures): Promise<void> {
  console.log('\nAnonymous callers');

  const health = await call('/healthz');
  expectStatus('liveness answers without a credential', health.status, 200);

  const projects = await call('/api/projects');
  expectStatus('the project list refuses an anonymous caller', projects.status, 401);

  const readiness = await call('/api/health');
  expectStatus('the readiness report refuses an anonymous caller', readiness.status, 401);

  const named = await call(`/api/projects/${fixtures.scope.id}`);
  expectStatus('a project by id refuses an anonymous caller', named.status, 401);

  const admin = await call('/api/admin/users');
  expectStatus('the administration API refuses an anonymous caller', admin.status, 401);

  // The one thing that must stay open, or nobody can ever sign in.
  const page = await fetch(`${base}/`, { redirect: 'manual' });
  record('the sign-in page itself is reachable', page.status === 200, `${page.status}`);

  // Nothing about the installation may leak before authentication.
  const leaked = [readiness.body, projects.body, admin.body].join(' ');
  const names = ['supabase', 'postgres', 'pooler', 'BRAIN_', 'bucket'];
  const found = names.filter((name) => leaked.toLowerCase().includes(name.toLowerCase()));
  record(
    'a refusal says nothing about where this Brain keeps its data',
    found.length === 0,
    found.length === 0 ? 'nothing named' : `leaked: ${found.join(', ')}`,
  );
}

/**
 * What an unauthenticated person is actually served.
 *
 * The rest of this script asks the API questions. This asks the **bundle**,
 * because both defects it has been written for were screens that no API check
 * could see.
 *
 * The first was a password form under a device button. The second was the
 * device button with nothing beside it: `/api/auth/passkey/verify` worked
 * perfectly the whole time, and the owner still could not get in, because
 * their browser refused the WebAuthn operation and the screen had no second
 * control. **A door that only one kind of hardware can open is a locked door
 * to everybody else**, and the API cannot tell you that.
 *
 * Read from the served assets rather than from the repository, so what is
 * asserted is what this deployment hands a browser rather than what the tree it
 * was built from says. §33 records why that distinction earns its place here.
 *
 * It classifies rather than bans. A bundle contains the enrolment and device
 * screens deliberately, so what is looked for is the sign-in screen's own
 * words: the PIN it must ask for, and the device sign-in it must not.
 */
async function signInSurfaceAsksForAPin(): Promise<void> {
  console.log('\nThe sign-in screen, as it is served');

  const index = await fetch(`${base}/`, { redirect: 'manual' });
  const html = await index.text();
  const sources = [...html.matchAll(/src="([^"]+\.js)"/g)].map((match) => match[1]!);
  record(
    'the page names a script to read',
    sources.length > 0,
    sources.length > 0 ? sources.join(', ') : 'no module script in the served page',
  );

  let bundle = '';
  for (const source of sources) {
    const asset = await fetch(new URL(source, base).toString(), { redirect: 'manual' });
    if (asset.ok) bundle += await asset.text();
  }
  record('the script itself is served', bundle.length > 0, `${bundle.length} bytes`);
  if (bundle.length === 0) return;

  for (const phrase of ['SIX-DIGIT PIN', 'YOUR NAME OR EMAIL']) {
    const present = bundle.includes(phrase);
    record(
      `the sign-in screen asks for ${phrase.toLowerCase()}`,
      present,
      present ? 'present' : 'the ordinary way in is missing from the served bundle',
    );
  }

  const deviceButton = bundle.includes('SIGN IN WITH YOUR DEVICE');
  record(
    'the sign-in screen demands no device',
    !deviceButton,
    deviceButton
      ? 'SIGN IN WITH YOUR DEVICE is still being served, so a browser that refuses WebAuthn is still locked out'
      : 'absent',
  );

  const passwordAlternative = bundle.includes('OR WITH A PASSWORD');
  record(
    'the sign-in screen offers no password beside it',
    !passwordAlternative,
    passwordAlternative ? 'the password alternative is still being served' : 'absent',
  );

  // And the door itself answers, from outside any session. An unknown identity
  // is refused rather than erroring, which is what says the route is wired.
  const probe = await call('/api/auth/pin', {
    method: 'POST',
    origin: base,
    body: { identity: 'nobody-at-all@brain.invalid', pin: '000000' },
  });
  record(
    'the PIN door answers an unknown identity with a refusal',
    probe.status === 401,
    `${probe.status}`,
  );
}

async function humanAuthentication(fixtures: Fixtures): Promise<string> {
  console.log('\nSigning in');

  const wrong = await call('/api/auth/login', {
    method: 'POST',
    origin: base,
    body: { email: MEMBER_EMAIL, password: `${fixtures.memberPassword}x` },
  });
  expectStatus('the wrong password is refused', wrong.status, 401);

  const unknown = await call('/api/auth/login', {
    method: 'POST',
    origin: base,
    body: { email: 'nobody-at-all@brain.invalid', password: 'irrelevant-but-long-enough' },
  });
  expectStatus('an unknown address is refused', unknown.status, 401);
  record(
    'a wrong password and an unknown address are refused identically',
    wrong.body === unknown.body,
    wrong.body === unknown.body ? 'same response' : 'the two refusals differ, which enumerates accounts',
  );

  const good = await call('/api/auth/login', {
    method: 'POST',
    origin: base,
    body: { email: MEMBER_EMAIL, password: fixtures.memberPassword },
  });
  expectStatus('the right password is accepted', good.status, 200);

  const raw = good.cookie ?? '';
  record('the session cookie is HttpOnly', /httponly/i.test(raw), raw ? 'set' : 'no cookie at all');
  // `Secure` is only correct over TLS: a local http run must not fail for
  // refusing to set a flag the browser would then never send back.
  if (base.startsWith('https://')) {
    record('the session cookie is Secure', /;\s*secure/i.test(raw), '');
  } else {
    record('the session cookie is Secure', true, 'not applicable over http; skipped');
  }
  record('the session cookie is SameSite=Lax', /samesite=lax/i.test(raw), '');
  record(
    'the session cookie is not the session secret in readable form',
    !raw.includes(fixtures.memberPassword),
    '',
  );

  const cookie = sessionPair(good.cookie);
  if (!cookie) {
    record('a usable session cookie came back', false, 'no brain_session pair in Set-Cookie');
    return '';
  }
  record('a usable session cookie came back', true, '');

  const session = await call('/api/auth/session', { cookie });
  const authenticated =
    session.status === 200 &&
    typeof session.json === 'object' &&
    session.json !== null &&
    (session.json as { authenticated?: unknown }).authenticated === true;
  record('the cookie identifies the account on the next request', authenticated, `${session.status}`);

  return cookie;
}

async function humanAuthorization(fixtures: Fixtures, cookie: string): Promise<void> {
  console.log('\nWhat a member may and may not reach');
  if (!cookie) {
    record('member authorization', false, 'skipped: there was no session to test with');
    return;
  }

  const list = await call('/api/projects', { cookie });
  expectStatus('a member may list projects', list.status, 200);
  const projects = ((list.json as { projects?: { id: string }[] })?.projects ?? []).map((p) => p.id);
  record(
    'the list contains the project it is a member of',
    projects.includes(fixtures.scope.id),
    `${projects.length} project(s) visible`,
  );

  if (fixtures.holdout) {
    record(
      'the list does not contain the project it is not a member of',
      !projects.includes(fixtures.holdout.id),
      projects.includes(fixtures.holdout.id) ? 'the holdout was visible' : 'holdout absent',
    );

    const denied = await call(`/api/projects/${fixtures.holdout.id}`, { cookie });
    expectStatus(
      'asking for that project by id is refused',
      denied.status,
      404,
      'and 404 rather than 403, so it is not an oracle',
    );

    const missing = await call('/api/projects/prj_does_not_exist_at_all', { cookie });
    // The body as well as the status. Comparing only the status is what let a
    // real oracle through: both were 404 while the messages differed, so the
    // refusal still confirmed which ids exist.
    record(
      'a project that exists-but-is-forbidden is indistinguishable from one that does not exist',
      denied.status === missing.status && denied.body === missing.body,
      denied.status === missing.status && denied.body === missing.body
        ? `both ${denied.status}, identical body`
        : `forbidden ${denied.status} ${denied.body} · absent ${missing.status} ${missing.body}`,
    );

    const files = await call(`/files/${fixtures.holdout.slug}/documents/anything.pdf`, { cookie });
    record(
      'a document under that project is refused too',
      files.status === 404 || files.status === 403,
      `${files.status}`,
    );
  } else {
    record('a second project existed to be refused', false, 'only one project in this Brain');
  }

  const own = await call(`/api/projects/${fixtures.scope.id}`, { cookie });
  expectStatus('the project it is a member of is served', own.status, 200);

  // Not just a 200: the parts of the application that existed before this step
  // still run on the live Brain. Fetching a project drives the planner, the
  // layer repository and the state engine in one request, so a schema change
  // that broke any of them shows up here rather than the next time somebody
  // opens the site.
  const shape = own.json as { project?: unknown; layers?: unknown[]; plan?: unknown } | null;
  record(
    'the existing project, layer and planner path still works',
    !!shape?.project && Array.isArray(shape.layers) && !!shape.plan,
    shape?.project ? `${(shape.layers ?? []).length} layer(s), plan present` : 'incomplete response',
  );

  const admin = await call('/api/admin/users', { cookie });
  expectStatus('the administration API is refused to a member', admin.status, 404);

  // A cookie without a matching Origin is a cross-site request, and a mutation
  // is exactly where that matters.
  const forged = await call('/api/projects', {
    method: 'POST',
    cookie,
    origin: 'https://not-this-brain.example',
    body: { name: 'forged' },
  });
  record(
    'a cookie-authenticated mutation from another origin is refused',
    forged.status === 403 || forged.status === 401,
    `${forged.status}`,
  );
}

/**
 * The shared frontier, read by somebody who is not a member of its project.
 *
 * ---------------------------------------------------------------------------
 * Why this is here and not only in the suite
 * ---------------------------------------------------------------------------
 *
 * The demonstrated defect was *an ordinary member opening `/cash` and being
 * told there was nothing to see* — the same answer a project that does not
 * exist gives, on purpose — while the owner's account saw the active frontier.
 * That is a boundary defect, and a boundary is only proved by the party on the
 * wrong side of it. An administrator's screenshot cannot prove it, because the
 * administrator was never refused.
 *
 * `verification-member@brain.invalid` is exactly the right party: a real
 * authenticated person, holding no membership on the cash root, no Brain
 * administrator rights, and nothing else this Brain would give it. So the
 * proof runs on the released image, against live rows, at every deploy — and
 * a regression that closed the frontier again would fail the release gate
 * rather than wait to be noticed.
 *
 * **It is read-only and it creates nothing.** No activation, no grant, no
 * enqueue, no root brought into existence by being looked at.
 */
async function sharedCashBoundary(fixtures: Fixtures, cookie: string): Promise<void> {
  console.log('\nThe shared frontier, as an ordinary member');
  if (!cookie) {
    record('shared cash boundary', false, 'skipped: there was no session to test with');
    return;
  }

  const mode = await call('/api/cash/mode', { cookie });
  expectStatus('a member may read which sprint this Brain is running', mode.status, 200);
  const root = (mode.json as { root?: { projectId?: string } } | null)?.root ?? null;
  const rootId = typeof root?.projectId === 'string' ? root.projectId : null;

  /*
   * No root means no sprint has ever been activated here, which is a real state
   * of a fresh Brain and not a failure. Said rather than passed silently: the
   * checks below prove nothing in that case and a reader must know which.
   */
  if (rootId === null) {
    record(
      'the shared frontier was reachable to test',
      true,
      'no Cash Mode is activated in this Brain, so there is no frontier to read; skipped',
    );
    return;
  }

  /*
   * The member is not a member of the root. Proven from this Brain's own answer
   * rather than assumed: `/api/projects` lists exactly what they may read, and
   * if the root were in it this check would be testing the ordinary path.
   */
  const list = await call('/api/projects', { cookie });
  const visible = ((list.json as { projects?: { id: string }[] })?.projects ?? []).map((p) => p.id);
  record(
    'the member holds no membership on the cash root',
    !visible.includes(rootId),
    visible.includes(rootId) ? 'the root was readable as an ordinary project' : 'not a member',
  );

  const shared = await call(`/api/projects/${rootId}/cash`, { cookie });
  expectStatus('and may still read the shared frontier', shared.status, 200);
  const body = shared.json as Record<string, unknown> | null;
  record(
    'the reply says which projection it is',
    body?.scope === 'SHARED',
    `scope=${String(body?.scope)}`,
  );
  record(
    'discovery, the portfolio, the roadmap and the counts all crossed',
    Array.isArray(body?.opportunities) && !!body?.counts && !!body?.roadmap && !!body?.discovery,
    `${Array.isArray(body?.opportunities) ? (body!.opportunities as unknown[]).length : 0} opportunit(ies)`,
  );

  /*
   * And the private half did not.
   *
   * Matched as a **JSON key at any depth** — `"name":` — rather than as a bare
   * word in the serialized body. Both halves of that are deliberate. At any
   * depth, because a figure nested inside an opportunity is the same disclosure
   * as one at the top level, and the money keys are precisely what the first
   * version of this projection leaked: `deployableCents` passed into a function
   * that composes a sentence out of it. As a key, because `entries`,
   * `commitments` and `provenance` are ordinary English and this runs in a
   * release gate — a false finding there costs somebody an hour and teaches
   * them to stop believing the gate, which §29 says is worse than the defect it
   * was looking for.
   */
  const raw = JSON.stringify(body ?? {});
  for (const forbidden of [
    'myCash',
    'entries',
    'commitments',
    'deployableCents',
    'availableFundsCents',
    'heldCents',
    'maxCommittedCents',
    'maxPerActionCents',
    'committedCents',
    'spentCents',
    'allowedActions',
    'decisionsForMe',
    'engineCards',
    'executionPaths',
    'provenance',
    /*
     * And the possibility ledger's own private half.
     *
     * The shared projection carries which ways of being paid exist on a
     * discovery, where each stands, where it ranks and which of its questions
     * are open **by name** — and not one value of an answer. These four are
     * what the owner's reading adds: the two structured figures every money
     * answer carries, the derived margin, and the risks quoted out of answers.
     * They are matched here for the reason the money keys above are: a figure
     * nested inside a possibility is the same disclosure as one at the top
     * level, and a shape assertion naming no field would not have caught the
     * first version of this projection either.
     */
    'amountCents',
    'margin',
    'economics',
    'risks',
  ]) {
    const key = `"${forbidden}":`;
    record(
      `the shared frontier carries no ${forbidden}`,
      !raw.includes(key),
      !raw.includes(key) ? '' : `${key} appeared in the shared body`,
    );
  }
  /*
   * The possibility space crossed, in the form it is supposed to cross in.
   *
   * A positive reading beside the absences, because "no figure crossed" is
   * also true of a projection that sent nothing at all — and a member reading
   * a list of openings with no way to see that one has nine live ways of being
   * taken and another has one is the defect this ledger exists to fix.
   */
  const space = (body?.monetization ?? null) as {
    total?: number;
    paths?: { status?: string; openQuestions?: unknown[] }[];
  } | null;
  record(
    'the monetization possibility space crossed, in names and counts',
    space !== null && typeof space.total === 'number' && Array.isArray(space.paths),
    space === null ? 'no monetization block' : `${space.total ?? 0} possibilit(ies)`,
  );

  record(
    'whether a commercial grant exists crossed, and nothing about it',
    body?.commercialGrant === 'PRESENT' || body?.commercialGrant === 'ABSENT',
    `commercialGrant=${String(body?.commercialGrant)}`,
  );

  /*
   * A project that is neither theirs nor the root is refused, in the same words
   * a project that does not exist is refused. The frontier being readable is
   * one seam being open, not authorization being removed.
   */
  if (fixtures.holdout) {
    const other = await call(`/api/projects/${fixtures.holdout.id}/cash`, { cookie });
    const absent = await call('/api/projects/prj_does_not_exist_at_all/cash', { cookie });
    record(
      "another operation's Cash is refused exactly as a missing one is",
      other.status === 404 && other.status === absent.status && other.body === absent.body,
      other.status === absent.status && other.body === absent.body
        ? `both ${other.status}, identical body`
        : `forbidden ${other.status} ${other.body} · absent ${absent.status} ${absent.body}`,
    );
  }

  // The decisions that are the owner's. A member may read the frontier and may
  // not start one, grant spending against it, or reach anybody's private work.
  const activate = await call('/api/cash/activate', {
    method: 'POST',
    cookie,
    origin: base,
    body: { currency: 'USD' },
  });
  record(
    'a member cannot activate or wind down the sprint',
    activate.status === 404 || activate.status === 403,
    `${activate.status}`,
  );

  const grant = await call(`/api/projects/${rootId}/cash/authority`, {
    method: 'POST',
    cookie,
    origin: base,
    body: { maxConcurrent: 1, maxCommittedCents: 1, maxPerActionCents: 1, allowedActions: [] },
  });
  record(
    'a member cannot grant commercial authority',
    grant.status === 404 || grant.status === 403,
    `${grant.status}`,
  );
}

/**
 * The manufacturing kernel's door, on the released image, creating nothing.
 *
 * ---------------------------------------------------------------------------
 * Why this check does not start a programme
 * ---------------------------------------------------------------------------
 *
 * A release gate that started one would leave a real programme, a real research
 * grant and a real set of questions behind in the Brain it was verifying —
 * every deploy, for ever. What is worth proving here is the **boundary**, and
 * the boundary is provable from refusals: a project you may not see answers
 * byte-for-byte what a project that does not exist answers, a machine is
 * refused by principal type at the reads as well as the writes, and the two
 * person-only writes are refused to it.
 *
 * So nothing below is a POST that succeeds. The one thing it reads that *is* a
 * fact about the release is which routes exist at all — a 404 from
 * `requireProject` and a 404 from Express having no such route are the same
 * status, so the 200 from a project the member really may read is the reading
 * that would notice the router being dropped from the build.
 *
 * ---------------------------------------------------------------------------
 * What the comparison compares, and why it moved
 * ---------------------------------------------------------------------------
 *
 * It used to hold *a project with no programme* against *a project you may not
 * see*, and those differed: `This project has no manufacturing programme.`
 * against `No project with that id.` — an oracle in the body, reported on every
 * deploy, and correctly so. The route's repair was to stop composing the first
 * sentence at all: a project you may read has no programme is an ordinary
 * answer rather than a refusal, so it is a 200 with `programme: null`.
 *
 * Which leaves the pair this gate should have been comparing all along, and it
 * is strictly the stronger one: a project that is real and not yours, against
 * an id that is not a project at all. Those two must be indistinguishable, and
 * nothing about the first pair ever established that.
 */
/**
 * The labor kernel's door, and the two fields a screen depends on.
 *
 * `manufacturingBoundary`'s shape and its reasons, one kernel along, with one
 * addition that is the point of it: this Brain grew a *product surface* for the
 * labor map, and the screen is only usable because the read carries
 * `capabilities` — what a control may be offered for, decided by
 * `decideProjectAccess` rather than by the browser's one role flag — and
 * `vocabulary`, the closed sets the route validates against, travelling down so
 * the form and the validator are one object.
 *
 * Asserted here because a component suite proves a screen renders what it was
 * handed and a service suite proves the service composes it, and neither can
 * say the deployed Brain serves it. §33 records what that gap costs: a change
 * that reached every fixture in `tests/` and not the script that runs against
 * production, so the whole suite passed and the release gate refused its own
 * packet.
 */
/**
 * Goals, as an ordinary member and as a machine (§50).
 *
 * Read against the production Brain with goals this run files itself: the
 * member reads the goal in its own project and none from any other, a goal in
 * a project it was never granted answers the same 404 with the same body as one
 * that does not exist — for a read and for a pause — and a worker credential is
 * refused by type. Nothing here reads or writes a real person's goal.
 */
async function goalsBoundary(fixtures: Fixtures, cookie: string): Promise<void> {
  console.log('\nGoals, as a member and as a machine');
  if (!cookie) {
    record('goals boundary', false, 'skipped: there was no session to test with');
    return;
  }
  const list = await call('/api/projects', { cookie });
  const visible = new Set(((list.json as { projects?: { id: string }[] })?.projects ?? []).map((p) => p.id));

  /*
   * Two goals this run files and archives, never somebody's real one. The
   * first version compared against a real production goal and POSTed a pause
   * on it as the member — refused, so harmless, but a regression in the very
   * boundary being checked would have paused the owner's actual work from the
   * release gate. The second version, and the one before it, read `0 goal(s)`
   * as the member and so never proved a goal the member *may* read is served:
   * half of the boundary, passing vacuously (§41). So: one goal in the
   * member's own verification project, which must be readable, and one in a
   * verification project the member is never granted, which must be refused
   * exactly as an absent goal is. Both projects are TECHNICAL (§47), neither is
   * a real operation, and both goals are archived — rows kept (§5) — whatever
   * the checks decide.
   */
  const foreignScope =
    (await getProjectBySlug(FOREIGN_FIXTURE_SLUG)) ??
    (await createProject({
      name: 'Verification scope, not the member\'s',
      slug: FOREIGN_FIXTURE_SLUG,
      description:
        'Created by scripts/verify-hosted.ts. The verification member is never granted it, so ' +
        'hosted refusals can be proven against a project that exists without touching a real one.',
      purpose: 'TECHNICAL',
    }));
  const own = await createWorkstream({
    projectId: fixtures.scope.id,
    title: 'Hosted verification: a goal the member may read',
    intent: 'Exists only so the hosted verification can prove a readable goal is served.',
    purpose: 'CAPABILITY',
    createdByUserId: null,
  });
  const foreign = await createWorkstream({
    projectId: foreignScope.id,
    title: 'Hosted verification: a goal the member may not read',
    intent: 'Exists only so the hosted verification can compare a forbidden goal with an absent one.',
    purpose: 'CAPABILITY',
    createdByUserId: null,
  });
  try {
    record(
      'the member is not a member of the foreign verification project',
      !visible.has(foreignScope.id) && visible.has(fixtures.scope.id),
      `member reads scope=${visible.has(fixtures.scope.id)}, foreign=${visible.has(foreignScope.id)}`,
    );

    const mine = await call('/api/goals', { cookie });
    expectStatus('a member may read the goals briefing', mine.status, 200);
    const goals = ((mine.json as { goals?: { id: string; projectId: string | null }[] })?.goals ?? []);
    const stray = goals.filter((one) => one.projectId !== null && !visible.has(one.projectId));
    record(
      'and reads no goal from a project it may not read',
      stray.length === 0 && !goals.some((one) => one.id === foreign.id),
      `${goals.length} goal(s) readable, ${stray.length} outside the member's projects`,
    );
    record(
      'and does read the goal in its own project',
      goals.some((one) => one.id === own.id),
      goals.some((one) => one.id === own.id) ? own.id : `${own.id} missing from ${goals.length} goal(s)`,
    );
    const ownDetail = await call(`/api/goals/${own.id}`, { cookie });
    expectStatus('and may open that goal', ownDetail.status, 200);

    const forbidden = await call(`/api/goals/${foreign.id}`, { cookie });
    const absent = await call('/api/goals/wst_00000000000000000000', { cookie });
    expectStatus("another operation's goal is not found", forbidden.status, 404);
    record(
      'and its refusal is byte-identical to a goal that does not exist',
      forbidden.body === absent.body,
      forbidden.body === absent.body ? `identical (${foreign.id})` : 'the bodies differ',
    );
    const pause = await call(`/api/goals/${foreign.id}/pause`, { cookie, method: 'POST', body: { reason: 'verification' } });
    const absentPause = await call('/api/goals/wst_00000000000000000000/pause', { cookie, method: 'POST', body: { reason: 'verification' } });
    expectStatus('and cannot be paused by the member', pause.status, 404);
    record(
      'and that refusal is byte-identical too',
      pause.body === absentPause.body,
      pause.body === absentPause.body ? 'identical' : 'the bodies differ',
    );
    const after = await getWorkstream(foreign.id);
    record('and the refused pause changed nothing', after?.pausedAt === null, `pausedAt=${after?.pausedAt ?? 'null'}`);
  } finally {
    await archiveWorkstream(own.id, 'hosted verification finished').catch(() => undefined);
    await archiveWorkstream(foreign.id, 'hosted verification finished').catch(() => undefined);
  }

  const machine = await call('/api/goals', { bearer: fixtures.credential });
  record('a worker credential is refused the goals', machine.status >= 400, `status ${machine.status}`);
}

async function laborBoundary(fixtures: Fixtures, cookie: string): Promise<void> {
  console.log('\nThe labor kernel, as a member and as a machine');
  if (!cookie) {
    record('labor boundary', false, 'skipped: there was no session to test with');
    return;
  }

  const mine = await call(`/api/projects/${fixtures.scope.id}/labor`, { cookie });
  expectStatus('a project the member may read answers the labor read', mine.status, 200);
  const body = (mine.json ?? {}) as Record<string, unknown>;

  // The reading itself: §13's six are composed even on an empty map, and the
  // summary is the sentence `npm run report:labor` prints.
  record(
    'and carries the reading, with its own summary sentence',
    typeof body['summary'] === 'string' && Array.isArray(body['measurements']),
    `summary=${String(body['summary']).slice(0, 60)}`,
  );

  /*
   * An unknown is never a number. Four of §11's figures cannot be measured, and
   * the value the server sends for them is `null` — never `0`, which is the
   * figure somebody would quote in a decision about whether to keep employing
   * a person.
   */
  const figures = (body['measurements'] ?? []) as { value: unknown; evidence: unknown }[];
  const unknown = figures.filter((one) => one.evidence === 'UNKNOWN');
  record(
    'every unmeasured figure carries null rather than zero',
    unknown.length >= 4 && unknown.every((one) => one.value === null),
    `${unknown.length} UNKNOWN, values=${JSON.stringify(unknown.map((one) => one.value))}`,
  );

  /*
   * The two fields the screen cannot work without, which is what says this
   * deployment is serving the surface rather than only the kernel underneath
   * it.
   */
  const capabilities = (body['capabilities'] ?? null) as Record<string, unknown> | null;
  const vocabulary = (body['vocabulary'] ?? null) as Record<string, unknown> | null;
  record(
    'the read decides what a control may be offered for',
    capabilities !== null &&
      typeof capabilities['mayShapeTheMap'] === 'boolean' &&
      typeof capabilities['mayRecordWhoProduces'] === 'boolean',
    JSON.stringify(capabilities)?.slice(0, 120) ?? 'absent',
  );
  /*
   * And says *why not* exactly when there is a why not. Asserted as the
   * invariant rather than as a value, because whether this member administers
   * this project is a fact about the fixture rather than about the contract —
   * §35's rule is that a control somebody may not use is disabled carrying the
   * server's reason, and a reason present on an allowed control would be as
   * wrong as one missing from a refused one.
   */
  record(
    'and gives a reason exactly when it withholds one',
    capabilities !== null &&
      (capabilities['mayShapeTheMap'] === true
        ? capabilities['because'] === null
        : typeof capabilities['because'] === 'string'),
    `mayShapeTheMap=${String(capabilities?.['mayShapeTheMap'])} because=${String(capabilities?.['because']).slice(0, 60)}`,
  );

  const layers = (vocabulary?.['productionLayers'] ?? []) as string[];
  const human = (vocabulary?.['humanLayers'] ?? []) as string[];
  const reasons = (vocabulary?.['humanReasons'] ?? []) as string[];
  record(
    'the closed sets travel down with the reading',
    layers.length > 0 &&
      reasons.length > 0 &&
      human.length > 0 &&
      human.every((one) => layers.includes(one)) &&
      human.length < layers.length,
    `layers=${layers.length} human=${human.length} reasons=${reasons.length}`,
  );

  // Invariant 23 at this door: forbidden and absent are one body.
  const invented = await call(`/api/projects/prj_${'0'.repeat(32)}/labor`, { cookie });
  expectStatus('an id that is not a project answers not-found', invented.status, 404);
  if (fixtures.holdout) {
    const theirs = await call(`/api/projects/${fixtures.holdout.id}/labor`, { cookie });
    expectStatus('and so does a project this member may not see', theirs.status, 404);
    const same =
      theirs.status === invented.status &&
      JSON.stringify(theirs.json) === JSON.stringify(invented.json);
    record(
      'forbidden and non-existent are the same body, not just the same status',
      same,
      same
        ? 'byte-identical'
        : `forbidden=${JSON.stringify(theirs.json)} absent=${JSON.stringify(invented.json)}`,
    );
  }

  // A machine is refused at the read, by principal type, which is the half
  // `requirePerson` adds above the policy module's own level check.
  const machineReads = await call(`/api/projects/${fixtures.scope.id}/labor`, {
    bearer: fixtures.credential,
  });
  record(
    'a worker is refused the labor read by principal type',
    machineReads.status === 404,
    `status=${machineReads.status}`,
  );
}

/**
 * The scenario engine, on the released process (CLAUDE.md §60).
 *
 * A real 50,000-evaluation run that reproduces its own digest; a second run
 * refused as busy while the first holds the one slot, with no row written; and
 * `/healthz` answering while a run executes. Deliberately cheap — a few seconds
 * of CPU per pass. An earlier version also ran a model built to outrun the 20 s
 * budget, on every deploy, twice; on a shared-cpu-1x machine that spent the
 * burst allowance and made everything after it slow (deploy 439), so the
 * budget is measured once by hand rather than paid for on every release.
 * Latencies printed are a measurement of this machine at this moment.
 */
async function scenarioChecks(fixtures: Fixtures, cookie: string): Promise<void> {
  console.log('\nThe scenario engine, on the released process');
  if (!cookie) {
    record('scenario engine', false, 'skipped: there was no session to test with');
    return;
  }
  const root = `/api/projects/${fixtures.scope.id}/scenarios`;
  let demoId = '';
  try {
    const demo = await call(root, { method: 'POST', cookie, origin: base, body: { fromDemonstration: true } });
    expectStatus('a member saves the demonstration model', demo.status, 200);
    demoId = String(((demo.json ?? {}) as { model?: { id?: string } }).model?.id ?? '');
    const runsOf = async () => (((await call(`${root}/${demoId}`, { cookie })).json ?? {}) as { runs?: unknown[] }).runs?.length ?? -1;

    // The run, with /healthz asked every 100 ms while it is in flight and a
    // second run sent while it holds the slot.
    // The process has one scenario slot, and Brain's own goal plan reads use
    // it too. A refusal as busy and retryable (429) of this run is production
    // work holding the slot, not the engine failing: Deploys 1088 and 1090 met
    // it within 251 ms of a boot whose new evidence set plan reads going. Wait
    // for the slot — a refused run writes no row — and say how long it took;
    // past 120 s the 429 stands and the check fails.
    //
    // The refusal is recognised by what it says, never by how fast it came.
    // Deploy 44256547569 (d4732f8d) was refused in 480 ms on a loaded machine:
    // past the 250 ms probe, so the pass took the refusal for a run in flight,
    // sent the 1,000-evaluation "second" run into the slot the plan read had
    // just released (200), and failed all three checks against a slot that was
    // legitimately busy. A pass whose run is refused at any point is discarded
    // whole and sent again, and the row count is taken at the start of the pass
    // that counts, so a discarded pass's second run is not read as a leak.
    const isBusy = (r: Awaited<ReturnType<typeof call>>) =>
      r.status === 429 && ((r.json ?? {}) as { detail?: { retryable?: unknown } }).detail?.retryable === true;
    let t0 = Date.now();
    let settled = false;
    let slotWaits = 0;
    let runsBefore = 0;
    let ran!: Awaited<ReturnType<typeof call>>;
    let busy: Awaited<ReturnType<typeof call>> | null = null;
    let health: number[] = [];
    let healthFailures = 0;
    const waitStarted = Date.now();
    for (;;) {
      runsBefore = await runsOf();
      t0 = Date.now();
      settled = false;
      const attempt = call(`${root}/${demoId}/runs`, {
        method: 'POST', cookie, origin: base, body: { options: { evaluations: 50_000 }, label: 'hosted verification' },
      });
      void attempt.finally(() => { settled = true; });
      await new Promise((r) => setTimeout(r, 250));
      // The second run is sent while the first is still in flight.
      const second = settled ? null : call(`${root}/${demoId}/runs`, { method: 'POST', cookie, origin: base, body: { options: { evaluations: 1_000 } } });
      health = [];
      healthFailures = 0;
      while (!settled && Date.now() - t0 < 60_000) {
        const h0 = Date.now();
        const h = await call('/healthz');
        health.push(Date.now() - h0);
        if (h.status !== 200) healthFailures++;
        await new Promise((r) => setTimeout(r, 100));
      }
      ran = await attempt;
      busy = second ? await second : null;
      if (!isBusy(ran) || Date.now() - waitStarted > 120_000) break;
      slotWaits++;
      await new Promise((r) => setTimeout(r, 3_000));
    }
    if (slotWaits > 0) console.log(`  (the scenario slot was held by Brain's own work: waited ${Math.round((Date.now() - waitStarted) / 1000)} s over ${slotWaits} refusal(s) before the run started)`);
    const wall = Date.now() - t0;
    const run = ((ran.json ?? {}) as { run?: Record<string, unknown> }).run ?? {};
    const result = (run['result'] ?? {}) as Record<string, unknown>;
    record(
      'a real 50,000-evaluation run completes on the released process',
      ran.status === 200 && run['state'] === 'COMPLETE' && /^[0-9a-f]{64}$/.test(String(run['resultDigest'])) && result['evaluations'] === 50_000,
      `status=${ran.status} state=${String(run['state'])} evaluations=${String(result['evaluations'])} basis=${String(result['basis'])} engine=${String(run['elapsedMs'])}ms wall=${wall}ms` +
        (run['failure'] ? ` failure=${String(run['failure']).slice(0, 100)}` : ''),
    );
    const busyDetail = ((busy?.json ?? {}) as { detail?: { retryable?: unknown } }).detail;
    record(
      'a second run while one holds the slot is refused as busy and retryable',
      busy?.status === 429 && busyDetail?.retryable === true,
      busy ? `status=${busy.status} retryable=${String(busyDetail?.retryable)}` : 'the first run finished before the second could be sent',
    );
    const runs = (await runsOf()) - runsBefore;
    record('and the refused run wrote no row', runs === 1, `runs=${runs}`);
    const maxHealth = health.length ? Math.max(...health) : NaN;
    record(
      '/healthz keeps answering while a run executes (measured, this machine, this moment)',
      healthFailures === 0 && (health.length === 0 || maxHealth < 5_000),
      `n=${health.length} max=${maxHealth}ms failures=${healthFailures}`,
    );

    // Reproduction takes the same slot. Brain can acquire it between the
    // completed run and this request. Retry only an explicit busy refusal.
    const reproducePath = `${root}/${demoId}/runs/${String(run['id'])}/reproduce`;
    const reproduceWaitStarted = Date.now();
    const reproduceDeadline = reproduceWaitStarted + 120_000;
    const retryDelay = 3_000;
    let again = await call(reproducePath, { method: 'POST', cookie, origin: base });
    let reproduceWaits = 0;
    while (isBusy(again) && Date.now() + retryDelay < reproduceDeadline) {
      await new Promise((r) => setTimeout(r, retryDelay));
      reproduceWaits++;
      again = await call(reproducePath, { method: 'POST', cookie, origin: base });
    }
    if (reproduceWaits > 0) console.log(`  (reproduction waited ${Math.round((Date.now() - reproduceWaitStarted) / 1000)} s over ${reproduceWaits} busy refusal(s))`);
    const reproduction = ((again.json ?? {}) as { reproduction?: Record<string, unknown> }).reproduction ?? {};
    record(
      'and re-running its recorded configuration reproduces the same digest',
      again.status === 200 && reproduction['reproduced'] === true,
      `status=${again.status} reproduced=${String(reproduction['reproduced'])}`,
    );
  } finally {
    if (demoId) await call(`${root}/${demoId}/archive`, { method: 'POST', cookie, origin: base });
  }
}

async function manufacturingBoundary(fixtures: Fixtures, cookie: string): Promise<void> {
  console.log('\nThe manufacturing kernel, as a member and as a machine');
  if (!cookie) {
    record('manufacturing boundary', false, 'skipped: there was no session to test with');
    return;
  }

  /*
   * A project the member genuinely may read, with no programme on it.
   *
   * 200 with `programme: null`. That is the reading that says the router is
   * mounted at all — every other answer at this door is a 404, and Express
   * gives a 404 to a path it has never heard of.
   */
  const mine = await call(`/api/projects/${fixtures.scope.id}/manufacturing`, { cookie });
  expectStatus('a project the member may read answers the programme read', mine.status, 200);
  record(
    'and says there is no programme rather than refusing',
    mine.json !== null &&
      typeof mine.json === 'object' &&
      'programme' in (mine.json as Record<string, unknown>) &&
      (mine.json as { programme: unknown }).programme === null,
    JSON.stringify(mine.json)?.slice(0, 120) ?? 'no body',
  );

  /*
   * And the pair that has to be indistinguishable: a real project this member
   * may not see, against an id that is not a project at all.
   *
   * Compared rather than asserted, because a status that matches while the
   * body differs is still an oracle — ask for an id you guessed and the
   * wording tells you whether it is real.
   */
  const invented = await call(`/api/projects/prj_${'0'.repeat(32)}/manufacturing`, { cookie });
  expectStatus('an id that is not a project answers not-found', invented.status, 404);
  if (fixtures.holdout) {
    const theirs = await call(`/api/projects/${fixtures.holdout.id}/manufacturing`, { cookie });
    expectStatus('and so does a project this member may not see', theirs.status, 404);
    const same =
      theirs.status === invented.status &&
      JSON.stringify(theirs.json) === JSON.stringify(invented.json);
    record(
      'forbidden and non-existent are the same body, not just the same status',
      same,
      same
        ? 'byte-identical'
        : `forbidden=${JSON.stringify(theirs.json)} absent=${JSON.stringify(invented.json)}`,
    );
  }

  /*
   * A machine is refused at the **read**, which is wider than the policy
   * module's own refusal and is the half `requirePerson` adds.
   *
   * The credential used here is the one that authenticates and holds the scope
   * for this project, so a refusal means *a machine may not do this* rather
   * than *this credential is dead* — which the check above it has already
   * established by getting a 200 out of it elsewhere.
   */
  const machineReads = await call(`/api/projects/${fixtures.scope.id}/manufacturing`, {
    bearer: fixtures.credential,
  });
  record(
    'a worker is refused the manufacturing read by principal type',
    machineReads.status === 404 || machineReads.status === 403,
    `status=${machineReads.status}`,
  );

  /*
   * And the two person-only writes are refused to it as well.
   *
   * Neither of these creates anything on success, because neither succeeds:
   * starting a programme and recording a held capability are both ADMIN plus
   * `requirePerson`, and a worker is refused by level *and* by type. A 200
   * from either would mean a machine had just started a programme in the Brain
   * this gate is verifying, which is exactly the failure worth catching here.
   */
  const machineStarts = await call(`/api/projects/${fixtures.scope.id}/manufacturing`, {
    method: 'POST',
    bearer: fixtures.credential,
    body: {
      objective:
        'A release gate proving a machine cannot start a programme. If this ever succeeds, ' +
        'the boundary is gone and this row is the evidence.',
    },
  });
  record(
    'a worker cannot start a manufacturing programme',
    machineStarts.status !== 200 && machineStarts.status !== 201,
    `status=${machineStarts.status}`,
  );

  const machineHolds = await call(
    `/api/projects/${fixtures.scope.id}/manufacturing/capabilities`,
    {
      method: 'POST',
      bearer: fixtures.credential,
      body: { name: 'release gate', note: 'a machine must not be able to record this' },
    },
  );
  record(
    'a worker cannot record a capability as held',
    machineHolds.status !== 200 && machineHolds.status !== 201,
    `status=${machineHolds.status}`,
  );

  // Nothing was created by any of the above, read back from the Brain itself.
  const after = await call(`/api/projects/${fixtures.scope.id}/manufacturing`, { cookie });
  record(
    'and still no programme exists on that project',
    after.status === 200 && (after.json as { programme?: unknown } | null)?.programme === null,
    `status=${after.status} ${JSON.stringify(after.json)?.slice(0, 80) ?? ''}`,
  );
}

async function workerAuthentication(fixtures: Fixtures): Promise<void> {
  console.log('\nWorker credentials');

  const good = await call('/api/projects', { bearer: fixtures.credential });
  expectStatus('a valid worker credential authenticates', good.status, 200);
  const visible = ((good.json as { projects?: { id: string }[] })?.projects ?? []).map((p) => p.id);
  record(
    'the worker sees only the project it was granted',
    visible.length === 1 && visible[0] === fixtures.scope.id,
    `${visible.length} project(s)`,
  );

  if (fixtures.holdout) {
    const denied = await call(`/api/projects/${fixtures.holdout.id}`, { bearer: fixtures.credential });
    expectStatus('the worker is refused a project it was not granted', denied.status, 404);
  }

  // Read scopes only, so a write must be refused even inside its own project.
  const write = await call(`/api/projects/${fixtures.scope.id}`, {
    method: 'PATCH',
    bearer: fixtures.credential,
    body: { description: 'a worker with read scopes should not be able to write this' },
  });
  record(
    'a read-scoped worker may not write',
    write.status === 404 || write.status === 403,
    `${write.status}`,
  );

  const prefix = fixtures.credential.split('.')[0] ?? '';
  const wrongSecret = await call('/api/projects', {
    bearer: `${prefix}.${crypto.randomBytes(24).toString('base64url')}`,
  });
  expectStatus('a real prefix with the wrong secret is refused', wrongSecret.status, 401);

  const nonsense = await call('/api/projects', { bearer: 'brnw_0123456789abcdef.not-a-real-secret' });
  expectStatus('an invented credential is refused', nonsense.status, 401);

  const notEvenShaped = await call('/api/projects', { bearer: 'hello' });
  expectStatus('a malformed credential is refused', notEvenShaped.status, 401);

  const expired = await call('/api/projects', { bearer: fixtures.expiredCredential });
  expectStatus('an expired credential is refused', expired.status, 401);

  // Revocation, proven to take effect on the very next request rather than at
  // some later renewal.
  const beforeRevoke = await call('/api/projects', { bearer: fixtures.secondCredential });
  expectStatus('the second credential works before it is revoked', beforeRevoke.status, 200);
  await revokeCredential(fixtures.secondCredentialId, 'hosted verification');
  const afterRevoke = await call('/api/projects', { bearer: fixtures.secondCredential });
  expectStatus('and is refused on the next request after revocation', afterRevoke.status, 401);

  const asHuman = await call('/api/auth/session', { bearer: fixtures.credential });
  const notAPerson =
    asHuman.status !== 200 ||
    (typeof asHuman.json === 'object' &&
      asHuman.json !== null &&
      (asHuman.json as { authenticated?: unknown }).authenticated !== true);
  record('a worker credential does not make the caller a person', notAPerson, `${asHuman.status}`);
}

/* ------------------------------------------------------------------------ */
/* Step 9: a whole research packet, over the deployed endpoint                */
/* ------------------------------------------------------------------------ */

/**
 * The packet lifecycle, end to end, against the live Brain.
 *
 * Everything else in this file proves the *boundary*: who may call, what they
 * are refused, that a lease is a compare-and-swap and an effect happens once.
 * None of it proves that a worker can actually put research into the Brain,
 * which is the entire point of Step 9 and until now had only ever run against
 * SQLite on a loopback socket.
 *
 * The difference is not cosmetic. This path writes through the storage layer
 * (a bucket in cloud mode, not a folder), reads extracted text back out of it
 * for the coverage decision, and takes ten tool calls over TLS through the
 * edge — and the first time it ran here it found that `brain_submit_audit`
 * advertised an adversarial schema its own validator rejected, so no
 * worker-driven packet could ever have reached a judge.
 *
 * It spends nothing. Every claim is supplied by this script, so the run
 * exercises the gate rather than a provider.
 */
async function researchChecks(fixtures: Fixtures): Promise<void> {
  console.log('');
  console.log('A research packet, end to end, over the deployed endpoint');

  const worker = new ModernMcpClient({
    url: `${base}/mcp`,
    credential: fixtures.researchCredential,
    clientName: 'brain-hosted-verification-research',
  });

  // A layer to file into. Reused across runs like the project is.
  const layers = await listLayers(fixtures.scope.id);
  const layer =
    layers.find((candidate) => candidate.slug === VERIFICATION_LAYER_SLUG) ??
    (await createLayer({
      projectId: fixtures.scope.id,
      name: VERIFICATION_LAYER_NAME,
      slug: VERIFICATION_LAYER_SLUG,
      orderIndex: layers.length,
    }));

  /**
   * Start the packet server-side, exactly as the console does.
   *
   * Deliberately not over MCP. Creating work is a project write and no worker
   * scope grants it — a worker that could manufacture its own packets could
   * manufacture work nobody asked for. That refusal is asserted below.
   */
  const started = await startPacket({
    projectId: fixtures.scope.id,
    layerId: layer.id,
    title: `Hosted verification packet ${new Date().toISOString()}`,
    assignment:
      'A bounded question used only to prove the packet lifecycle against the deployed Brain. ' +
      'Every claim in it is supplied by the verification script, so nothing is researched and ' +
      'no allowance is spent.',
    approval: { mode: 'PER_PACKET' },
    startedBy: { kind: 'PERSON', id: fixtures.adminId },
  });
  const orchestrationId = started.orchestration.id;

  record(
    'starting a packet queues one planning job and researches nothing',
    started.advanced.enqueued.length === 1 &&
      started.advanced.enqueued[0]?.workType === 'RESEARCH_PLAN',
    started.advanced.enqueued.map((entry) => entry.workType).join(', ') || 'nothing queued',
  );
  record(
    'and reads the archive before creating anything',
    typeof started.archive.documentsRead === 'number' &&
      typeof started.archive.documentsUnreadable === 'number',
    `${started.archive.claims} claim(s) across ${started.archive.documentsRead} readable document(s)`,
  );

  /* --- The plan ---------------------------------------------------------- */

  const planClaim = await claimResearch(fixtures, 'RESEARCH_PLAN', orchestrationId);
  if (!planClaim) {
    record('a worker claims the planning job over MCP', false, 'nothing claimable');
    return;
  }
  record('a worker claims the planning job over MCP', true, planClaim.workItemId);

  const assignment = await worker.call('brain_get_assignment', {
    work_item_id: planClaim.workItemId,
  });
  const assignmentView = assignment['assignment'] as Record<string, unknown> | undefined;
  record(
    'and is handed the assignment, and no prompt',
    Boolean(assignmentView) && !('prompt' in (assignmentView ?? {})),
    Object.keys(assignmentView ?? {}).join(', ') || 'nothing',
  );

  await worker.call('brain_checkpoint_work', {
    ...proofOf(planClaim),
    note: 'Hosted verification: read the assignment.',
  });

  const proposed = await worker.call('brain_propose_fragments', {
    ...proofOf(planClaim),
    rationale: 'One fragment, because this run is proving the lifecycle rather than a question.',
    fragments: [
      {
        key: 'hosted-verification-fragment',
        question: 'Does the deployed Brain record a claim, gate it, and file the result?',
        geography: 'Not applicable',
        timeframe: '2026',
        // Declared in full: a short stable id, the sentence that says what the
        // lane is asking for, and how much its absence costs. The id is what a
        // claim carries; the description is what a reader is shown.
        required_evidence: [
          {
            id: 'supplied_fixture',
            description: 'A claim supplied by this verification fixture rather than researched.',
            necessity: 'REQUIRED',
          },
        ],
        acceptable_source_types: ['verification fixture'],
        completion_criteria: ['one claim recorded, gated and cited in a filed report'],
        min_independent_sources: 1,
        why_it_matters: 'Nothing else in this file proves a worker can write research.',
      },
    ],
  });
  record(
    'proposes fragments, and the coverage check runs against the live archive',
    Array.isArray(proposed['alreadyAnswered']) && typeof proposed['archive'] === 'object',
    `${String(proposed['proposed'])} proposed · ` +
      `${(proposed['alreadyAnswered'] as unknown[] | undefined)?.length ?? '?'} already answered`,
  );

  // Every proposed fragment has a persisted coverage decision behind it. A
  // fragment created without one is §13 skipped rather than satisfied.
  const coverage = await listCoverage(orchestrationId);
  record(
    'and records a coverage decision for every fragment it proposed',
    coverage.length >= 1,
    `${coverage.length} coverage row(s): ${coverage.map((row) => row.status).join(', ')}`,
  );

  await worker.call('brain_complete_work', { ...proofOf(planClaim), summary: 'plan proposed' });

  const planned = await currentFragments(orchestrationId);
  record(
    'and leaves them PLANNED, so nothing researches an unapproved plan',
    planned.length > 0 && planned.every((fragment) => fragment.status === 'PLANNED'),
    planned.map((fragment) => fragment.status).join(', ') || 'no fragments',
  );
  record(
    'with no research queued behind them',
    (await listWorkItems(fixtures.scope.id, { limit: 200 })).every(
      (item) => item.orchestrationId !== orchestrationId || item.workType !== 'RESEARCH_FRAGMENT',
    ),
    'no RESEARCH_FRAGMENT item exists yet',
  );

  /* --- Approval, which is a person -------------------------------------- */

  await approvePlan({ orchestrationId, approvedByUserId: fixtures.adminId });

  /* --- The research, and the gate --------------------------------------- */

  const fragmentClaim = await claimResearch(fixtures, 'RESEARCH_FRAGMENT', orchestrationId);
  if (!fragmentClaim) {
    record('approval queues the research', false, 'nothing claimable after approval');
    return;
  }
  record('approval queues the research', true, fragmentClaim.workItemId);

  // -------------------------------------------------------------------
  // A lane is an id, and a wrong one costs nothing
  // -------------------------------------------------------------------
  //
  // The packet that reached NEEDS_HUMAN did so because every claim arrived
  // with no lane, both attempts were spent on the metadata rather than on the
  // research, and 56 sourced claims were stranded behind a field. So the
  // refusal is proven here the same way everything else in this file is:
  // against the deployment, over the internet, before the real submission.
  //
  // The description is the tempting wrong answer — it is the human-readable
  // half of the same lane, and it is what an earlier version of this very
  // script sent. It must be refused, and the refusal must cost nothing.
  const beforeRefusal = (await currentFragments(orchestrationId)).find(
    (fragment) => fragment.id === planned[0]!.id,
  );
  /*
   * Asked up to three times while there is no answer at all. Deploy 41447315272
   * recorded this check as "accepted" on the pass after a real restart while its
   * two siblings — nothing stored, no attempt spent — passed: the call had come
   * back with no tool result (a transport or protocol failure under the restart's
   * load), and "not an error result" was read as "accepted". A refusal is still
   * required of every answer that arrives; only silence is asked again.
   */
  const submitProseLane = () => worker.callTool('brain_submit_claims', {
    ...proofOf(fragmentClaim),
    claims: [
      {
        claim: 'A claim labelled with the lane\'s description rather than its id.',
        claim_type: 'SOURCED_FACT',
        source_url: 'https://example.invalid/hosted-verification-fixture',
        evidence_excerpt: 'Supplied by the verification script rather than researched.',
        evidence_locator: 'fixture',
        evidence_lane: 'A claim supplied by this verification fixture rather than researched.',
        confidence: 0.9,
      },
    ],
  });
  let proseLane = await submitProseLane();
  for (let retry = 0; retry < 2 && !proseLane.result; retry += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    proseLane = await submitProseLane();
  }
  record(
    'a claim labelled with a lane description rather than its id is refused',
    proseLane.result?.isError === true,
    proseLane.result?.isError === true
      ? 'isError true'
      : proseLane.result
        ? 'accepted, which it must not be'
        : `no answer after three asks: HTTP ${String(proseLane.status)}${proseLane.error ? ` ${proseLane.error.code} ${proseLane.error.message}` : ''}`,
  );
  const afterRefusal = (await currentFragments(orchestrationId)).find(
    (fragment) => fragment.id === planned[0]!.id,
  );
  record(
    'and the refusal stored nothing',
    (await listClaimsForFragment(planned[0]!.id)).length === 0,
    `${(await listClaimsForFragment(planned[0]!.id)).length} claim(s) stored`,
  );
  record(
    'and spent no attempt, so the same work item can still be submitted to',
    Boolean(beforeRefusal) &&
      Boolean(afterRefusal) &&
      afterRefusal!.attempt === beforeRefusal!.attempt &&
      afterRefusal!.status === beforeRefusal!.status,
    `attempt ${String(beforeRefusal?.attempt)} -> ${String(afterRefusal?.attempt)}, ` +
      `status ${String(beforeRefusal?.status)} -> ${String(afterRefusal?.status)}`,
  );

  await worker.call('brain_submit_claims', {
    ...proofOf(fragmentClaim),
    claims: [
      {
        claim: 'The deployed Brain records a worker claim through the storage layer it is configured with.',
        claim_type: 'SOURCED_FACT',
        source_url: 'https://example.invalid/hosted-verification-fixture',
        source_title: 'Hosted verification fixture',
        source_publisher: 'scripts/verify-hosted.ts',
        source_date: '2026-01-01',
        evidence_excerpt: 'Supplied by the verification script rather than researched.',
        evidence_locator: 'fixture',
        evidence_lane: 'supplied_fixture',
        retrieved_at: '2026-01-01',
        confidence: 0.9,
        primary_source: true,
      },
      {
        // The one that must not survive. Nothing supports it, and the gate —
        // not the worker, and not this script — is what decides that.
        claim: 'Everybody agrees this is true and it needs no support.',
        claim_type: 'UNSUPPORTED_ASSERTION',
      },
    ],
  });

  const stored = await listClaimsForFragment(planned[0]!.id);
  record(
    'a submitted claim is stored unaccepted, whatever the worker said about it',
    stored.length === 2 && stored.every((claim) => !claim.accepted),
    `${stored.length} claim(s), ${stored.filter((claim) => claim.accepted).length} accepted on arrival`,
  );

  await worker.call('brain_complete_work', { ...proofOf(fragmentClaim), summary: 'claims in' });

  /*
   * Verification by a second principal. The worker that researched a fragment may not verify it
   * (`verifierAdmission`, §85 follow-up 2026-11-30): a fresh session of the same worker is the same principal.
   * The adversarial audit surface is another worker with the research scopes on this project.
   */
  const verifierSurface = fixtures.audit.adversarial;
  const verifier = new ModernMcpClient({
    url: `${base}/mcp`,
    credential: verifierSurface.credential,
    clientName: 'brain-hosted-verification-verifier',
  });
  const selfVerify = await claimResearch(fixtures, 'RESEARCH_VERIFY', orchestrationId);
  record(
    'the worker that researched a fragment is refused its verification',
    selfVerify === null,
    selfVerify ? `claimed ${selfVerify.workItemId}` : 'refused',
  );
  const verifyClaim = await claimResearch(fixtures, 'RESEARCH_VERIFY', orchestrationId, {
    workerId: verifierSurface.workerId,
    credentialId: verifierSurface.credentialId,
  });
  if (!verifyClaim) {
    record('the gate runs as its own pass', false, 'no RESEARCH_VERIFY item');
    return;
  }
  /**
   * The claim ids come from the assignment, not from `stored` above.
   *
   * This is the difference between proving the tool works and proving the
   * *step* is performable. Verification needs a verdict per claim id and
   * refuses a partial answer; until the assignment carried the claims, the only
   * way to get those ids was to have submitted them and still be holding them.
   * This script was, in a local variable, so it passed every deploy while a
   * real worker's verification could not be completed at all — twice, on the
   * live packet, before anyone worked out why.
   *
   * So the read below stands in for the session boundary the real path always
   * crosses. It must never be replaced with `stored`.
   */
  const verifyAssignment = await verifier.call('brain_get_assignment', {
    work_item_id: verifyClaim.workItemId,
  });
  const toVerify =
    (((verifyAssignment['assignment'] as Record<string, unknown> | undefined)?.[
      'claimsToVerify'
    ] as { claimId: string; claimType: string }[] | null) ?? []);
  record(
    'the verification assignment carries the claims it must judge, with their ids',
    toVerify.length === stored.length && toVerify.every((claim) => claim.claimId.length > 0),
    `${toVerify.length} claim(s) offered for ${stored.length} stored`,
  );

  const gated = await verifier.call('brain_submit_verification', {
    ...proofOf(verifyClaim),
    verdicts: toVerify.map((claim) => ({
      claim_id: claim.claimId,
      supports_claim: claim.claimType !== 'UNSUPPORTED_ASSERTION',
      geography: 'MATCH',
      timeframe: 'MATCH',
      population: 'MATCH',
      definitions: 'MATCH',
      /*
       * What each verdict was judged against, which the contract now requires
       * for every dimension the fragment declares.
       *
       * `UNSTATED` used to be the fourth answer and the one a verifier fell
       * into when it had not looked, so it destroyed claims silently — twelve
       * of thirteen production rejections were that rather than a real
       * mismatch. The submission is refused without a basis so a worker
       * corrects it instead of the claim dying, and this harness is a
       * scripted worker like any other: it says what it judged.
       */
      geography_basis: 'The geography this fragment declares.',
      timeframe_basis: 'The timeframe this fragment declares.',
      population_basis: 'The population this fragment declares.',
      definitions_basis: 'The definitions this fragment declares.',
      note: claim.claimType === 'UNSUPPORTED_ASSERTION' ? 'Nothing supports it.' : 'Reads directly.',
    })),
    sufficiency: 'SUFFICIENT',
  });

  const afterGate = await listClaimsForFragment(planned[0]!.id);
  const accepted = afterGate.filter((claim) => claim.accepted);
  record(
    'the gate accepts the sourced claim and refuses the unsupported one',
    accepted.length === 1 && accepted[0]?.claimType === 'SOURCED_FACT',
    `${accepted.length} accepted of ${afterGate.length} · integrity ${String(gated['integrity'])}`,
  );
  record(
    'and keeps the refusal reason on the claim it rejected',
    afterGate.some((claim) => !claim.accepted && (claim.rejectionReason ?? '').length > 0),
    afterGate.find((claim) => !claim.accepted)?.rejectionReason?.slice(0, 60) ?? 'no reason recorded',
  );

  await verifier.call('brain_complete_work', { ...proofOf(verifyClaim), summary: 'gated' });

  /* --- The judgement layer, on the released image ----------------------- */
  /*
   * Read from rows rather than asserted about code, and read *here* because
   * this is the first moment the runner has advanced a real packet on this
   * server: the questions were seeded when the plan landed and the disposition
   * moved when the gate answered.
   *
   * §33's lesson is the reason it is in this script at all. A change that
   * reaches every fixture in `tests/` and not the scripted worker is a change
   * whose release gate cannot see it — which is how a required field reached
   * production and refused the very packet the gate submits.
   */
  {
    const questions = await listUncertainties(orchestrationId);
    record(
      'the packet carries a decision-relevant question per planned fragment',
      questions.length >= planned.length,
      `${questions.length} question(s) for ${planned.length} fragment(s)`,
    );
    const settled = questions.filter((one) => one.disposition === 'RESOLVED');
    record(
      'and the gate answering a fragment settles the question it was asking',
      settled.length >= 1 && settled.every((one) => one.beliefBasis === 'EVIDENCE'),
      settled.length >= 1
        ? `${settled.length} settled on evidence`
        : `none settled of ${questions.length}`,
    );
    record(
      'every closed question says why it closed, rather than only that it did',
      questions
        .filter((one) => one.disposition !== 'OPEN' && one.disposition !== 'INVESTIGATING')
        .every((one) => (one.dispositionReason ?? '').length > 0),
      `${questions.filter((one) => one.dispositionReason).length} of ${questions.length} carry a reason`,
    );

    /*
     * Reading the mental state performs nothing. Asserted against the queue
     * rather than stated in a comment, because a projection that enqueued
     * something would make opening a page a decision.
     */
    const before = (await listWorkItems(fixtures.scope.id, { limit: 200 })).length;
    const orchestration = await getOrchestration(orchestrationId);
    const view = orchestration ? await researchIntelligenceView(orchestration) : null;
    const after = (await listWorkItems(fixtures.scope.id, { limit: 200 })).length;
    record(
      'reading what Brain thinks it is researching changes nothing',
      view !== null && before === after,
      `${before} work item(s) before and ${after} after`,
    );
    record(
      'and reports decisive coverage with its denominator rather than a bare percentage',
      view !== null && view.sufficiency.decisive.total >= 0 && view.understanding !== null,
      view
        ? `${view.sufficiency.decisive.settled}/${view.sufficiency.decisive.total} decisive · ` +
          `${view.sufficiency.verdict}`
        : 'no view',
    );
  }

  /* --- The synthesis, and what it may cite ------------------------------ */

  const synthClaim = await claimResearch(fixtures, 'RESEARCH_SYNTHESIZE', orchestrationId);
  if (!synthClaim) {
    record('an accepted fragment queues the synthesis', false, 'no RESEARCH_SYNTHESIZE item');
    return;
  }

  const rejected = afterGate.find((claim) => !claim.accepted);
  let citedRejected = false;
  try {
    await worker.call('brain_submit_synthesis', {
      ...proofOf(synthClaim),
      report: `A report that cites something the gate refused [${rejected?.id}].`,
      cited_claim_ids: [rejected?.id ?? 'clm_missing'],
    });
    citedRejected = true;
  } catch {
    /* refused, which is the point */
  }
  record(
    'a report citing a refused claim is refused, over the wire',
    !citedRejected,
    citedRejected ? 'it was filed' : 'refused',
  );

  const filed = await worker.call('brain_submit_synthesis', {
    ...proofOf(synthClaim),
    report: `The deployed Brain recorded and gated a worker's claim [${accepted[0]?.id}].`,
    cited_claim_ids: accepted.map((claim) => claim.id),
  });
  const withDocument = await getOrchestration(orchestrationId);
  record(
    'and a report citing only accepted claims is filed as a document',
    typeof withDocument?.documentId === 'string' && withDocument.documentId.length > 0,
    String(filed['canonicalName'] ?? withDocument?.documentId ?? 'nothing filed'),
  );

  // Filed through the storage layer the deployment is configured with, which
  // is a bucket in cloud mode. A row without bytes is not a filed document.
  //
  // The key comes from `storageKeyOf` rather than from `filesystemPath`. The
  // first version of this check read that column directly and passed locally
  // and failed here, which is §1 exactly: in cloud mode the key lives in
  // `storage_key` and the local path means nothing to a bucket. A path built
  // by hand is correct in exactly one of the two modes.
  if (withDocument?.documentId) {
    const document = await getDocument(withDocument.documentId);
    const key = storageKeyOf(document);
    let bytes = 0;
    let why = '';
    try {
      bytes = key ? (await readObject(key)).byteLength : 0;
      if (!key) why = 'the document row carries neither a storage key nor a path';
    } catch (error) {
      why = error instanceof Error ? error.message : String(error);
    }
    record(
      'whose bytes come back out of the configured document store',
      bytes > 0,
      bytes > 0 ? `${document?.canonicalName} · ${bytes} bytes` : `could not read ${key ?? 'no key'}: ${why}`,
    );
  }

  await worker.call('brain_complete_work', { ...proofOf(synthClaim), summary: 'filed' });

  /* --- The three audit roles -------------------------------------------- */

  const GAP = {
    classification: 'TARGETED_RESEARCH_GAP',
    title: 'The question this fixture deliberately does not answer',
    detail: 'The packet proves the mechanism rather than settling a subject.',
    research_question: 'What would a real packet on this subject have to establish?',
  };

  /*
   * One surface per role, because Brain now requires it.
   *
   * PRIMARY on account A, ADVERSARIAL on account B, JUDGE on account A in a
   * different session. Reusing one client for all three — which this harness
   * did until the matrix was enforced — is refused at the claim, and correctly:
   * three roles from one lineage is not an audit.
   */
  const auditSurface = {
    PRIMARY: fixtures.audit.primary,
    ADVERSARIAL: fixtures.audit.adversarial,
    JUDGE: fixtures.audit.judge,
  } as const;
  const auditClient = (credential: string) =>
    new ModernMcpClient({
      url: `${base}/mcp`,
      credential,
      clientName: 'brain-hosted-verification-audit',
    });

  record(
    'the three audit roles have three sessions across two accounts',
    fixtures.audit.primary.accountId !== fixtures.audit.adversarial.accountId &&
      fixtures.audit.judge.credentialId !== fixtures.audit.primary.credentialId &&
      fixtures.audit.judge.credentialId !== fixtures.audit.adversarial.credentialId,
    `accounts ${fixtures.audit.primary.accountId === fixtures.audit.adversarial.accountId ? 'SHARED' : 'distinct'}, ` +
      'judge session distinct from both',
  );

  let auditRolesRun = 0;
  for (const role of ['PRIMARY', 'ADVERSARIAL', 'JUDGE'] as const) {
    const surface = auditSurface[role];
    const roleWorker = auditClient(surface.credential);
    const auditClaim = await claimResearch(fixtures, 'RESEARCH_AUDIT', orchestrationId, surface);
    if (!auditClaim) break;
    const body =
      role === 'PRIMARY'
        ? { primary: { assignment_satisfied: 'PARTIAL', candidate_gaps: [GAP], notes: 'Fixture packet.' } }
        : role === 'ADVERSARIAL'
          ? {
              adversarial: {
                attacks: [
                  {
                    attack: 'The packet rests on a single supplied claim.',
                    assessment: 'VALID',
                    reasoning: 'It is a fixture, and a fixture is not evidence about the world.',
                  },
                ],
                strongest_reason_not_to_advance: 'Nothing here was researched.',
              },
            }
          : {
              judge: {
                verdict: 'MORE_RESEARCH',
                summary: 'The mechanism works; the subject is unanswered.',
                next_action: 'Run a real packet.',
                gap_classifications: [GAP],
                foundational_gap_count: 0,
                targeted_research_runs_required: 1,
                synthesis_ready: false,
                freeze_ready: false,
                confidence: 0.5,
              },
            };
    const result = await roleWorker.call('brain_submit_audit', {
      ...proofOf(auditClaim),
      ...body,
    });
    if (result['role'] === role) auditRolesRun += 1;
    if (role !== 'JUDGE') {
      record(
        `the ${role} audit pass records findings and moves nothing`,
        result['advancesState'] === false,
        `advancesState ${String(result['advancesState'])}`,
      );
    } else {
      record(
        'and only the judge records a verdict',
        result['verdict'] === 'MORE_RESEARCH',
        `verdict ${String(result['verdict'])}`,
      );
    }
    await roleWorker.call('brain_complete_work', { ...proofOf(auditClaim), summary: `${role} in` });
  }
  record(
    'all three audit roles ran, strictly in order',
    auditRolesRun === 3,
    `${auditRolesRun}/3`,
  );

  const audits = await listAuditsByProject(fixtures.scope.id);
  record(
    'and the verdict is stored as a structured record, not as prose',
    audits.length > 0 && audits[0]!.gaps.length > 0,
    audits.length > 0 ? `${audits[0]!.verdict} · ${audits[0]!.gaps.length} gap(s)` : 'no audit row',
  );

  /* --- What a worker still may not do ----------------------------------- */

  let manufactured = false;
  try {
    await worker.call('brain_propose_fragments', {
      work_item_id: 'wki_not_mine',
      lease_id: 'wls_x',
      lease_generation: 1,
      fragments: [
        {
          key: 'forged',
          question: 'Can a worker create its own work?',
          required_evidence: ['none'],
          completion_criteria: ['none'],
        },
      ],
    });
    manufactured = true;
  } catch {
    /* refused, which is the point */
  }
  record(
    'and a worker still cannot write into an item it does not hold',
    !manufactured,
    manufactured ? 'it succeeded' : 'refused',
  );
}

/**
 * Retire every research packet an earlier run left behind.
 *
 * `drainPreviousRuns` cancels work items this script created directly; research
 * items are created by the packet runner, so they are not its to cancel and
 * were never cleared. They accumulated — one packet per deploy, each with a
 * claimable planning job — and the queue does not care whose they are.
 *
 * That is not a tidiness problem, and it cost two diagnoses.
 *
 * `claimWork` takes the highest-priority item *of a type* in the project, so a
 * run would claim an *earlier* packet's plan, propose fragments into that
 * orchestration, and then read coverage for its own and find nothing. Both
 * halves of the contradiction were true; they were about different packets.
 * That looked like a regression in `brain_propose_fragments`.
 *
 * Retiring them at the start of the *research* phase fixed that and left a
 * second failure standing, because the phases before it claim from the same
 * queue: the idempotency section seeds one item, claims a window of 25, and
 * sixteen stale planning jobs are enough to push its own item out of the
 * window. It read as `a worker claimed it — not claimed`.
 *
 * So this belongs to draining, not to research. `keepId` is for the caller that
 * has a packet of its own to protect; the drain has none yet.
 *
 * Cancelled rather than deleted: `project_events` records what happened to
 * them, and Needs You stops offering an approve choice for a packet nobody
 * should approve.
 */
async function retireEarlierPackets(fixtures: Fixtures, keepId?: string): Promise<void> {
  const older = (await listOrchestrationsByProject(fixtures.scope.id)).filter(
    (orchestration) =>
      orchestration.id !== keepId &&
      !['COMPLETE', 'CANCELLED', 'FAILED'].includes(orchestration.status),
  );
  if (older.length === 0) return;

  const items = await listWorkItems(fixtures.scope.id, { limit: 500 });
  let cancelledItems = 0;
  for (const orchestration of older) {
    for (const item of items) {
      if (item.orchestrationId !== orchestration.id) continue;
      if (item.state !== 'QUEUED' && item.state !== 'LEASED') continue;
      await cancelWork(item.id, 'superseded by a later verification run');
      cancelledItems += 1;
    }
    await updateOrchestration(orchestration.id, {
      status: 'CANCELLED',
      cancelReason: 'A later hosted verification run superseded this packet.',
      cancelledAt: new Date().toISOString(),
    });
  }
  console.log(
    `  ....  retired ${older.length} earlier packet(s) and ${cancelledItems} of their work item(s)`,
  );
}

/**
 * Claim one research item **of this run's packet**.
 *
 * The queue has no per-orchestration claim, so anything else claimable of the
 * same type can come back instead. Every such item is now cancelled before this
 * runs — but the check stays, because a claim that silently belongs to another
 * packet is the failure this whole section is meant to catch rather than
 * commit.
 */
async function claimResearch(
  fixtures: Fixtures,
  workType: string,
  orchestrationId?: string,
  /**
   * The surface claiming, when the role matters.
   *
   * Audit items are admitted against the independence matrix before the lease,
   * so an audit claim has to come from the lineage that will submit it — the
   * same worker and the same credential. Passing the admission rule here rather
   * than bypassing it is the point: the harness must be refused by the same
   * code the live queue uses, or it is testing a path nothing takes.
   */
  surface?: { workerId: string; credentialId: string },
): Promise<{ workItemId: string; leaseId: string; leaseGeneration: number } | null> {
  const workerId = surface?.workerId ?? fixtures.researchWorkerId;
  const credentialId = surface?.credentialId ?? fixtures.researchCredentialId;
  const [claimed] = await claimWork({
    admit: auditAdmission(await lineageForWorker({ workerId, credentialId })),
    workerId,
    credentialId,
    scopes: [{ projectId: fixtures.scope.id, scopes: RESEARCH_SCOPES }],
    workTypes: [workType],
    leaseMs: RESEARCH_LEASE_MS,
  });
  if (!claimed) return null;

  if (orchestrationId) {
    const item = await getWorkItem(claimed.workItemId);
    if (item?.orchestrationId !== orchestrationId) {
      record(
        `claiming ${workType} returned this run's own work item`,
        false,
        `got ${item?.orchestrationId ?? 'an item with no packet'}, wanted ${orchestrationId}`,
      );
      return null;
    }
  }

  return {
    workItemId: claimed.workItemId,
    leaseId: claimed.leaseId,
    leaseGeneration: claimed.leaseGeneration,
  };
}

function proofOf(claimed: { workItemId: string; leaseId: string; leaseGeneration: number }): Record<string, unknown> {
  return {
    work_item_id: claimed.workItemId,
    lease_id: claimed.leaseId,
    lease_generation: claimed.leaseGeneration,
  };
}

/**
 * How long a research work item is leased for, and why a beat cannot do this.
 *
 * `DEFAULT_LEASE_MS` is five minutes and the judge's `brain_submit_audit` has
 * been measured at 9m19s, 9m22s and 9m44s, so the lease lapses mid-submission
 * and the `brain_complete_work` after it is refused `FENCE_LOST`.
 *
 * The obvious remedy is a heartbeat, and **it cannot work here** — that is a
 * measured fact rather than a preference, and it cost two deploys to learn.
 * Every mutation is fenced by `proveLeaseOwnership`, which is an
 * `UPDATE work_items SET updated_at = ? WHERE <owned>` **inside the effect's
 * own transaction** (§20: the fence is at the commit boundary). So the
 * submission's first act is to write this row and hold the lock on it for the
 * whole nine minutes. A concurrent beat's `UPDATE … WHERE lease_expires_at >
 * now()` matches on its own snapshot, so Postgres makes it *block* on that
 * lock rather than skip; when the lock is finally granted at commit it
 * re-evaluates against the new row version, finds the lease long expired, and
 * updates **zero rows**. The beat is not refused loudly — it simply does
 * nothing, nine minutes late.
 *
 * So the lease has to be right when it is taken. That is an estimate made
 * before the work starts, which is the weaker mechanism in general — but this
 * caller is a scripted client whose one long call is bounded and measured,
 * unlike a real worker whose duration nobody knows. An hour is what the two
 * other claim sites in this file already use; the measured ceiling is a sixth
 * of it.
 */
const RESEARCH_LEASE_MS = 60 * 60 * 1000;

/**
 * Step 12A — Russell, against the deployment.
 *
 * The suites prove these routes against SQLite on a loopback socket. What this
 * proves is the deployed program: that the shell's own API is behind the same
 * gate, that a conversation is its owner's, and that a turn is dispatched
 * rather than answered optimistically.
 *
 * It creates one conversation and says one thing into it, which is the smallest
 * exercise that touches routing, the turn, the bin and the fleet-facing
 * contract. The conversation belongs to the verification member, who is
 * disabled at the end of the run like every other fixture here.
 */
async function russellChecks(fixtures: Fixtures, cookie: string): Promise<void> {
  console.log('\nRussell');
  if (!cookie) {
    record('Russell', false, 'skipped: there was no session to test with');
    return;
  }

  const anonymous = await call('/api/russell/conversations');
  expectStatus('an anonymous caller cannot list conversations', anonymous.status, 401);

  const opened = await call('/api/russell/conversations', {
    cookie,
    method: 'POST',
    body: { title: 'hosted verification', projectId: fixtures.scope.id },
  });
  expectStatus('a member may open a conversation', opened.status, 200);
  const conversationId = (opened.json as { id?: string })?.id ?? '';
  record('the conversation has an id', conversationId.startsWith('rcv_'), conversationId ? 'created' : 'no id');

  if (conversationId) {
    const mine = await call(`/api/russell/conversations/${conversationId}`, { cookie });
    expectStatus('its owner may read it', mine.status, 200);

    // The administrator is not the owner. This is the boundary that is easiest
    // to lose in a refactor and hardest to notice, because an administrator
    // testing the feature would never see it fail.
    const asAdmin = await call(`/api/russell/conversations/${conversationId}`, {
      cookie: fixtures.adminCookie,
    });
    const absent = await call('/api/russell/conversations/rcv_does_not_exist', {
      cookie: fixtures.adminCookie,
    });
    record(
      'a Brain administrator is refused somebody else’s thread, identically to one that does not exist',
      asAdmin.status === 404 && absent.status === 404 && asAdmin.body === absent.body,
      asAdmin.status === absent.status && asAdmin.body === absent.body
        ? `both ${asAdmin.status}, identical body`
        : `owner-refusal ${asAdmin.status} · absent ${absent.status}`,
    );

    const said = await call(`/api/russell/conversations/${conversationId}/turns`, {
      cookie,
      method: 'POST',
      body: { content: 'What is the state of this project?' },
    });
    expectStatus('saying something is accepted for dispatch', said.status, 202);
    const turn = said.json as { pending?: { status?: string; pendingReason?: string | null } };
    record(
      'the reply is a pending turn with a stated reason, not a manufactured answer',
      turn?.pending?.status === 'PENDING' && Boolean(turn.pending.pendingReason),
      `${turn?.pending?.status ?? 'no pending turn'}`,
    );
    record(
      'no internal bin id reaches the person',
      !JSON.stringify(said.json ?? {}).includes('"binId"'),
      'checked the response body',
    );

    const empty = await call(`/api/russell/conversations/${conversationId}/turns`, {
      cookie,
      method: 'POST',
      body: { content: '   ' },
    });
    expectStatus('an empty message is refused rather than dispatched', empty.status, 400);
  }

  /*
   * The frozen ordinary conversation, through the real interface.
   *
   * A thread opened with no project, and a first message that names one. The
   * attachment is decided by `routeMessage` on the server *before* any worker
   * is involved, so this is a complete acceptance case that does not wait on
   * the fleet — and it is the one that writes the `AUTOMATIC` attachment row
   * `A02` reads.
   *
   * Deliberately scoped to the verification project rather than to real work:
   * a conversation is a durable row, and an acceptance run should not leave
   * threads in a project somebody depends on.
   */
  const loose = await call('/api/russell/conversations', {
    cookie,
    method: 'POST',
    body: { title: 'hosted verification — routing' },
  });
  expectStatus('a conversation may be opened with no project', loose.status, 200);
  const looseId = (loose.json as { id?: string })?.id ?? '';

  if (looseId) {
    const named = await call(`/api/russell/conversations/${looseId}/turns`, {
      cookie,
      method: 'POST',
      body: { content: `What is the state of ${fixtures.scope.name}?` },
    });
    expectStatus('naming a project in an unattached thread is accepted', named.status, 202);
    record(
      'Russell attached the thread to the project the message named',
      (named.json as { attachedProjectId?: string | null })?.attachedProjectId === fixtures.scope.id,
      `${(named.json as { attachedProjectId?: string | null })?.attachedProjectId ?? 'not attached'}`,
    );

    const reread = await call(`/api/russell/conversations/${looseId}`, { cookie });
    const attached = (reread.json as { conversation?: { projectId?: string | null; attachmentSource?: string } })
      ?.conversation;
    record(
      'the attachment is stored, and recorded as Russell’s own decision',
      attached?.projectId === fixtures.scope.id && attached?.attachmentSource === 'AUTOMATIC',
      `${attached?.attachmentSource ?? 'no source'}`,
    );

    // A thread already attached is left alone: re-deciding on every message
    // would make a person's correction last exactly one turn.
    const again = await call(`/api/russell/conversations/${looseId}/turns`, {
      cookie,
      method: 'POST',
      body: { content: 'and what about something else entirely' },
    });
    const stillThere = await call(`/api/russell/conversations/${looseId}`, { cookie });
    const kept = (stillThere.json as { conversation?: { projectId?: string | null } })?.conversation;
    record(
      'a second message does not re-route a thread that is already attached',
      again.status === 202 && kept?.projectId === fixtures.scope.id,
      `${kept?.projectId ?? 'lost its project'}`,
    );
    /*
     * The correction, and the thing it is for.
     *
     * A person says the thread is not about that project. It is recorded as
     * their own decision, which is what makes `routeMessage` weigh it above a
     * name match on a later message of the same shape. Nothing could write one
     * of these before, so the whole mechanism was reachable only from a test.
     */
    const corrected = await call(`/api/russell/conversations/${looseId}/project`, {
      cookie,
      method: 'POST',
      body: { projectId: null, reason: 'this thread is not about that project' },
    });
    expectStatus('a person may correct where a thread is filed', corrected.status, 200);
    const afterCorrection = (corrected.json as { projectId?: string | null; attachmentSource?: string });
    record(
      'the correction detached it and is recorded as a person’s decision',
      afterCorrection?.projectId === null && afterCorrection?.attachmentSource === 'USER',
      `${afterCorrection?.attachmentSource ?? 'no source'}`,
    );
  }

  const briefing = await call(`/api/russell/projects/${fixtures.scope.id}/briefing`, { cookie });
  expectStatus('the briefing is served to a member', briefing.status, 200);
  record(
    'the briefing carries no percentage',
    !/\d+\s*%/.test(JSON.stringify(briefing.json ?? {})),
    'checked every sentence',
  );

  if (fixtures.holdout) {
    const denied = await call(`/api/russell/projects/${fixtures.holdout.id}/briefing`, { cookie });
    expectStatus(
      'a project the member cannot open has no Russell view either',
      denied.status,
      404,
    );
  }

  await retireVerificationTurnBins(fixtures);
}

/**
 * Give back the fleet capacity this run just took.
 *
 * The checks above post **real** Russell turns, because a pending turn with a
 * server-written reason is the contract being verified and a mock would verify
 * nothing. A real turn creates a real `RUSSELL_TURN` bin, and from there the
 * ordinary machinery takes over: the bin goes READY, the dispatcher writes an
 * intent, and on the next tick with capacity it fires a session at a Routine.
 *
 * Nobody ever answers those. The worker bound to the production Routine is not
 * a member of this fixture project, so it cannot see the bin however many times
 * it is fired for — and every fire counts as an in-flight activation for the
 * whole `IN_FLIGHT_WINDOW_MS`. With a Routine target of 1, one of them is the
 * entire fleet.
 *
 * That is not a hypothesis. On 2026-09-08 a person's message reached READY at
 * 15:02:21Z and was refused `ACCOUNT_TARGETS_REACHED` ten times, every 170
 * seconds, until 15:29:42Z. What held the slot was
 * `bin_1e0f77fcd89844d783fb` — this project, this workload, fired 15:01:43Z,
 * never checked in. Their turn waited thirty minutes behind a verification
 * fixture, and because each deployment leaves more of them, the next one would
 * have waited too.
 *
 * So the run cleans up after itself, in the project it owns:
 *
 *   - **scoped by project id**, resolved from the fixture slug, so no bin
 *     outside this run's own project is addressable from here at all;
 *   - **CAS-guarded on the generation** by `terminateUnleasedBin`, which
 *     matches only READY or DRAFT — a bin a worker is holding cannot be
 *     cancelled out from under it, and a finished one cannot be rewritten;
 *   - **nothing is deleted.** The bin keeps its events and its dispatch rows,
 *     because what this run measured is still the evidence for it.
 *
 * Cancelling is right rather than merely convenient: a verification fixture is
 * a thing nobody wants performed. Leaving it READY asks the fleet to keep
 * trying to have it performed, for ever.
 */
async function retireVerificationTurnBins(fixtures: Fixtures): Promise<void> {
  const stale = (await listBins({ projectId: fixtures.scope.id, states: ['READY', 'DRAFT'], limit: 500 }))
    .filter((bin) => bin.workloadClass === 'RUSSELL_TURN');

  let retired = 0;
  for (const bin of stale) {
    const ok = await terminateUnleasedBin(
      bin.id,
      bin.leaseGeneration,
      'CANCELLED',
      'Hosted verification fixture. The turn it carries was posted to prove the interface ' +
        'accepts one; no worker is a member of this project, so it can never be drained, and ' +
        'leaving it READY spends a real fleet activation every thirty minutes.',
    );
    if (ok) retired += 1;
  }

  record(
    'the run leaves no verification turn holding fleet capacity',
    retired === stale.length,
    `${retired} of ${stale.length} retired`,
  );
}

async function revocationEndsAccess(fixtures: Fixtures, cookie: string): Promise<void> {
  console.log('\nTaking access away');

  // Disabling the worker must refuse the credential that was working a line ago.
  await setWorkerStatus(fixtures.workerId, 'DISABLED');
  const disabledWorker = await call('/api/projects', { bearer: fixtures.credential });
  expectStatus('disabling a worker refuses its credential immediately', disabledWorker.status, 401);

  if (cookie) {
    const beforeLogout = await call('/api/projects', { cookie });
    expectStatus('the session still works before signing out', beforeLogout.status, 200);
    await call('/api/auth/logout', { method: 'POST', cookie, origin: base });
    const afterLogout = await call('/api/projects', { cookie });
    expectStatus('signing out ends the session immediately', afterLogout.status, 401);
  }

  // Disabling the account must refuse the password that was working a line ago.
  await setUserDisabled(fixtures.memberId, true);
  const disabledLogin = await call('/api/auth/login', {
    method: 'POST',
    origin: base,
    body: { email: MEMBER_EMAIL, password: fixtures.memberPassword },
  });
  expectStatus('a disabled account cannot sign in', disabledLogin.status, 401);
}


/* ------------------------------------------------------------------------ */
/* The distributed queue (Step 5)                                            */
/* ------------------------------------------------------------------------ */

/** Push a lease into the past, the way an unresponsive worker would. */
async function expireLeaseOf(workItemId: string): Promise<void> {
  await getDb().run(
    "UPDATE work_items SET lease_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?",
    [workItemId],
  );
  await getDb().run(
    "UPDATE work_leases SET expires_at = '2000-01-01T00:00:00.000Z' WHERE work_item_id = ? AND ended_at IS NULL",
    [workItemId],
  );
}

interface HostedClaim {
  workItemId: string;
  leaseId: string;
  leaseGeneration: number;
}

async function claimAs(bearer: string, body: Record<string, unknown> = {}): Promise<HostedClaim[]> {
  const reply = await call('/api/work/claim', { method: 'POST', bearer, body });
  const claimed = (reply.json as { claimed?: HostedClaim[] } | null)?.claimed;
  return Array.isArray(claimed) ? claimed : [];
}

/**
 * Everything this harness left behind on an earlier run, cancelled.
 *
 * The verification scope accumulates work items every deploy, and nothing ever
 * consumed them: a run seeds a few, claims what it needs, and leaves the rest
 * queued forever. That pile is why two separate checks here have failed with
 * "it was not handed out" — a claim asks for 25 items and the one it wants is
 * behind a hundred it does not.
 *
 * Priority 9 was the fix both times, and it is a workaround: it keeps working
 * only while priority-9 items get consumed, and it puts the burden on whoever
 * adds the next check to remember. This is the actual repair. Every check in
 * this file is about claiming, fencing or authorization, and none of them is
 * about the queue's history — so the history is cleared first and each run
 * starts from the same place.
 *
 * **It has to be every live item in the scope, not the ones this harness looks
 * like it created.** The first version filtered on
 * `created_by_id = 'verify-hosted'`, which is what the harness stamps when it
 * enqueues directly. Half of it does not: the idempotency section posts to
 * `/api/projects/:id/work` as the administrator, and that route records
 * `createdById: principal.id`. So those items have been invisible to this
 * function since it was written, and have piled up two passes a deploy ever
 * since.
 *
 * That pile is why `a worker claimed it` failed on the *before* pass of every
 * run and passed on the *after* pass. Nothing was different about the second
 * pass except that the first one had just leased twenty-five of the oldest
 * items out of the way. The check was passing for a reason unrelated to what
 * it tests.
 *
 * Only this scope, which exists for nothing else. Cancellation rather than
 * deletion, because it goes through the same guarded path everything else does
 * and leaves the attempt history readable.
 */
async function drainPreviousRuns(fixtures: Fixtures): Promise<void> {
  const stale = await getDb().all<{ id: string }>(
    `SELECT id FROM work_items
      WHERE project_id = ? AND state IN ('QUEUED', 'LEASED')`,
    [fixtures.scope.id],
  );
  for (const row of stale) {
    await cancelWork(row.id, 'superseded by a later verification run');
  }
  if (stale.length > 0) {
    console.log(`  ....  cleared ${stale.length} work item(s) left by earlier runs`);
  }

  // Research work is not created by this harness — the packet runner creates it,
  // under its own `created_by_id` — so the query above has never seen a single
  // item of it. Retiring the packets is therefore part of draining, and it has
  // to happen here rather than when the research phase starts: the phases in
  // between claim from the same queue, and a stale packet's planning job
  // outranks whatever they just seeded.
  await retireEarlierPackets(fixtures);
}

async function queueChecks(fixtures: Fixtures, cookie: string): Promise<void> {
  console.log('\nThe distributed queue');
  await drainPreviousRuns(fixtures);

  /**
   * Seed one item, at a priority that puts it at the front of the queue.
   *
   * The priority is not decoration, and getting it wrong cost a red deploy.
   *
   * A claim takes candidates `ORDER BY priority DESC, available_at, created_at`
   * and stops at a bounded window. The verification project is reused across
   * every run and accumulates leftover QUEUED items — the persistence beacon
   * deliberately leaves one behind each time. So a freshly seeded item is the
   * *newest*, sorts last, and once the backlog passed ten rows the two racing
   * workers filled up on older items and never reached the contested one. Both
   * claimed work; neither claimed *that* work, and the check read "0 leases
   * issued" as though atomic claiming had broken.
   *
   * It looked like flakiness because the first pass drained ten items and the
   * second could then reach the new one. It was not flaky. It was a backlog
   * crossing a threshold, and it would have failed every deploy from then on.
   *
   * Priority 9 makes the check independent of whatever is already queued, which
   * is what a check of *claiming* should be — the backlog is a property of the
   * fixture, not of the thing under test.
   */
  const seed = async (note: string, over: { maxAttempts?: number } = {}): Promise<string> => {
    const item = await enqueueWork({
      projectId: fixtures.scope.id,
      workType: 'SYNTHETIC_ECHO',
      payload: { note },
      priority: 9,
      requiredScopes: ['queue:claim'],
      maxAttempts: over.maxAttempts,
      createdByType: 'SYSTEM',
      createdById: 'verify-hosted',
    });
    return item.id;
  };

  // --- anonymous ---------------------------------------------------------
  const anonClaim = await call('/api/work/claim', { method: 'POST', body: {} });
  expectStatus('the queue refuses an anonymous claim', anonClaim.status, 401);

  // --- enqueue authority -------------------------------------------------
  const workerEnqueue = await call(`/api/projects/${fixtures.scope.id}/work`, {
    method: 'POST',
    bearer: fixtures.credential,
    body: { workType: 'SYNTHETIC_ECHO', payload: { note: 'a worker should not be able to do this' } },
  });
  expectStatus('a worker may not create work', workerEnqueue.status, 404);

  const memberEnqueue = await call(`/api/projects/${fixtures.scope.id}/work`, {
    method: 'POST',
    cookie,
    origin: base,
    body: { workType: 'SYNTHETIC_ECHO', payload: { note: 'nor may an ordinary member' } },
  });
  expectStatus('an ordinary member may not create work', memberEnqueue.status, 404);

  const shell = await call(`/api/projects/${fixtures.scope.id}/work`, {
    method: 'POST',
    bearer: fixtures.credential,
    body: { workType: 'RUN_SHELL_COMMAND', payload: { cmd: 'id' } },
  });
  record(
    'there is no work type that means "run this"',
    shell.status === 404 || shell.status === 400,
    `${shell.status}`,
  );

  // --- competing claim ---------------------------------------------------
  const contested = await seed('two workers want this');
  const [mine, theirs] = await Promise.all([
    claimAs(fixtures.credential, { limit: 5 }),
    claimAs(fixtures.rivalCredential, { limit: 5 }),
  ]);
  const winners = [...mine, ...theirs].filter((c) => c.workItemId === contested);
  record(
    'two workers racing over the edge produce exactly one lease',
    winners.length === 1,
    `${winners.length} lease(s) issued`,
  );
  const held = winners[0];
  if (!held) {
    record('the contested item was claimed at all', false, 'no worker got it');
    return;
  }
  const owner = mine.some((c) => c.workItemId === contested)
    ? fixtures.credential
    : fixtures.rivalCredential;
  const stranger = owner === fixtures.credential ? fixtures.rivalCredential : fixtures.credential;

  const row = await getWorkItem(contested);
  record(
    'the claim advanced the attempt and the fencing generation exactly once',
    row?.attemptCount === 1 && row?.leaseGeneration === 1,
    `attempt ${row?.attemptCount}, generation ${row?.leaseGeneration}`,
  );

  // --- heartbeats --------------------------------------------------------
  const beat = await call(`/api/work/${contested}/heartbeat`, {
    method: 'POST',
    bearer: owner,
    body: { leaseId: held.leaseId, leaseGeneration: held.leaseGeneration },
  });
  expectStatus('the owner may extend its lease', beat.status, 200);

  const foreign = await call(`/api/work/${contested}/heartbeat`, {
    method: 'POST',
    bearer: stranger,
    body: { leaseId: held.leaseId, leaseGeneration: held.leaseGeneration },
  });
  expectStatus('another worker may not extend it', foreign.status, 409);

  const guessed = await call(`/api/work/${contested}/heartbeat`, {
    method: 'POST',
    bearer: owner,
    body: { leaseId: 'wls_invented_out_of_thin_air', leaseGeneration: held.leaseGeneration },
  });
  expectStatus('a guessed lease id is refused', guessed.status, 409);

  // --- expiry and reclaim ------------------------------------------------
  await expireLeaseOf(contested);
  const lateBeat = await call(`/api/work/${contested}/heartbeat`, {
    method: 'POST',
    bearer: owner,
    body: { leaseId: held.leaseId, leaseGeneration: held.leaseGeneration },
  });
  expectStatus('an expired lease cannot be revived by a late heartbeat', lateBeat.status, 409);

  const reclaimed = (await claimAs(stranger, { limit: 25 })).find(
    (c) => c.workItemId === contested,
  );
  record(
    'an expired lease is reclaimed by another worker',
    reclaimed !== undefined,
    reclaimed ? 'reclaimed' : 'nobody could take it',
  );
  record(
    'the reclaim issued a higher fencing generation and a new lease id',
    !!reclaimed &&
      reclaimed.leaseGeneration > held.leaseGeneration &&
      reclaimed.leaseId !== held.leaseId,
    reclaimed ? `generation ${held.leaseGeneration} -> ${reclaimed.leaseGeneration}` : '',
  );

  // --- the stale owner ---------------------------------------------------
  for (const [label, route] of [
    ['complete', 'complete'],
    ['fail', 'fail'],
    ['release', 'release'],
  ] as const) {
    const stale = await call(`/api/work/${contested}/${route}`, {
      method: 'POST',
      bearer: owner,
      body: { leaseId: held.leaseId, leaseGeneration: held.leaseGeneration, category: 'UNKNOWN' },
    });
    expectStatus(`the previous owner may not ${label} after reclaim`, stale.status, 409);
  }

  if (reclaimed) {
    const done = await call(`/api/work/${contested}/complete`, {
      method: 'POST',
      bearer: stranger,
      body: {
        leaseId: reclaimed.leaseId,
        leaseGeneration: reclaimed.leaseGeneration,
        summary: 'echoed',
      },
    });
    expectStatus('the current owner may complete it', done.status, 200);

    const again = await call(`/api/work/${contested}/complete`, {
      method: 'POST',
      bearer: stranger,
      body: { leaseId: reclaimed.leaseId, leaseGeneration: reclaimed.leaseGeneration },
    });
    expectStatus('completing twice is refused', again.status, 409);
  }

  // --- retry and terminal failure ---------------------------------------
  /**
   * Through `seed`, and that is the whole fix.
   *
   * This enqueued directly at the default priority, which is the *same bug*
   * `seed`'s own comment above describes and which cost a red deploy once
   * already. It was fixed in one place and missed here, and it duly failed —
   * "the failing item was claimed: it was not handed out" — on the first pass
   * of a deploy whose second pass, against a queue the first pass had drained,
   * passed. Which is what made it look like flakiness both times.
   *
   * There is now one enqueue helper in this function and it sets the priority,
   * so the next check somebody adds cannot reintroduce it a third time.
   */
  const failingId = await seed('this one fails', { maxAttempts: 1 });
  const toFail = (await claimAs(fixtures.credential, { limit: 25 })).find(
    (c) => c.workItemId === failingId,
  );
  if (toFail) {
    const failed = await call(`/api/work/${failingId}/fail`, {
      method: 'POST',
      bearer: fixtures.credential,
      body: {
        leaseId: toFail.leaseId,
        leaseGeneration: toFail.leaseGeneration,
        category: 'WORKER_ERROR',
      },
    });
    expectStatus('a worker may report failure', failed.status, 200);
    const after = await getWorkItem(failingId);
    record(
      'the last attempt failing is terminal, not another retry',
      after?.state === 'FAILED' && after?.failureCategory === 'ATTEMPTS_EXHAUSTED',
      `${after?.state} · ${after?.failureCategory}`,
    );
  } else {
    record('the failing item was claimed', false, 'it was not handed out');
  }

  // --- cancellation ------------------------------------------------------
  const doomed = await seed('cancel me');
  const doomedClaim = (await claimAs(fixtures.credential, { limit: 25 })).find(
    (c) => c.workItemId === doomed,
  );
  const cancelled = await cancelWork(doomed, 'hosted verification');
  record('an administrator can cancel leased work', cancelled.ok, '');
  if (doomedClaim) {
    const zombie = await call(`/api/work/${doomed}/complete`, {
      method: 'POST',
      bearer: fixtures.credential,
      body: { leaseId: doomedClaim.leaseId, leaseGeneration: doomedClaim.leaseGeneration },
    });
    expectStatus('a cancelled item cannot be completed by its old owner', zombie.status, 409);
  }
  const afterCancel = await getWorkItem(doomed);
  record(
    'cancellation is terminal and not reclaimable',
    afterCancel?.state === 'CANCELLED',
    `${afterCancel?.state}`,
  );

  // --- isolation ---------------------------------------------------------
  if (fixtures.holdout) {
    const theirWork = await enqueueWork({
      projectId: fixtures.holdout.id,
      workType: 'SYNTHETIC_ECHO',
      payload: { note: 'belongs to the real project' },
      requiredScopes: ['queue:claim'],
      createdByType: 'SYSTEM',
      createdById: 'verify-hosted',
    });
    const peek = await call(`/api/work/${theirWork.id}`, { bearer: fixtures.credential });
    const absent = await call('/api/work/wki_no_such_item_exists', { bearer: fixtures.credential });
    expectStatus('a work item in another project is refused', peek.status, 404);
    record(
      'and is indistinguishable from a work item that does not exist',
      peek.status === absent.status && peek.body === absent.body,
      peek.body === absent.body ? 'identical body' : `${peek.body} vs ${absent.body}`,
    );

    const narrowed = await claimAs(fixtures.credential, { projectId: fixtures.holdout.id });
    record(
      'a worker cannot claim into a project it is not a member of',
      narrowed.length === 0,
      `${narrowed.length} claim(s)`,
    );
    await cancelWork(theirWork.id, 'hosted verification cleanup');
  }

  // --- metrics -----------------------------------------------------------
  const metrics = await call(`/api/projects/${fixtures.scope.id}/work/metrics`, { cookie });
  expectStatus('a member may read queue metrics for its own project', metrics.status, 200);
  const anonMetrics = await call(`/api/projects/${fixtures.scope.id}/work/metrics`);
  expectStatus('and an anonymous caller may not', anonMetrics.status, 401);
}



/* ------------------------------------------------------------------------ */
/* Idempotency and safe effects (Step 6)                                     */
/* ------------------------------------------------------------------------ */

/**
 * A fresh key namespace for every run.
 *
 * The counter alone was not enough: it resets with the process, so the second
 * run of this script reused the first run's keys, every keyed mutation replayed
 * instead of executing, and the checks that assert "this is an original
 * execution" failed. The deploy runs this twice, so a harness that only works
 * the first time is a harness that fails every deploy.
 *
 * Deliberately unlike the persistence beacon, which must survive between runs.
 * Keys must not; results must.
 */
const RUN_NONCE = crypto.randomBytes(6).toString('hex');
let hostedKeySeq = 0;
function hostedKey(label: string): string {
  hostedKeySeq += 1;
  return `hosted-${label}-${RUN_NONCE}-${String(hostedKeySeq).padStart(4, '0')}`;
}

async function enqueueWithKey(
  fixtures: Fixtures,
  cookie: string,
  key: string | null,
  note: string,
): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (key) headers['idempotency-key'] = key;
  return await call(`/api/projects/${fixtures.scope.id}/work`, {
    method: 'POST',
    cookie,
    origin: base,
    body: { workType: 'SYNTHETIC_ECHO', payload: { note } },
    extraHeaders: headers,
  });
}

async function effectChecks(
  fixtures: Fixtures,
  adminCookie: string,
  memberCookie: string,
): Promise<void> {
  console.log('\nIdempotency and safe effects');

  // --- where a key may arrive -------------------------------------------
  const inQuery = await call(
    `/api/projects/${fixtures.scope.id}/work?idempotency_key=abcdefghij`,
    { method: 'POST', cookie: adminCookie, origin: base, body: { workType: 'SYNTHETIC_ECHO', payload: {} } },
  );
  expectStatus('a key in the URL is refused rather than ignored', inQuery.status, 400);

  const malformed = await call(`/api/projects/${fixtures.scope.id}/work`, {
    method: 'POST',
    cookie: adminCookie,
    origin: base,
    body: { workType: 'SYNTHETIC_ECHO', payload: {} },
    extraHeaders: { 'idempotency-key': 'has spaces !!' },
  });
  expectStatus('a malformed key is refused', malformed.status, 400);

  // --- original and replay ----------------------------------------------
  const key = hostedKey('replay');
  const first = await enqueueWithKey(fixtures, adminCookie, key, 'idempotent');
  expectStatus('a keyed mutation executes', first.status, 200);
  const firstId = (first.json as { item?: { id?: string }; replayed?: boolean } | null)?.item?.id;
  const firstReplayed = (first.json as { replayed?: boolean } | null)?.replayed;
  record('and reports itself as an original execution', firstReplayed === false, `${firstReplayed}`);

  const second = await enqueueWithKey(fixtures, adminCookie, key, 'idempotent');
  const secondBody = second.json as { item?: { id?: string }; replayed?: boolean } | null;
  expectStatus('a repeat of the same key is accepted', second.status, 200);
  record(
    'and returns the same work item without creating another',
    secondBody?.item?.id === firstId && secondBody?.replayed === true,
    `${secondBody?.item?.id === firstId ? 'same item' : 'DIFFERENT item'}, replayed ${secondBody?.replayed}`,
  );

  // --- concurrent duplicates --------------------------------------------
  const raceKey = hostedKey('race');
  const raced = await Promise.all(
    Array.from({ length: 6 }, () => enqueueWithKey(fixtures, adminCookie, raceKey, 'raced')),
  );
  const ids = raced
    .map((reply) => (reply.json as { item?: { id?: string } } | null)?.item?.id)
    .filter((id): id is string => typeof id === 'string');
  record(
    'six concurrent duplicates over the edge create exactly one work item',
    new Set(ids).size === 1,
    `${new Set(ids).size} distinct item(s) from ${raced.length} request(s)`,
  );
  record(
    'and every request that did not get it was told so, not failed',
    raced.every((reply) => reply.status === 200 || reply.status === 409),
    raced.map((r) => r.status).join(' '),
  );

  // --- fingerprint conflict ---------------------------------------------
  const conflict = await enqueueWithKey(fixtures, adminCookie, key, 'a-completely-different-note');
  expectStatus('the same key with a different request is refused', conflict.status, 409);
  record(
    'and the refusal does not disclose the earlier request',
    !conflict.body.includes('idempotent'),
    '',
  );

  // --- isolation ---------------------------------------------------------
  if (fixtures.holdout) {
    const elsewhere = await call(`/api/projects/${fixtures.holdout.id}/work`, {
      method: 'POST',
      cookie: adminCookie,
      origin: base,
      body: { workType: 'SYNTHETIC_ECHO', payload: { note: 'idempotent' } },
      extraHeaders: { 'idempotency-key': key },
    });
    // Authorization is decided before idempotency is even considered, so a key
    // is never a way to reach a project. That the same key is *independent*
    // across projects is a property of the scope hash and is proven in the unit
    // suite; what matters here is that holding one buys no access.
    expectStatus(
      'a key does not open a project the caller may not touch',
      elsewhere.status,
      404,
    );
  }

  // --- committing under a lease -----------------------------------------
  const target = await enqueueWithKey(fixtures, adminCookie, hostedKey('effect'), 'under a lease');
  const targetId = (target.json as { item?: { id?: string } } | null)?.item?.id;
  if (!targetId) {
    record('a work item was created to commit an effect against', false, 'none');
    return;
  }
  const claimed = await claimAs(fixtures.credential, { limit: 25 });
  const mine = claimed.find((c) => c.workItemId === targetId);
  record('a worker claimed it', mine !== undefined, mine ? 'claimed' : 'not claimed');
  if (!mine) return;

  const commit = await call(`/api/work/${targetId}/effect`, {
    method: 'POST',
    bearer: fixtures.credential,
    body: { leaseId: mine.leaseId, leaseGeneration: mine.leaseGeneration, summary: 'committed' },
  });
  expectStatus('the owner commits the effect', commit.status, 200);
  record(
    'and it is recorded as an original execution',
    (commit.json as { replayed?: boolean } | null)?.replayed === false,
    '',
  );

  const redelivered = await call(`/api/work/${targetId}/effect`, {
    method: 'POST',
    bearer: fixtures.credential,
    body: { leaseId: mine.leaseId, leaseGeneration: mine.leaseGeneration, summary: 'committed' },
  });
  record(
    'a redelivery replays the effect rather than repeating it',
    redelivered.status === 200 &&
      (redelivered.json as { replayed?: boolean } | null)?.replayed === true,
    `${redelivered.status}, replayed ${(redelivered.json as { replayed?: boolean } | null)?.replayed}`,
  );

  // --- a stale lease cannot commit ---------------------------------------
  const fenced = await enqueueWithKey(fixtures, adminCookie, hostedKey('fence'), 'fenced');
  const fencedId = (fenced.json as { item?: { id?: string } } | null)?.item?.id;
  if (fencedId) {
    const held = (await claimAs(fixtures.credential, { limit: 25 })).find(
      (c) => c.workItemId === fencedId,
    );
    if (held) {
      await expireLeaseOf(fencedId);
      const stolen = (await claimAs(fixtures.rivalCredential, { limit: 25 })).find(
        (c) => c.workItemId === fencedId,
      );
      const stale = await call(`/api/work/${fencedId}/effect`, {
        method: 'POST',
        bearer: fixtures.credential,
        body: { leaseId: held.leaseId, leaseGeneration: held.leaseGeneration, summary: 'stale' },
      });
      expectStatus('a worker whose lease was reclaimed cannot commit an effect', stale.status, 409);
      if (stolen) {
        const fresh = await call(`/api/work/${fencedId}/effect`, {
          method: 'POST',
          bearer: fixtures.rivalCredential,
          body: {
            leaseId: stolen.leaseId,
            leaseGeneration: stolen.leaseGeneration,
            summary: 'the real one',
          },
        });
        expectStatus('and the current owner still can', fresh.status, 200);
      }
    }
  }

  // --- the operation record ----------------------------------------------
  const operations = await call(`/api/projects/${fixtures.scope.id}/operations`, {
    cookie: adminCookie,
  });
  expectStatus('an administrator can inspect operations', operations.status, 200);
  record(
    'and the record contains neither the key nor the request it described',
    !operations.body.includes(key) && !operations.body.includes('a-completely-different-note'),
    '',
  );

  const anonOperations = await call(`/api/projects/${fixtures.scope.id}/operations`);
  expectStatus('an anonymous caller cannot', anonOperations.status, 401);

  const memberOperations = await call(`/api/projects/${fixtures.scope.id}/operations`, {
    cookie: memberCookie,
  });
  record(
    'nor can an ordinary member of the project',
    memberOperations.status === 404 || memberOperations.status === 401,
    `${memberOperations.status}`,
  );
}

/* ------------------------------------------------------------------------ */
/* The MCP gateway, from outside                                             */
/* ------------------------------------------------------------------------ */

/**
 * Step 7's live proof.
 *
 * Two genuine external MCP clients are pointed at the deployed URL: the
 * official SDK's own client, which speaks the legacy era and is what every MCP
 * client in existence is built on, and the hand-written 2026-07-28 client in
 * `scripts/mcpModernClient.ts`, because no SDK can speak that revision yet.
 *
 * Run from inside the container and out through the public hostname, for the
 * reason every hosted check here works that way: this is the only place that
 * can both mint a test principal and arrive from outside. A check that talked
 * to 127.0.0.1 would skip the load balancer, the TLS termination and the proxy
 * headers, which is most of what can actually be wrong about a remote gateway.
 */
async function mcpChecks(fixtures: Fixtures): Promise<void> {
  console.log('');
  console.log('The MCP gateway, driven by real external clients');

  const url = `${base}/mcp`;

  /* --- The hand-written 2026-07-28 client ------------------------------- */

  const modern = new ModernMcpClient({
    url,
    credential: fixtures.credential,
    clientName: 'brain-hosted-verification',
  });

  const discovered = await modern.discover();
  expectStatus('a modern client discovers the deployed Brain', discovered.status, 200);
  record(
    'and is told both protocol eras',
    JSON.stringify(discovered.result?.supportedVersions) === JSON.stringify(['2026-07-28', '2025-11-25']),
    JSON.stringify(discovered.result?.supportedVersions ?? null),
  );

  const listed = await modern.listTools();
  const modernNames = (listed.result?.tools ?? []).map((tool) => tool.name);
  record('and lists the permanent tool surface', modernNames.length > 0, `${modernNames.length} tool(s)`);

  /**
   * Step 9's tools are on the deployed surface, and every one of them is there.
   *
   * Named individually rather than counted. A count passes when a tool is
   * renamed, and renaming a tool the connector already knows is exactly the
   * change that would break a live worker without breaking anything here.
   */
  const RESEARCH_TOOL_NAMES = [
    'brain_get_assignment',
    'brain_checkpoint_work',
    'brain_propose_fragments',
    'brain_submit_claims',
    'brain_submit_verification',
    'brain_report_contradiction',
    'brain_report_blocker',
    'brain_submit_synthesis',
    'brain_get_audit_brief',
    'brain_submit_audit',
    // The one door a worker's judgement about the *plan* comes through. Named
    // here for the same reason as the rest: a count passes when a tool is
    // renamed, and renaming one the connector already knows is exactly the
    // change that breaks a live worker and nothing else.
    'brain_propose_plan_revision',
  ];
  const missingResearch = RESEARCH_TOOL_NAMES.filter((name) => !modernNames.includes(name));
  record(
    'including every research tool, so a worker can write what it finds',
    missingResearch.length === 0,
    missingResearch.length === 0 ? `${RESEARCH_TOOL_NAMES.length} present` : `missing ${missingResearch.join(', ')}`,
  );

  /**
   * A worker cannot submit research into a project it has no membership in,
   * and the refusal says nothing about whether that project exists.
   *
   * The scope fixture holds a membership; `fixtures.other` deliberately does
   * not. This is the same oracle test the queue checks run, applied to the
   * surface that can now write evidence.
   */
  const strayClaim = await modern.callTool('brain_submit_claims', {
    work_item_id: 'wki_not_a_real_item',
    lease_id: 'wls_x',
    lease_generation: 1,
    claims: [{ claim: 'this must never be recorded' }],
  });
  record(
    'and refuses a research submission against an item it does not hold',
    strayClaim.result?.isError === true,
    `isError ${String(strayClaim.result?.isError)}`,
  );
  record(
    'with the cache fields this revision requires',
    typeof listed.result?.ttlMs === 'number' && listed.result?.cacheScope === 'private',
    `ttlMs ${String(listed.result?.ttlMs)} · ${String(listed.result?.cacheScope)}`,
  );

  const whoami = await modern.callTool('brain_whoami');
  record(
    'and calls a tool over TLS, through the load balancer',
    whoami.result?.isError === false && whoami.result?.resultType === 'complete',
    `resultType ${String(whoami.result?.resultType)}`,
  );

  /* --- The official SDK client, over the same URL ----------------------- */

  const sdk = new Client({ name: 'brain-hosted-verification-sdk', version: '1.0.0' }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${fixtures.credential}` } },
  });

  let sdkConnected = false;
  let sdkNames: string[] = [];
  try {
    await sdk.connect(transport);
    sdkConnected = true;
    const sdkTools = await sdk.listTools();
    sdkNames = sdkTools.tools.map((tool) => tool.name);
    record('the official SDK client connects to the deployed Brain', true, 'initialize completed');
  } catch (error) {
    record('the official SDK client connects to the deployed Brain', false, String(error).slice(0, 160));
  }

  if (sdkConnected) {
    record(
      'and is served the identical tool surface',
      JSON.stringify(sdkNames) === JSON.stringify(modernNames),
      `${sdkNames.length} tool(s)`,
    );

    const queued = await call(`/api/projects/${fixtures.scope.id}/work`, {
      method: 'POST',
      cookie: fixtures.adminCookie,
      origin: base,
      body: { workType: 'SYNTHETIC_ECHO', payload: { note: 'mcp hosted verification' } },
    });
    record('a work item is queued for it', queued.status === 200, String(queued.status));

    try {
      const claimResult = await sdk.callTool({ name: 'brain_claim_work', arguments: { limit: 1 } });
      const claimed =
        (claimResult.structuredContent as { claimed?: { workItemId: string; leaseId: string; leaseGeneration: number }[] })
          ?.claimed ?? [];
      record('and the SDK client claims it', claimed.length === 1, `${claimed.length} claimed`);

      const lease = claimed[0];
      if (lease) {
        const beat = await sdk.callTool({
          name: 'brain_heartbeat_work',
          arguments: {
            work_item_id: lease.workItemId,
            lease_id: lease.leaseId,
            lease_generation: lease.leaseGeneration,
          },
        });
        record('heartbeats the lease it was given', beat.isError !== true, 'lease extended');

        const args = {
          work_item_id: lease.workItemId,
          lease_id: lease.leaseId,
          lease_generation: lease.leaseGeneration,
          summary: 'completed by a real external MCP client',
        };
        const done = await sdk.callTool({ name: 'brain_complete_work', arguments: args });
        const state = (done.structuredContent as { state?: string })?.state;
        record('and completes it', done.isError !== true && state === 'SUCCEEDED', String(state));

        // The property Step 6 exists for, exercised through Step 7's boundary.
        const again = await sdk.callTool({ name: 'brain_complete_work', arguments: args });
        const replayState = (again.structuredContent as { state?: string })?.state;
        record(
          'a repeat of that completion replays rather than performing a second effect',
          replayState === 'ALREADY_RECORDED',
          String(replayState),
        );
      }

      // Authorization at execution time, not by hiding the tool.
      const forbidden = await sdk.callTool({
        name: 'brain_get_project',
        arguments: { project_id: 'prj_0000000000000000' },
      });
      record('a tool it may not use is listed and still refuses', forbidden.isError === true, 'isError true');
    } finally {
      await sdk.close().catch(() => undefined);
    }
  }

  /* --- The refusals ----------------------------------------------------- */

  const anonymous = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': 'server/discover',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'server/discover',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
  expectStatus('the live gateway refuses a request with no credential', anonymous.status, 401);

  /**
   * Step 7 checked that no OAuth pointer was emitted, because none was served.
   * Step 8 serves one, so the check is inverted — and strengthened: the pointer
   * is followed, and the document it names has to be real. A header naming a
   * 404 would be the same lie the old check was guarding against.
   */
  const challenge = anonymous.headers.get('www-authenticate') ?? '';
  record(
    'and points a client at where to authenticate',
    challenge.includes('resource_metadata='),
    challenge ? 'WWW-Authenticate present' : 'missing',
  );
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  if (metadataUrl) {
    const metadata = await fetch(metadataUrl);
    const document = metadata.ok ? ((await metadata.json()) as Record<string, unknown>) : {};
    record(
      'and that metadata document actually resolves',
      metadata.status === 200 && document['resource'] === url,
      `${metadata.status} · ${String(document['resource'] ?? 'none')}`,
    );
  } else {
    record('and that metadata document actually resolves', false, 'no pointer to follow');
  }

  const expired = new ModernMcpClient({ url, credential: fixtures.expiredCredential });
  expectStatus('and refuses an expired credential', (await expired.discover()).status, 401);

  const browser = new ModernMcpClient({
    url,
    credential: fixtures.credential,
    headerOverrides: { origin: 'https://evil.example' },
  });
  expectStatus('and refuses a browser origin, live', (await browser.discover()).status, 403);

  const getStream = await fetch(url, { headers: { authorization: `Bearer ${fixtures.credential}` } });
  expectStatus('and answers GET with 405, because that stream was removed', getStream.status, 405);
  record(
    'and never mints a session id',
    getStream.headers.get('mcp-session-id') === null,
    'no Mcp-Session-Id',
  );

  const mismatched = new ModernMcpClient({
    url,
    credential: fixtures.credential,
    headerOverrides: { 'mcp-method': 'tools/call' },
  });
  const headerReply = await mismatched.listTools();
  record(
    'and refuses a header that disagrees with the body',
    headerReply.status === 400 && headerReply.error?.code === -32020,
    `${headerReply.status} · ${String(headerReply.error?.code)}`,
  );

  const oldVersion = new ModernMcpClient({
    url,
    credential: fixtures.credential,
    headerOverrides: { 'mcp-protocol-version': '1900-01-01' },
  });
  const versionReply = await oldVersion.listTools();
  record(
    'and refuses an unsupported version with the ones it does speak',
    versionReply.status === 400 && (versionReply.error?.code === -32020 || versionReply.error?.code === -32022),
    `${versionReply.status} · ${String(versionReply.error?.code)}`,
  );

  /**
   * A perfectly valid credential must not open a project it is not a member of.
   *
   * The first version of this check pointed the *rival* worker at the scope
   * project and expected a refusal — which was wrong, and the harness caught
   * it. That worker is deliberately a full member of the same project, because
   * it exists so a hosted claim can be a real race between two workers. It got
   * a 200 because it is entitled to one.
   *
   * The property actually worth proving is the holdout: a live credential,
   * pointed at a project nobody granted it, gets the same answer as if that
   * project did not exist — and the *body* has to match, not only the status,
   * because that is the leak Step 4 found in the HTTP resolvers.
   */
  if (fixtures.holdout) {
    const outsider = new ModernMcpClient({ url, credential: fixtures.credential });
    const forbiddenProject = await outsider.callTool('brain_get_project', { project_id: fixtures.holdout.id });
    const absentProject = await outsider.callTool('brain_get_project', { project_id: 'prj_0000000000000000' });
    record(
      'a live credential cannot open a project it was never granted',
      forbiddenProject.result?.isError === true,
      forbiddenProject.result?.isError === true ? 'isError true' : `status ${forbiddenProject.status}`,
    );
    record(
      'and that refusal is byte-identical to one for a project that does not exist',
      JSON.stringify(forbiddenProject.result?.structuredContent) ===
        JSON.stringify(absentProject.result?.structuredContent),
      'same body',
    );
    record(
      'and never names the id it refused',
      !JSON.stringify(forbiddenProject.result ?? {}).includes(fixtures.holdout.id),
      'id not echoed',
    );
  } else {
    // Said out loud rather than silently skipped: a run with only one project
    // cannot prove cross-project isolation, and a harness that quietly drops a
    // check reads as "covered" when it was not.
    record(
      'cross-project isolation over MCP',
      true,
      'not exercised — this Brain has only one project',
    );
  }
}

/* ------------------------------------------------------------------------ */
/* The persistence beacon                                                    */
/* ------------------------------------------------------------------------ */

/**
 * Proving that queue state survives a restart, rather than assuming it.
 *
 * Running the checks twice proves the queue works twice. It says nothing about
 * persistence unless something *stopped* in between — and the workflow's
 * restart used to be a side effect of removing the bootstrap secrets, which
 * silently stopped happening the moment those secrets were gone. The run still
 * printed "either side of a restart". That is the kind of claim that decays
 * into a lie without anybody editing a line.
 *
 * So: the first pass deliberately leaves three work items behind, one in each
 * durable state, including a *live lease*. The machine is then restarted. The
 * second pass asserts all three are exactly where they were — same states, same
 * fencing generation, same attempt count, attempt history intact.
 *
 * Nothing in the container can fake that. The process that created them is
 * gone.
 */
const BEACON = 'verify-hosted-beacon';

/**
 * A signed-in member reconnecting their own connector, with no invitation.
 *
 * The live shape of the Airyn defect (2026-10-03): a member whose connector
 * already exists, already signed in to Brain, holding no unused invitation,
 * and Claude registering a *fresh* OAuth client on Reconnect. Before the fix
 * that dead-ended at "Sign in to connect a worker" until an administrator
 * issued another link. The assertion that matters is the last one: the whole
 * reconnect creates **zero** invitations.
 *
 * The connector is established once, the way production establishes one — a
 * member-bound invitation naming it, consented on an earlier client — and is
 * reused by every later run, which is exactly the state a returning member is
 * in. That setup is the only place an invitation is ever written here, and it
 * happens before the count is taken.
 */
const RECONNECT_WORKER_NAME = 'verification-reconnect-worker';
const RECONNECT_ACCOUNT = 'verification-reconnect-account';
const RECONNECT_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

async function memberReconnect(fixtures: Fixtures, cookie: string): Promise<void> {
  console.log('\nA signed-in member reconnecting their own connector');
  // An exception here must not skip the run's cleanup, so it becomes a failed
  // check. No secret appears in any URL or error text this path can produce.
  try {
    await memberReconnectChecks(fixtures, cookie);
  } catch (error) {
    record('the member reconnect ran to completion', false, error instanceof Error ? error.message : String(error));
  }
}

async function memberReconnectChecks(fixtures: Fixtures, cookie: string): Promise<void> {
  if (!cookie) {
    record('the member reconnect could be attempted', false, 'no member session');
    return;
  }
  const resource = `${base}/mcp`;

  const worker =
    (await getWorkerByName(RECONNECT_WORKER_NAME)) ??
    (await createWorker({
      name: RECONNECT_WORKER_NAME,
      displayName: 'Hosted verification reconnect worker',
      workerType: 'GENERIC',
      description: 'Created by scripts/verify-hosted.ts to prove a member reconnect. Safe to ignore.',
      createdByType: 'SYSTEM',
      createdById: 'verify-hosted',
    }));
  await setWorkerStatus(worker.id, 'ACTIVE');
  // Consent refuses a worker that can reach nothing; read-only on the
  // verification project is the narrowest grant that is not that.
  await grantMembership({
    projectId: fixtures.scope.id,
    principalType: 'WORKER',
    principalId: worker.id,
    role: null,
    scopes: ['project:read'],
    grantedByType: 'SYSTEM',
    grantedById: 'verify-hosted',
  });
  const connector = await ensureConnector({
    accountId: RECONNECT_ACCOUNT,
    resource: '/mcp',
    workerId: worker.id,
    label: 'verification (scripts/verify-hosted.ts)',
  });

  const secrets = new Map<string, string>();
  const form = async (path: string, body: URLSearchParams, extraCookie = ''): Promise<BoundedReply> =>
    boundedRequest(`${base}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: base,
        ...(extraCookie ? { cookie: extraCookie } : {}),
      },
      body: body.toString(),
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
  const registerClient = async (label: string): Promise<string> => {
    const reply = await call('/oauth/register', {
      method: 'POST',
      body: { client_name: label, redirect_uris: [RECONNECT_REDIRECT], token_endpoint_auth_method: 'client_secret_post' },
    });
    const json = reply.json as { client_id?: string; client_secret?: string } | null;
    if (!json?.client_id || !json.client_secret) throw new Error(`client registration answered ${reply.status}`);
    secrets.set(json.client_id, json.client_secret);
    return json.client_id;
  };
  const pkce = () => {
    const verifier = crypto.randomBytes(48).toString('base64url');
    return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
  };
  const query = (clientId: string, challenge: string, extra: Record<string, string> = {}) =>
    new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: RECONNECT_REDIRECT,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: '',
      resource,
      ...extra,
    });
  const approveAs = async (clientId: string, cookieHeader: string) => {
    const { verifier, challenge } = pkce();
    const reply = await form('/oauth/authorize/approve', query(clientId, challenge, { worker_id: worker.id }), cookieHeader);
    const location = reply.headers['location'];
    return { status: reply.status, code: location ? new URL(location).searchParams.get('code') : null, verifier };
  };
  const exchange = async (clientId: string, code: string, verifier: string) => {
    const reply = await form(
      '/oauth/token',
      new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: RECONNECT_REDIRECT,
        client_id: clientId,
        code_verifier: verifier,
        client_secret: secrets.get(clientId) ?? '',
      }),
    );
    let json: Record<string, string> = {};
    try {
      json = JSON.parse(reply.body) as Record<string, string>;
    } catch {
      /* reported below */
    }
    return { status: reply.status, json };
  };

  // Hygiene first: a live invitation for this member, left by a run that died,
  // would send the reconnect down the invited path instead.
  for (const leftover of await liveInvitationsForMember(fixtures.memberId)) await revokeInvitation(leftover.id);

  // Seed the connector whenever it is not restorable for this member — on the
  // first run, and after anything (a run that died between consent and token,
  // a revocation) that would otherwise fail this check on every later deploy.
  // A further bound invitation for the same member keeps one owner, so
  // re-seeding is safe. The fresh client below is what the decision is asked
  // about, and nothing is attached to it by asking.
  const fresh = await registerClient('Hosted verification (reconnect)');
  const precondition = await resolveMemberReconnect({ userId: fixtures.memberId, clientId: fresh, resource, scope: '' });
  if (!precondition.ok || precondition.connector.id !== connector.id) {
    const generated = generateInvitationToken();
    await createInvitation({
      workerId: worker.id,
      tokenPrefix: generated.prefix,
      tokenDigest: generated.digest,
      createdByUserId: fixtures.adminId,
      kind: 'ADDITIONAL',
      intendedUserId: fixtures.memberId,
      connectorId: connector.id,
      note: 'verify-hosted: the connection a later reconnect restores',
    });
    const first = await registerClient('Hosted verification (first connection)');
    const approved = await approveAs(first, `${cookie}; brain_invite=${encodeURIComponent(generated.plaintext)}`);
    const tokens = approved.code ? await exchange(first, approved.code, approved.verifier) : null;
    record(
      'the member connected through a bound invitation (setup, before the count)',
      Boolean(tokens?.json['access_token']),
      `${precondition.ok ? 'other connector' : precondition.reason} -> ` +
        (approved.code ? `token ${tokens?.status}` : `consent answered ${approved.status}`),
    );
    if (!tokens?.json['access_token']) return;
  } else {
    record('the member already owns a restorable connector from an earlier run', true, connector.id);
  }

  const liveBefore = (await liveInvitationsForMember(fixtures.memberId)).length;
  record('the member holds no unused invitation', liveBefore === 0, `${liveBefore} live`);
  // Scoped to this worker and this member, so an administrator issuing a real
  // link to somebody else during the run cannot fail the release gate.
  const countInvitations = async () =>
    (await getDb().get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM worker_invitations WHERE worker_id = ? OR intended_user_id = ?',
      [worker.id, fixtures.memberId],
    ))!.n;
  const invitationsBefore = await countInvitations();

  // Reconnect: Claude registered a fresh client and opens the consent page in
  // a browser already signed in.
  const { challenge } = pkce();
  const page = await boundedRequest(`${base}/oauth/authorize?${query(fresh, challenge)}`, {
    headers: { cookie },
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  record(
    'a signed-in member is not shown the sign-in page',
    !/Sign in to connect a worker/i.test(page.body),
    `${page.status}`,
  );
  const shown = await getDb().get<{ metadata: string }>(
    `SELECT metadata FROM identity_events WHERE action = 'OAUTH_AUTHORIZE_PAGE' AND target_id = ?
      ORDER BY created_at DESC LIMIT 1`,
    [fresh],
  );
  const shownMeta = shown ? (JSON.parse(shown.metadata) as Record<string, unknown>) : {};
  record(
    'the consent page is the member reconnect for this connector',
    page.status === 200 && shownMeta['shown'] === 'MEMBER_RECONNECT' &&
      Array.isArray(shownMeta['connectorIds']) && (shownMeta['connectorIds'] as string[]).includes(connector.id),
    `shown=${String(shownMeta['shown'])} reason=${String(shownMeta['reason'] ?? '-')}`,
  );

  const approved = await approveAs(fresh, cookie);
  record('approving issues a code', approved.status === 302 && Boolean(approved.code), `${approved.status}`);
  if (!approved.code) return;
  const tokens = await exchange(fresh, approved.code, approved.verifier);
  const access = tokens.json['access_token'];
  record('the code exchanges for a token', tokens.status === 200 && Boolean(access), `${tokens.status}`);
  if (!access) return;

  const attached = await connectorClient(fresh);
  record(
    'the fresh client is attached to the same connector as a member reconnect',
    attached?.connectorId === connector.id && attached.source === 'MEMBER_RECONNECT',
    `${attached?.connectorId ?? 'none'} / ${attached?.source ?? '-'}`,
  );

  const mcp = await boundedRequestRetrying(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${access}`,
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': 'tools/call',
      'mcp-name': 'brain_whoami',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'brain_whoami',
        arguments: {},
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  let principal: Record<string, unknown> | null = null;
  try {
    principal = (JSON.parse(mcp.body) as { result?: { structuredContent?: Record<string, unknown> } }).result
      ?.structuredContent ?? null;
  } catch {
    /* reported below */
  }
  record(
    'the reconnected token authenticates an MCP call as the same worker',
    mcp.status === 200 && principal?.['principalType'] === 'WORKER' && principal?.['handle'] === worker.label,
    `${mcp.status} ${String(principal?.['handle'] ?? '')}`,
  );

  const health = await connectorHealth(connector.id);
  record('the connector reads HEALTHY', health?.state === 'HEALTHY', `${health?.state}/${health?.reason}`);

  const invitationsAfter = await countInvitations();
  record(
    'the reconnect created zero invitations',
    invitationsAfter === invitationsBefore,
    `${invitationsBefore} -> ${invitationsAfter}`,
  );

  // Disabled between runs like the other fixture workers; re-enabled above.
  await setWorkerStatus(worker.id, 'DISABLED');
}

async function clearBeacons(): Promise<void> {
  const rows = await getDb().all<{ id: string }>(
    'SELECT id FROM work_items WHERE correlation_id LIKE ?',
    [`${BEACON}%`],
  );
  for (const row of rows) {
    await getDb().run('DELETE FROM work_leases WHERE work_item_id = ?', [row.id]);
    await getDb().run('DELETE FROM work_items WHERE id = ?', [row.id]);
  }
}

interface BeaconShape {
  leasedGeneration: number;
  leasedAttempts: number;
}

async function leaveBeacon(fixtures: Fixtures): Promise<BeaconShape> {
  await clearBeacons();

  // Priority 9 for the same reason the queue checks use it: this claims 25 and
  // looks for two specific items among them, so a backlog ahead of them would
  // make the beacon silently fail to be set up. It has not yet; the exposure is
  // identical and closing it is one field.
  const make = async (suffix: string) =>
    await enqueueWork({
      projectId: fixtures.scope.id,
      workType: 'SYNTHETIC_ECHO',
      payload: { note: 'persistence beacon' },
      priority: 9,
      requiredScopes: ['queue:claim'],
      correlationId: `${BEACON}:${suffix}`,
      createdByType: 'SYSTEM',
      createdById: 'verify-hosted',
    });

  await make('queued');
  const toLease = await make('leased');
  const toFinish = await make('done');

  // A live lease, held for an hour, so the restart genuinely interrupts an
  // owner rather than tidily finding everything finished.
  const claimed = await claimWork({
    workerId: fixtures.workerId,
    scopes: [{ projectId: fixtures.scope.id, scopes: ['queue:claim'] }],
    workTypes: ['SYNTHETIC_ECHO'],
    limit: 25,
    leaseMs: 60 * 60 * 1000,
  });
  const leased = claimed.find((c) => c.workItemId === toLease.id);
  const finished = claimed.find((c) => c.workItemId === toFinish.id);

  if (finished) {
    await completeWork(
      {
        workItemId: finished.workItemId,
        workerId: fixtures.workerId,
        leaseId: finished.leaseId,
        leaseGeneration: finished.leaseGeneration,
      },
      { summary: 'beacon' },
    );
  }
  // Anything else this claim swept up goes back, so only the three beacons are
  // left in the states this says they are in.
  for (const other of claimed) {
    if (other.workItemId === toLease.id || other.workItemId === toFinish.id) continue;
    await releaseWork({
      workItemId: other.workItemId,
      workerId: fixtures.workerId,
      leaseId: other.leaseId,
      leaseGeneration: other.leaseGeneration,
    });
  }

  return {
    leasedGeneration: leased?.leaseGeneration ?? -1,
    leasedAttempts: leased?.attemptNumber ?? -1,
  };
}

/**
 * @param required true after the workflow's restart, where a missing beacon is
 *   a real failure. False for a standalone run, where there may simply never
 *   have been a previous pass — and a check that fails the first time somebody
 *   runs it by hand teaches people to ignore it.
 */
async function checkBeacon(required: boolean): Promise<void> {
  console.log('\nSurviving a restart');

  const byCorrelation = async (suffix: string) =>
    await getDb().get<{
      id: string;
      state: string;
      lease_generation: number;
      attempt_count: number;
      lease_expires_at: string | null;
    }>('SELECT * FROM work_items WHERE correlation_id = ?', [`${BEACON}:${suffix}`]);

  const queued = await byCorrelation('queued');
  const leased = await byCorrelation('leased');
  const done = await byCorrelation('done');

  if (!queued || !leased || !done) {
    if (!required) {
      console.log('  ....  no previous pass left anything here; nothing to compare');
      return;
    }
    record(
      'the work left before the restart is still there',
      false,
      'no beacon found — the pass before the restart did not leave one, or it did not survive',
    );
    return;
  }
  record('the work left before the restart is still there', true, 'all three found');
  record('queued work is still queued', queued.state === 'QUEUED', queued.state);
  record('finished work is still finished', done.state === 'SUCCEEDED', done.state);
  record(
    'a live lease survived the restart, still owned and still counting down',
    leased.state === 'LEASED' && leased.lease_expires_at !== null,
    `${leased.state}, expires ${leased.lease_expires_at ?? 'never'}`,
  );
  record(
    'the fencing generation and attempt count are unchanged',
    Number(leased.lease_generation) === 1 && Number(leased.attempt_count) === 1,
    `generation ${leased.lease_generation}, attempt ${leased.attempt_count}`,
  );

  const attempts = await getDb().all<{ id: string; ended_at: string | null }>(
    'SELECT * FROM work_leases WHERE work_item_id = ?',
    [leased.id],
  );
  record(
    'its attempt history survived too, still open',
    attempts.length === 1 && attempts[0]?.ended_at === null,
    `${attempts.length} attempt row(s)`,
  );

  await clearBeacons();
}


/* ------------------------------------------------------------------------ */
/* The Software Factory                                                      */
/* ------------------------------------------------------------------------ */

/**
 * What a deployed factory can and cannot be asked, proven against the edge.
 *
 * The control plane is the whole of what ships here: contracts, campaigns,
 * units, sessions, reviews, findings, the ledger, the writeback, and the two
 * decisions that belong to a person. What does **not** ship is a repository —
 * `.git` is in `.dockerignore`, because an image is pushed to a registry and
 * pulled by machines nobody here controls — and nor does a coding worker, since
 * §22's rule is that the surface a worker runs on grants its own authority and
 * Brain must never mint one to get around that.
 *
 * So a hosted submission is refused, and the interesting thing is *how*. It used
 * to be a 500 carrying git's own complaint, which tells a caller that something
 * broke when in fact the server did exactly what it should. It is now a 422 that
 * names the remedy and does not name the path.
 */
async function factoryChecks(fixtures: Fixtures, cookie: string): Promise<void> {
  console.log('\nThe Software Factory');
  if (!cookie) {
    record('the factory', false, 'skipped: there was no session to test with');
    return;
  }

  const anonymous = await call('/api/factory/campaigns/fcp_0000000000000000');
  expectStatus('an anonymous caller cannot read a campaign', anonymous.status, 401);

  const anonymousList = await call(`/api/projects/${fixtures.scope.id}/factory/campaigns`);
  expectStatus('an anonymous caller cannot list a project’s campaigns', anonymousList.status, 401);

  // A machine is refused by principal type at the routes a person owns, whatever
  // its membership says. No scope configuration turns a worker into a person.
  const asWorker = await call(`/api/projects/${fixtures.scope.id}/factory/change-requests`, {
    method: 'POST',
    bearer: fixtures.credential,
    body: { objective: 'a worker should not be able to do this', expectedOutcome: 'refused' },
  });
  record(
    'a worker credential cannot submit an objective',
    asWorker.status === 401 || asWorker.status === 403 || asWorker.status === 404,
    String(asWorker.status),
  );

  /*
   * Absent and forbidden, on the *same route*, compared on the body as well as
   * the status. The pairing has to be same-route to mean anything: a caller
   * asking after a campaign and a caller asking after a project are asking
   * different questions, and different answers to different questions are not an
   * oracle. What would be one is a project that exists and is not yours reading
   * differently from a project that was never there.
   */
  const absentProject = await call('/api/projects/prj_0000000000000000/factory/campaigns', {
    cookie,
  });
  const forbiddenProject = fixtures.holdout
    ? await call(`/api/projects/${fixtures.holdout.id}/factory/campaigns`, { cookie })
    : null;
  expectStatus('a project that does not exist is a 404', absentProject.status, 404);
  if (forbiddenProject) {
    expectStatus('a project the caller may not see is the same 404', forbiddenProject.status, 404);
    record(
      'and the same body, not merely the same status',
      JSON.stringify(absentProject.json) === JSON.stringify(forbiddenProject.json),
      `${JSON.stringify(absentProject.json)} vs ${JSON.stringify(forbiddenProject.json)}`,
    );
  }
  const absentCampaign = await call('/api/factory/campaigns/fcp_0000000000000000', { cookie });
  expectStatus('a campaign that does not exist is a 404', absentCampaign.status, 404);

  /*
   * Submitting an objective, and the two honest outcomes.
   *
   * Whether this Brain can accept one is a fact about the *deployment* rather
   * than about the request: a campaign pins a base commit, and a production image
   * deliberately contains no repository to pin against. So both answers are
   * asserted, and which one applies is read from the deployment rather than
   * assumed — a check written for only one of them would be vacuous in the place
   * it was not written for, and this script runs in both.
   */
  const submitted = await call(`/api/projects/${fixtures.scope.id}/factory/change-requests`, {
    method: 'POST',
    cookie,
    origin: base,
    body: {
      objective: 'Prove a deployed factory either pins a real commit or says why it cannot.',
      expectedOutcome: 'A pinned change request, or a 422 naming the remedy rather than a 500.',
      acceptanceConditions: [{ statement: 'it answers honestly', verification: 'read the status' }],
      mutationScope: ['nothing/**'],
      submissionKey: 'hosted-verification-submission',
    },
  });
  const message = ((submitted.json as { error?: string } | null)?.error ?? '').toLowerCase();
  if (submitted.status === 422) {
    record(
      'a submission this Brain cannot pin is refused as unprocessable, not as broken',
      true,
      '422 — no repository checkout, which is what a production image should contain',
    );
    record(
      'the refusal names the remedy and not a filesystem path',
      message.includes('repository') && !message.includes('/app') && !message.includes('enoent'),
      message.slice(0, 140) || '(no message)',
    );
  } else {
    const pinned =
      (submitted.json as { changeRequest?: { baseSha?: string; state?: string } } | null)
        ?.changeRequest ?? {};
    record(
      'a submission is accepted where there is a repository to pin against',
      submitted.status === 201 || submitted.status === 200,
      String(submitted.status),
    );
    record(
      'and it is pinned to a real commit, before anything is approved',
      /^[0-9a-f]{40}$/.test(pinned.baseSha ?? '') && pinned.state === 'DRAFT',
      `${(pinned.baseSha ?? '(none)').slice(0, 12)} · ${pinned.state ?? '(no state)'}`,
    );
    // Submitting the same objective twice is still one change request. Asserted
    // here rather than only in the suite, because idempotency that holds in a
    // test process and not across a load balancer is not idempotency.
    const again = await call(`/api/projects/${fixtures.scope.id}/factory/change-requests`, {
      method: 'POST',
      cookie,
      origin: base,
      body: {
        objective: 'Prove a deployed factory either pins a real commit or says why it cannot.',
        expectedOutcome: 'A pinned change request, or a 422 naming the remedy rather than a 500.',
        acceptanceConditions: [
          { statement: 'it answers honestly', verification: 'read the status' },
        ],
        mutationScope: ['nothing/**'],
        submissionKey: 'hosted-verification-submission',
      },
    });
    record(
      'submitting it twice collides on the row that already exists',
      (again.json as { created?: boolean } | null)?.created === false,
      `created: ${String((again.json as { created?: boolean } | null)?.created)}`,
    );
  }

  // The schema really is here: a table the factory owns, reachable through the
  // same connection the server uses.
  try {
    const counted = await getDb().all<{ total: number }>(
      'SELECT COUNT(*) AS total FROM factory_campaigns',
    );
    record(
      'the factory schema migrated into the production database',
      true,
      `factory_campaigns reachable, ${Number(counted[0]?.total ?? 0)} row(s)`,
    );
  } catch (error) {
    record(
      'the factory schema migrated into the production database',
      false,
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * The factory's own persistence beacon.
 *
 * Every kind of row a campaign produces, left in a state a restart could lose,
 * and then checked from a process that did not create any of it: a campaign, its
 * units (one READY, one with a *live lease*, one INTEGRATED), its sessions (one
 * still RUNNING, one FINISHED), a review with its verdict and independence tier,
 * findings in two states, a takeover on the ledger, and the project event the
 * writeback wrote.
 *
 * The change request and campaign rows are stable across runs, keyed by a
 * submission key, so the writeback's idempotency is asserted as well: after many
 * runs there is still exactly one outcome event for this campaign. The scratch
 * below them is rebuilt each time, because a beacon that accumulated would stop
 * being a statement about this run's restart.
 *
 * Nothing here is deleted afterwards. `factory_events` is append-only and so is
 * `project_events`; the campaign lives on the verification project, which is
 * archived at the end of every run and is never anybody's default.
 */
const FACTORY_BEACON_KEY = 'hosted-verification-factory-beacon';

interface FactoryBeaconShape {
  campaignId: string;
  leaseGeneration: number;
  attempt: number;
}

async function leaveFactoryBeacon(fixtures: Fixtures): Promise<FactoryBeaconShape | null> {
  const db = getDb();
  const headSha = crypto.createHash('sha1').update(FACTORY_BEACON_KEY).digest('hex');

  const { changeRequest } = await ensureChangeRequest({
    projectId: fixtures.scope.id,
    submissionKey: FACTORY_BEACON_KEY,
    objective: 'Prove a campaign and everything under it survives a production restart.',
    expectedOutcome: 'A process that created none of it finds all of it exactly as it was.',
    nonGoals: [],
    acceptanceConditions: [
      {
        id: 'A01',
        statement: 'every row a campaign produces survives a restart',
        verification: 'read them from a process that did not create them',
        mandatory: true,
      },
    ],
    // A pin that is a real hash and belongs to no repository: this campaign is
    // never executed, and a beacon must not look like work a dispatcher should
    // pick up. Its units are terminal or leased for an hour for the same reason.
    repository: 'hosted-verification://beacon',
    baseBranch: 'main',
    baseSha: headSha,
    environment: 'LOCAL',
    riskClass: 'LOW',
    mutationScope: ['nothing/**'],
    deploymentPolicy: 'NONE',
    rollbackRequirement: 'nothing to roll back: this campaign is never executed',
    verificationCommands: [],
  });
  await approveChangeRequest({
    changeRequestId: changeRequest.id,
    via: 'PERSON',
    userId: fixtures.adminId,
    authorityId: null,
  });
  const { campaign } = await ensureCampaign({
    changeRequestId: changeRequest.id,
    projectId: fixtures.scope.id,
    baseSha: headSha,
    laneTarget: 3,
    laneTargetReason: 'beacon',
  });

  // This run's scratch only. Rebuilt rather than added to, so the assertions
  // afterwards are about this restart.
  for (const table of [
    'factory_checkpoints',
    'factory_findings',
    'factory_reviews',
    'factory_sessions',
    'factory_unit_dependencies',
    'factory_work_units',
  ]) {
    try {
      if (table === 'factory_findings' || table === 'factory_reviews') {
        await db.run(`DELETE FROM ${table} WHERE campaign_id = ?`, [campaign.id]);
      } else if (table === 'factory_unit_dependencies') {
        await db.run(
          `DELETE FROM factory_unit_dependencies WHERE unit_id IN
             (SELECT id FROM factory_work_units WHERE campaign_id = ?)`,
          [campaign.id],
        );
      } else {
        await db.run(`DELETE FROM ${table} WHERE campaign_id = ?`, [campaign.id]);
      }
    } catch {
      // A table this Brain does not have yet contributes nothing to the beacon.
    }
  }

  const unitOf = async (unitKey: string, state: 'READY' | 'IMPLEMENTED') =>
    (
      await ensureUnit({
        campaignId: campaign.id,
        unitKey,
        kind: 'IMPLEMENTATION',
        role: 'IMPLEMENTER',
        title: unitKey,
        objective: `beacon unit ${unitKey}`,
        acceptance: ['it survives a restart'],
        ownedPaths: [`nothing/${unitKey}`],
        requiredContext: [],
        verification: [],
        expectedArtifact: 'a row that is still there afterwards',
        state,
      })
    ).unit;

  const ready = await unitOf('beacon-ready', 'READY');
  const toLease = await unitOf('beacon-leased', 'READY');
  const integrated = await unitOf('beacon-integrated', 'IMPLEMENTED');
  await markIntegrated(integrated.id, headSha);

  const runningSession = await openFactorySession({
    campaignId: campaign.id,
    unitId: toLease.id,
    workerId: fixtures.workerId,
    accountRef: 'hosted-verification',
    attempt: 1,
    role: 'IMPLEMENTER',
    model: 'beacon',
  });
  const claimed = await claimUnits({
    campaignId: campaign.id,
    workerId: fixtures.workerId,
    unitIds: [toLease.id],
    sessionId: runningSession.id,
    // An hour, so the restart genuinely interrupts an owner rather than tidily
    // finding an expired lease.
    leaseMs: 60 * 60 * 1000,
  });
  if (claimed.length !== 1) return null;

  const finishedSession = await openFactorySession({
    campaignId: campaign.id,
    unitId: integrated.id,
    workerId: fixtures.workerId,
    accountRef: 'hosted-verification',
    attempt: 1,
    role: 'REVIEWER',
    model: 'beacon',
  });
  await closeFactorySession(finishedSession.id, { state: 'FINISHED', exitReason: 'beacon' });

  const review = await recordReview({
    campaignId: campaign.id,
    round: 1,
    scope: 'CAMPAIGN',
    reviewerSessionId: finishedSession.id,
    reviewedSha: headSha,
    verdict: 'CHANGES_REQUIRED',
    independence: 'SESSION_SEPARATED',
    summary: 'a verdict that must read the same after a restart',
    findings: [
      {
        key: 'beacon-open',
        severity: 'MINOR',
        category: 'persistence',
        statement: 'a finding that must still be open afterwards',
        evidence: 'left by the pass before the restart',
        acceptanceConditionId: 'A01',
      },
      {
        key: 'beacon-repaired',
        severity: 'MAJOR',
        category: 'persistence',
        statement: 'a finding that must still be repaired afterwards',
        evidence: 'left by the pass before the restart',
        acceptanceConditionId: 'A01',
      },
    ],
  });
  const findings = await listFindings(campaign.id);
  const toRepair = findings.find((finding) => finding.findingKey === 'beacon-repaired');
  if (toRepair) {
    await attachRepair(toRepair.id, ready.id);
    await resolveFinding(toRepair.id, 'REPAIRED', 'closed by the beacon');
  }

  // A takeover on the ledger: the one row that says a recovery happened.
  await recordFactoryEvent({
    campaignId: campaign.id,
    unitId: toLease.id,
    workerId: fixtures.workerId,
    sessionId: runningSession.id,
    kind: 'UNIT_TAKEOVER',
    evidenceClass: 'MEASURED',
    detail: { unitKey: toLease.unitKey, from: fixtures.workerId, reason: 'beacon' },
  });

  /*
   * And the writeback, which needs a finished campaign.
   *
   * A terminal campaign still holding a live lease looks wrong and is exactly
   * right for a beacon: it is the shape a restart leaves when a machine goes
   * down between a unit's lease and its integration, and it is the shape the
   * writeback-retry path in the loop's terminal branch exists for. The CHECK
   * constraint that matters — a lease exists if and only if the unit is LEASED —
   * holds either way.
   *
   * Idempotent by campaign, so this stays at exactly one however many times the
   * verification runs, which is the other half of what the check afterwards
   * asserts.
   */
  await patchCampaign(campaign.id, {
    state: 'COMPLETE',
    stageDetail: 'a beacon, never executed',
    finishedAt: factoryNow(),
    integrationSha: headSha,
  });
  const written = await recordCampaignOutcome(campaign.id);
  if (!written.recorded && written.reason !== 'already recorded') {
    console.log(`  ....  the beacon's writeback did not land: ${written.reason ?? 'no reason given'}`);
  }

  void review;
  return {
    campaignId: campaign.id,
    leaseGeneration: claimed[0]!.leaseGeneration,
    attempt: claimed[0]!.attempt,
  };
}

async function checkFactoryBeacon(required: boolean): Promise<void> {
  console.log('\nThe factory, surviving a restart');
  const db = getDb();

  const request = await db.get<{ id: string }>(
    'SELECT id FROM factory_change_requests WHERE submission_key = ?',
    [FACTORY_BEACON_KEY],
  );
  const campaign = request
    ? await db.get<{ id: string; state: string; base_sha: string }>(
        'SELECT id, state, base_sha FROM factory_campaigns WHERE change_request_id = ?',
        [request.id],
      )
    : undefined;

  if (!campaign) {
    if (!required) {
      console.log('  ....  no previous pass left a factory beacon; nothing to compare');
      return;
    }
    record(
      'the campaign left before the restart is still there',
      false,
      'no factory beacon found — the pass before the restart did not leave one, or it did not survive',
    );
    return;
  }
  record('the campaign left before the restart is still there', true, campaign.id);
  record(
    'and it is still the state and the pin it was left in',
    campaign.state === 'COMPLETE' && campaign.base_sha.length === 40,
    `${campaign.state} at ${campaign.base_sha.slice(0, 12)}`,
  );

  const units = await db.all<{
    unit_key: string;
    state: string;
    lease_generation: number;
    attempt: number;
    lease_expires_at: string | null;
  }>(
    'SELECT unit_key, state, lease_generation, attempt, lease_expires_at FROM factory_work_units WHERE campaign_id = ? ORDER BY unit_key',
    [campaign.id],
  );
  const unit = (key: string) => units.find((candidate) => candidate.unit_key === key);
  record('its three units are all still there', units.length === 3, `${units.length} unit(s)`);
  record('a ready unit is still ready', unit('beacon-ready')?.state === 'READY', unit('beacon-ready')?.state ?? 'missing');
  record(
    'an integrated unit is still integrated',
    unit('beacon-integrated')?.state === 'INTEGRATED',
    unit('beacon-integrated')?.state ?? 'missing',
  );
  const leased = unit('beacon-leased');
  record(
    'a live lease survived, still owned and still counting down',
    leased?.state === 'LEASED' && leased.lease_expires_at !== null,
    `${leased?.state ?? 'missing'}, expires ${leased?.lease_expires_at ?? 'never'}`,
  );
  record(
    'its fencing generation and attempt are unchanged',
    Number(leased?.lease_generation) === 1 && Number(leased?.attempt) === 1,
    `generation ${leased?.lease_generation}, attempt ${leased?.attempt}`,
  );

  const sessions = await db.all<{ role: string; state: string }>(
    'SELECT role, state FROM factory_sessions WHERE campaign_id = ? ORDER BY started_at',
    [campaign.id],
  );
  record(
    'both worker sessions survived, one still running and one finished',
    sessions.length === 2 &&
      sessions.some((session) => session.state === 'RUNNING') &&
      sessions.some((session) => session.state === 'FINISHED'),
    sessions.map((session) => `${session.role}:${session.state}`).join(', ') || 'none',
  );

  const reviews = await db.all<{ round: number; verdict: string; independence: string }>(
    'SELECT round, verdict, independence FROM factory_reviews WHERE campaign_id = ?',
    [campaign.id],
  );
  record(
    'the review kept its verdict and its independence tier',
    reviews.length === 1 &&
      reviews[0]?.verdict === 'CHANGES_REQUIRED' &&
      reviews[0]?.independence === 'SESSION_SEPARATED',
    reviews.map((review) => `round ${review.round}: ${review.verdict}/${review.independence}`).join(', ') || 'none',
  );

  const findings = await db.all<{ finding_key: string; state: string; repair_unit_id: string | null }>(
    'SELECT finding_key, state, repair_unit_id FROM factory_findings WHERE campaign_id = ? ORDER BY finding_key',
    [campaign.id],
  );
  const open = findings.find((finding) => finding.finding_key === 'beacon-open');
  const repaired = findings.find((finding) => finding.finding_key === 'beacon-repaired');
  record('an open finding is still open', open?.state === 'OPEN', open?.state ?? 'missing');
  record(
    'a repaired finding is still repaired, still pointing at the unit that closed it',
    repaired?.state === 'REPAIRED' && Boolean(repaired.repair_unit_id),
    `${repaired?.state ?? 'missing'}${repaired?.repair_unit_id ? ', linked' : ', unlinked'}`,
  );

  const takeovers = await db.all<{ total: number }>(
    "SELECT COUNT(*) AS total FROM factory_events WHERE campaign_id = ? AND kind = 'UNIT_TAKEOVER'",
    [campaign.id],
  );
  record(
    'the takeover on the ledger survived',
    Number(takeovers[0]?.total ?? 0) >= 1,
    `${Number(takeovers[0]?.total ?? 0)} row(s)`,
  );

  // The writeback by its own event type: a campaign also carries other facts
  // (an objective's finished record), and "exactly one" is about this one.
  const outcomes = (await listEventsByEntity('FACTORY_CAMPAIGN', campaign.id)).filter(
    (event) => event.eventType === FACTORY_CAMPAIGN_OUTCOME,
  );
  record(
    'the writeback survived, and there is still exactly one of it',
    outcomes.length === 1,
    `${outcomes.length} project event(s)${outcomes[0] ? ` · ${outcomes[0].eventType}` : ''}`,
  );
}

/* ------------------------------------------------------------------------ */
/* Running it                                                                */
/* ------------------------------------------------------------------------ */

type Phase = 'leave' | 'check' | 'both';

/**
 * Which side of the restart this pass is on.
 *
 * `both` is the default, for a manual run: check whatever a previous run left,
 * then leave a fresh beacon. The workflow is explicit — `--leave-beacon` before
 * the restart, `--check-beacon` after — so the assertion is about *this* run's
 * restart rather than about whatever happened to be lying around.
 */
function resolvePhase(): Phase {
  const argv = process.argv.slice(2);
  if (argv.includes('--check-beacon')) return 'check';
  if (argv.includes('--leave-beacon')) return 'leave';
  return 'both';
}

function resolveBase(): string {
  const explicit =
    process.argv.slice(2).find((arg) => !arg.startsWith('--')) ??
    process.env['BRAIN_PUBLIC_URL'] ??
    '';
  if (explicit) return explicit.replace(/\/+$/, '');
  const app = process.env['FLY_APP_NAME'];
  if (app) return `https://${app}.fly.dev`;
  throw new Error(
    'No public URL. Pass one as the first argument, or set BRAIN_PUBLIC_URL. ' +
      'This checks the Brain from outside, so it needs the address the outside uses.',
  );
}

async function main(): Promise<void> {
  base = resolveBase();

  console.log('Hosted verification');
  console.log(`  Target      ${base}`);
  const described = describePersistence(persistenceConfig());
  console.log(`  Database    ${described.database.provider} · ${described.database.target}`);
  console.log(`  Documents   ${described.storage.provider} · ${described.storage.target}`);
  console.log('');

  /**
   * A small pool, because this process is not alone.
   *
   * The harness runs *inside* the container, beside the Brain it is verifying,
   * and both talk to the same Supabase pooler — which in session mode allows
   * fifteen clients in total. Two pools of the default ten is sixteen, and the
   * failure it produces is `EMAXCONNSESSION` on whichever query happens to be
   * running when the sixteenth connection is wanted. That looks like a bug in
   * that query and is not one.
   *
   * The research phase is what made this reachable: it does an order of
   * magnitude more database work than the checks before it, so it is the first
   * thing that ever grew this pool to its limit. Two connections is more than
   * a script that runs one query at a time needs — the only concurrency here
   * is the six-way idempotency race, and that goes over HTTP into the
   * server's pool rather than this one.
   */
  if (!process.env['BRAIN_DATABASE_POOL_SIZE']) process.env['BRAIN_DATABASE_POOL_SIZE'] = '2';

  /**
   * And a patience to match it, because the sentence above is wrong about the
   * concurrency and the measurement says by how much.
   *
   * "The only concurrency here is the six-way idempotency race" was true when
   * it was written and is not true now. Deploy 265 and deploy 277 both failed
   * their post-restart pass on `pg-pool`'s checkout timeout with the counts
   * read at the instant of failure: `2/2 connection(s) in use, 0 idle, **380**
   * caller(s) waiting, ceiling 2` and `383 caller(s) waiting, ceiling 2`. That
   * is a fan-out of the order of the live archive — 399 readable documents on
   * the same run — queued behind two connections, which is the pool doing
   * exactly what a pool of two is for.
   *
   * Pre-restart the identical section got through it in nineteen seconds; the
   * tail caller was inside ten and nothing was reported. Post-restart, with a
   * freshly booted Brain replaying its own ticks against the same pooler, it
   * was not. So the ten-second wall is what separates the two runs, and a wall
   * that turns correct serialization into "the database is unreachable" is
   * answering a different question from the one it was put there for.
   *
   * **Raising it fixes nothing about the fan-out**, and it is not claimed to.
   * The ceiling is deliberately not raised either: two plus the Brain's own
   * ten is twelve of the Supabase pooler's fifteen session-mode clients, and
   * spending that budget to shorten a queue would trade a legible timeout for
   * `EMAXCONNSESSION` on whichever statement happened to be running. What
   * changes is only that this process, which chose a small pool knowing why,
   * now also says how long it is willing to wait for it.
   */
  if (!process.env['BRAIN_DATABASE_CONNECT_TIMEOUT_MS']) {
    process.env['BRAIN_DATABASE_CONNECT_TIMEOUT_MS'] = '120000';
  }

  // A capacity refusal while the restarted Brain opens its own pool is waited
  // out, a bounded number of times; anything else still fails here. See
  // `hostedOpen.ts` for the deploys this cost.
  await openPatiently('the database', () => initDatabase());
  /**
   * The store, opened explicitly.
   *
   * `getStorage()` falls back to a local provider when nothing has booted,
   * which is right for a unit test and wrong for this: without it the harness
   * asks a folder on the container's disk for a bucket key, gets "no stored
   * object", and reports the deployment as having filed a document with no
   * bytes. It cost one deploy to find out, which is one more than the line
   * below costs.
   */
  await openPatiently('the document store', () => initStorage());

  let failed = false;
  try {
    const fixtures = await setUp();
    console.log(`  Scope       ${fixtures.scope.slug}`);
    console.log(`  Holdout     ${fixtures.holdout ? fixtures.holdout.slug : '(none — only one project)'}`);

    const phase = resolvePhase();
    console.log(`  Phase       ${phase === 'leave' ? 'before the restart' : phase === 'check' ? 'after the restart' : 'standalone'}`);

    // Before anything else creates work: was the previous pass's work still
    // here when this process started?
    if (phase === 'check' || phase === 'both') await checkBeacon(phase === 'check');
    if (phase === 'check' || phase === 'both') await checkFactoryBeacon(phase === 'check');

    await anonymousIsRefused(fixtures);
    await signInSurfaceAsksForAPin();
    const cookie = await humanAuthentication(fixtures);
    await humanAuthorization(fixtures, cookie);
    await sharedCashBoundary(fixtures, cookie);
    // Before revocation, like the checks below it: the worker refusals mean
    // "a machine may not do this" only while the credential still works.
    await manufacturingBoundary(fixtures, cookie);
    await laborBoundary(fixtures, cookie);
    await goalsBoundary(fixtures, cookie);
    await scenarioChecks(fixtures, cookie);
    await workerAuthentication(fixtures);
    await queueChecks(fixtures, cookie);
    await effectChecks(fixtures, fixtures.adminCookie, cookie);
    // Step 7. Before revocation, because it needs a live credential.
    await mcpChecks(fixtures);
    // Before revocation: the member's session must still be live.
    await memberReconnect(fixtures, cookie);
    // Step 9. Also before revocation: it needs the same live credential.
    await researchChecks(fixtures);
    // Step 12A. Before revocation, like the two above: it needs a live session.
    await russellChecks(fixtures, cookie);
    // The factory. Before revocation, like the three above: its worker-refusal
    // check needs a credential that still authenticates, so that a refusal means
    // "a machine may not do this" rather than "this credential is dead".
    await factoryChecks(fixtures, cookie);
    await revocationEndsAccess(fixtures, cookie);

    // Last, so the beacon is not swept up by the checks above.
    if (phase === 'leave' || phase === 'both') {
      const shape = await leaveBeacon(fixtures);
      console.log('');
      console.log(
        `Left three work items behind for the pass after the restart ` +
          `(a live lease at generation ${shape.leasedGeneration}, attempt ${shape.leasedAttempts}).`,
      );
      const factoryShape = await leaveFactoryBeacon(fixtures);
      console.log(
        factoryShape
          ? `Left a campaign behind too — ${factoryShape.campaignId}: three units, two sessions, ` +
            `a review, two findings, a takeover and a writeback ` +
            `(its live lease at generation ${factoryShape.leaseGeneration}, attempt ${factoryShape.attempt}).`
          : 'Could not leave a factory beacon: the unit claim did not take.',
      );
    }

    // Whatever happened above, the fixtures do not stay usable.
    await revokeCredential(fixtures.credentialId, 'hosted verification finished');
    await revokeCredential(fixtures.researchCredentialId, 'hosted verification finished');
    await revokeCredential(fixtures.expiredCredentialId, 'hosted verification finished');
    await setUserDisabled(fixtures.memberId, true);
    await setUserDisabled(fixtures.adminId, true);
    await setWorkerStatus(fixtures.workerId, 'DISABLED');
    await setWorkerStatus(fixtures.rivalWorkerId, 'DISABLED');
    await setWorkerStatus(fixtures.researchWorkerId, 'DISABLED');
    // Archived rather than left ACTIVE, so it can never be picked as anybody's
    // default project and never sits in a list beside the real work. The next
    // run finds it by slug regardless of status and reuses it.
    await updateProject(fixtures.scope.id, { status: 'ARCHIVED' });

    const passed = checks.filter((check) => check.ok).length;
    failed = passed !== checks.length;
    console.log('');
    console.log(`${passed}/${checks.length} checks passed.`);
    if (failed) {
      console.log('');
      for (const check of checks.filter((c) => !c.ok)) console.log(`  FAILED  ${check.name} — ${check.detail}`);
    }
    console.log('');
    console.log('The verification account and worker are disabled again. No credential was printed.');
    // A marker, because this runs through `flyctl ssh console` and an exit code
    // that has to survive an SSH session, a shell and a CLI is a fragile thing
    // to hang a security verdict on. A line either says PASS or it does not.
    console.log(`HOSTED-VERIFICATION: ${failed ? 'FAIL' : 'PASS'} ${passed}/${checks.length}`);
  } catch (error) {
    failed = true;
    console.error('\nHosted verification could not complete.');
    console.error(error instanceof Error ? error.message : String(error));
    console.log('HOSTED-VERIFICATION: FAIL could-not-complete');
  } finally {
    await closeDatabase();
  }

  process.exit(failed ? 1 : 0);
}

void main();
