/**
 * The research packet, end to end, written as the ways it could lie.
 *
 * Step 9 gave a worker the ability to put research into the Brain. Every test
 * here is about a way that could go wrong quietly — a claim accepted without a
 * source, a fragment passing with its lanes uncovered, a report citing evidence
 * that was rejected, a second submission doubling a ledger, a plan starting
 * before anybody approved it.
 *
 * They run at the tool boundary rather than over HTTP, because what is under
 * test is the authorization, the gate and the idempotency rather than the
 * transport — `mcp.test.ts` and `oauth.test.ts` cover that. And they run
 * against whichever backend the suite is pointed at, because "the gate refuses
 * this" is a claim about a database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addDocument, freshProject, type TestProject } from './helpers.ts';
import { extractDocument } from '../server/services/documents/extraction.ts';
import { findTool } from '../server/mcp/tools.ts';
import { getDb } from '../server/db/database.ts';
import { createUser, createWorker, grantMembership } from '../server/repos/identity.ts';
import { bindRoutineWorker, createAccount, createRoutine } from '../server/repos/fleet.ts';
import { auditAdmission, lineageForWorker } from '../server/services/research/auditAdmission.ts';
import { createGoal, getReservation, reserve } from '../server/repos/russellAuthority.ts';
import { launchMission, linkMission, transitionMission } from '../server/repos/russellMissions.ts';
import { listWorkItemsForOrchestration } from '../server/repos/workQueue.ts';
import { citableClaims, laneShortFragments } from '../server/repos/research.ts';
import { createRun } from '../server/repos/runs.ts';
import {
  acceptedClaims,
  createFragments,
  createOrchestration,
  currentFragments,
  getFragment,
  getOrchestration,
  listClaims,
  listClaimsForFragment,
  listPasses,
} from '../server/repos/research.ts';
import {
  checkIndependence,
  lineageFromPasses,
} from '../server/services/research/independence.ts';
import {
  cancelWork,
  claimWork,
  completeWork,
  enqueueWork,
  getWorkItem,
  listWorkItems,
  releaseWork,
} from '../server/repos/workQueue.ts';
import { getProjectBySlug } from '../server/repos/projects.ts';
import { getDocument } from '../server/repos/documents.ts';
import { listAuditsByProject } from '../server/repos/audits.ts';
import { listEvents, recordEvent } from '../server/repos/events.ts';
import { parseAdversarialPass } from '../server/services/audit/schema.ts';
import { readObject } from '../server/services/storage.ts';
import { getStorage } from '../server/services/storage/index.ts';
import {
  createFixturePacket,
  FIXTURE_BANNER,
  FIXTURE_PROJECT_SLUG,
  runFixturePacket,
} from '../server/services/research/fixtures.ts';
import { advanceIdlePackets, advancePacket, approvePlan, PACKET_STALL_WINDOW_MS, resumePulledPackets } from '../server/services/research/packetRunner.ts';
import {
  authorizeUnresolvedGaps,
  GapPolicyRefused,
} from '../server/services/research/gapPolicy.ts';
import { createRequirements, listCoverage, upsertCoverage } from '../server/repos/reconciliation.ts';
import { recoverInterruptedResearch } from '../server/services/research/queue.ts';
import { assessJudgeRound, MAX_JUDGE_ROUNDS, resumeJudgeRound } from '../server/services/research/judgeRound.ts';
import { updateFragment, updateOrchestration } from '../server/repos/research.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import type {
  ClaimedWork,
  Layer,
  Principal,
  Project,
  ResearchFragment,
  ResearchOrchestration,
  WorkerScope,
  WorkItem,
} from '../server/domain/types.ts';

/** Everything a research worker holds, so a missing scope is a deliberate test. */
const FULL: WorkerScope[] = [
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

let project: Project;
let layer: Layer;
let fixtureProject: TestProject;
let workerId = '';
let run = '';

/**
 * Who the next call authenticates as.
 *
 * The audit independence matrix compares the account behind a worker and the
 * session behind a credential, so a suite with one identity can only ever prove
 * the refusal. This lets a test speak as a particular surface, which is what
 * a compliant packet actually looks like.
 */
let asIdentity: { workerId: string; credentialId: string } | null = null;

/**
 * A second principal for verification. The principal that researched a fragment may not verify it
 * (`verifierAdmission`), so a compliant packet has at least two, and the suite speaks as each.
 */
let verifierId = '';
/** Who holds each item this suite claimed, so a later call on that item speaks as its holder. */
const holders = new Map<string, { workerId: string; credentialId: string }>();

function claimIdentity(type: string): { workerId: string; credentialId: string } {
  if (asIdentity) return asIdentity;
  return type === 'RESEARCH_VERIFY' ? { workerId: verifierId, credentialId: 'cred_verifier' } : { workerId, credentialId: 'cred_test' };
}

async function principalFor(scopes: WorkerScope[]): Promise<Principal> {
  const identity = asIdentity ?? { workerId, credentialId: 'cred_test' };
  return {
    type: 'WORKER',
    id: identity.workerId,
    handle: 'test-worker',
    displayName: 'Test Worker',
    isBrainAdmin: false,
    mustChangePassword: false,
    credentialId: identity.credentialId,
    authMethod: 'WORKER_BEARER',
    memberships: [
      {
        id: 'mem_test',
        projectId: project.id,
        principalType: 'WORKER',
        principalId: identity.workerId,
        role: 'MEMBER',
        scopes,
        active: true,
        grantedByType: 'SYSTEM',
        grantedById: 'seed',
        grantedAt: new Date().toISOString(),
        revokedAt: null,
      },
    ],
    requestId: 'req_test',
  };
}

/**
 * A fleet the audit matrix can actually be satisfied on.
 *
 * Two accounts, one Routine each, each Routine bound to its own worker — which
 * is the live shape: `primary`/`V1` and `friend-2`/`V2`. The signed matrix
 * separates PRIMARY from ADVERSARIAL by account and the JUDGE from both by
 * session, so two accounts and three sessions is exactly enough and no test
 * here needs a third account to prove it.
 */
async function auditFleet(): Promise<{
  primary: { workerId: string; credentialId: string };
  adversarial: { workerId: string; credentialId: string };
  judge: { workerId: string; credentialId: string };
  sameAccountAsPrimary: { workerId: string; credentialId: string };
}> {
  const one = await createAccount({ name: `acct-one-${Math.random().toString(36).slice(2, 8)}` });
  const two = await createAccount({ name: `acct-two-${Math.random().toString(36).slice(2, 8)}` });
  const wa = await createWorker({ name: `w-a-${Math.random().toString(36).slice(2, 8)}`, createdByType: 'SYSTEM', createdById: 't' });
  const wb = await createWorker({ name: `w-b-${Math.random().toString(36).slice(2, 8)}`, createdByType: 'SYSTEM', createdById: 't' });
  const ra = await createRoutine({
    accountId: one.id, routineRef: `trig-a-${one.id}`, name: 'V1', tokenSecretName: 'S1',
  });
  const rb = await createRoutine({
    accountId: two.id, routineRef: `trig-b-${two.id}`, name: 'V2', tokenSecretName: 'S2',
  });
  await bindRoutineWorker(ra.id, wa.id);
  await bindRoutineWorker(rb.id, wb.id);
  for (const worker of [wa.id, wb.id]) {
    await grantMembership({
      projectId: project.id,
      principalType: 'WORKER',
      principalId: worker,
      role: 'MEMBER',
      scopes: FULL,
      grantedByType: 'SYSTEM',
      grantedById: 'seed',
    });
  }
  return {
    primary: { workerId: wa.id, credentialId: 'cred_a1' },
    adversarial: { workerId: wb.id, credentialId: 'cred_b1' },
    // Account A again, in a *different* session. Permitted: the judge pairs are
    // separated on session, not account, which is what makes two accounts
    // sufficient.
    judge: { workerId: wa.id, credentialId: 'cred_a2' },
    // The same session as the primary — the thing the matrix must refuse.
    sameAccountAsPrimary: { workerId: wa.id, credentialId: 'cred_a1' },
  };
}

/** Run one call as a named surface. */
async function as<T>(
  identity: { workerId: string; credentialId: string },
  body: () => Promise<T>,
): Promise<T> {
  const previous = asIdentity;
  asIdentity = identity;
  try {
    return await body();
  } finally {
    asIdentity = previous;
  }
}

async function call(
  name: string,
  args: Record<string, unknown>,
  scopes: WorkerScope[] = FULL,
): Promise<Record<string, unknown>> {
  const tool = findTool(name);
  if (!tool) throw new Error(`no such tool: ${name}`);
  const holder = !asIdentity && typeof args['work_item_id'] === 'string' ? holders.get(args['work_item_id']) : undefined;
  if (holder && holder.workerId !== workerId) return as(holder, () => call(name, args, scopes));
  const outcome = await tool.run(args, {
    principal: await principalFor(scopes),
    requestId: `req_${Math.random().toString(36).slice(2)}`,
  });
  return outcome.value;
}

/** Call a tool and return the refusal rather than throwing it. */
async function refusal(
  name: string,
  args: Record<string, unknown>,
  scopes: WorkerScope[] = FULL,
): Promise<{ category: string; message: string }> {
  try {
    await call(name, args, scopes);
  } catch (error) {
    const err = error as { category?: string; message?: string };
    return { category: err.category ?? 'THREW', message: err.message ?? String(error) };
  }
  throw new Error(`${name} was expected to refuse and did not.`);
}

async function makeOrchestration(): Promise<ResearchOrchestration> {
  const created = await createRun({
    projectId: project.id,
    layerId: layer.id,
    runType: 'FOUNDATION',
    status: 'PLANNED',
    provider: 'WORKER',
    prompt: 'Whether a success fee for arranging a business sale needs a broker licence.',
  });
  run = created.id;
  return await createOrchestration({
    projectId: project.id,
    layerId: layer.id,
    runId: created.id,
    title: 'Licensure of success-fee intermediation',
    assignment: 'Which US states require a licence, and what provision settles it.',
    provider: 'WORKER',
    autoApprove: false,
  });
}

/**
 * A fragment that has genuinely run out of attempts.
 *
 * `BLOCKED` on its own used to mean "dead end", because the runner had no
 * repair planner on the worker path: anything blocked was written off or left
 * to strand its dependents. That was the capability regression — a fragment
 * with two attempts left was treated as unanswerable — and the runner now
 * plans a repair whenever the ladder still has a rung and the budget still has
 * an attempt.
 *
 * So a fixture has to say which it means, and every test below that is about
 * *stalling* rather than about *repairing* says it with this. The number comes
 * from `buildRepairPlan`, which plans `MARK_UNRESOLVED` once
 * `maxRepairs - attempt + 1 <= 1`: at attempt 2 of 2 there is no further search
 * worth spending the allowance on.
 */
const EXHAUSTED = { attempt: 2, maxRepairs: 2 } as const;

async function makeFragment(
  orchestration: ResearchOrchestration,
  over: Partial<Parameters<typeof createFragments>[0][number]> = {},
): Promise<ResearchFragment> {
  const [fragment] = await createFragments([
    {
      orchestrationId: orchestration.id,
      projectId: project.id,
      layerId: layer.id,
      fragmentIndex: 0,
      fragmentKey: 'licence-california',
      question: 'Does California require a licence for a success fee on a business sale?',
      geography: 'California, United States',
      timeframe: 'in force as at 2026',
      population: null,
      definitions: 'Business sale meaning a transfer of a going concern with no real property.',
      requiredEvidence: [{ id: 'statute', description: 'statute', necessity: 'REQUIRED' }],
      acceptableSourceTypes: ['statute', 'regulator guidance'],
      excludedSourceTypes: ['law firm blog'],
      completionCriteria: ['One statute section that answers yes or no.'],
      dependsOn: [],
      minIndependentSources: 1,
      status: 'QUEUED',
      ...over,
    },
  ]);
  return fragment!;
}

/** Queue a research item for a fragment and claim it, as a worker would. */
async function claimFor(
  orchestration: ResearchOrchestration,
  type: string,
  fragment: ResearchFragment | null,
  payload: Record<string, unknown> = {},
): Promise<ClaimedWork> {
  const definition = workType(type);
  await enqueueWork({
    projectId: project.id,
    workType: type,
    payload: definition.validate(payload),
    requiredScopes: definition.requiredScopes,
    orchestrationId: orchestration.id,
    fragmentId: fragment?.id ?? null,
    createdByType: 'SYSTEM',
  });
  const [claimed] = await claimWork({
    workerId,
    scopes: [{ projectId: project.id, scopes: FULL }],
    workTypes: [type],
  });
  if (!claimed) throw new Error(`nothing claimable of type ${type}`);
  return claimed;
}

function proof(claimed: ClaimedWork): Record<string, unknown> {
  return {
    work_item_id: claimed.workItemId,
    lease_id: claimed.leaseId,
    lease_generation: claimed.leaseGeneration,
  };
}

const SOURCED = {
  claim: 'California Business and Professions Code section 10131 defines a real estate broker.',
  claim_type: 'SOURCED_FACT',
  source_url: 'https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?sectionNum=10131',
  source_title: 'Business and Professions Code section 10131',
  source_publisher: 'California Legislative Information',
  source_date: '2026-01-01',
  evidence_excerpt: 'A real estate broker within the meaning of this part is a person who…',
  evidence_locator: 'section 10131(a)',
  evidence_lane: 'statute',
  retrieved_at: '2026-08-28',
  confidence: 0.95,
  primary_source: true,
};

/*
 * A complete scope verdict: the four answers and what each was judged against.
 *
 * The basis fields are required for every dimension a fragment declares, and
 * the submission is refused without them. `UNSTATED` used to be the fourth enum
 * value and the blank a verifier fell into when it had not looked — and because
 * the gate fails closed, that silently destroyed good claims.
 */
const MATCHES = {
  geography: 'MATCH',
  timeframe: 'MATCH',
  population: 'MATCH',
  definitions: 'MATCH',
  geography_basis: 'Judged against the geography the fragment declares.',
  timeframe_basis: 'Judged against the timeframe the fragment declares.',
  population_basis: 'Judged against the population the fragment declares.',
  definitions_basis: 'Judged against the definitions the fragment declares.',
};

beforeEach(async () => {
  const fixture = await freshProject();
  fixtureProject = fixture;
  project = fixture.project;
  layer = await fixture.layerByName('Monetization Logic');
  const worker = await createWorker({
    name: 'test-worker',
    displayName: 'Test Worker',
    createdByType: 'SYSTEM',
    createdById: 'seed',
  });
  workerId = worker.id;
  await grantMembership({
    projectId: project.id,
    principalType: 'WORKER',
    principalId: worker.id,
    role: 'MEMBER',
    scopes: FULL,
    grantedByType: 'SYSTEM',
    grantedById: 'seed',
  });
  const verifier = await createWorker({ name: 'test-verifier', displayName: 'Test Verifier', createdByType: 'SYSTEM', createdById: 'seed' });
  verifierId = verifier.id;
  holders.clear();
  await grantMembership({
    projectId: project.id,
    principalType: 'WORKER',
    principalId: verifier.id,
    role: 'MEMBER',
    scopes: FULL,
    grantedByType: 'SYSTEM',
    grantedById: 'seed',
  });
});

// ---------------------------------------------------------------------------
// What a worker may see
// ---------------------------------------------------------------------------

describe('reading an assignment', () => {
  it('hands over the fragment declaration the gate will judge it against', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const claimed = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    const value = await call('brain_get_assignment', { work_item_id: claimed.workItemId });
    const assignment = value['assignment'] as Record<string, unknown>;
    const declared = assignment['fragment'] as Record<string, unknown>;

    // Verbatim, because these are the fields applyGate reads. A summary here
    // would mean the worker researched against something other than the bar.
    expect(declared['question']).toBe(fragment.question);
    expect(declared['geography']).toBe('California, United States');
    // The lane whole: the id a claim must name, the question in full, and
    // whether an empty lane fails the fragment. Prose is the description now,
    // never the key.
    expect(declared['requiredEvidence']).toEqual([
      { id: 'statute', description: 'statute', necessity: 'REQUIRED' },
    ]);
    expect(declared['evidenceLaneIds']).toEqual(['statute']);
    expect(declared['excludedSourceTypes']).toEqual(['law firm blog']);
    expect(declared['minIndependentSources']).toBe(1);
    expect(declared['completionCriteria']).toEqual(['One statute section that answers yes or no.']);
  });

  it('carries no prompt — an assignment is not a script', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const claimed = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    const value = await call('brain_get_assignment', { work_item_id: claimed.workItemId });
    const serialized = JSON.stringify(value).toLowerCase();
    expect(serialized).not.toContain('you are');
    expect(serialized).not.toContain('respond with');
    expect(Object.keys(value['assignment'] as object)).not.toContain('prompt');
  });

  /**
   * The deadlock, and the reason no test caught it.
   *
   * `brain_submit_verification` takes a verdict per claim id and refuses a
   * partial answer. Nothing handed a worker those ids: the assignment carried
   * the fragment's declarations and its *dependencies'* claims, never its own.
   * So a verification could be completed only by a session that had submitted
   * the claims and still had the ids in front of it — and every redelivery,
   * reissue and second session was uncompletable.
   *
   * Every other test in this file reads ids with `listClaimsForFragment`, which
   * is the database, which a worker does not have. The hosted harness holds
   * them in a local variable. Both prove the tool works and neither crosses the
   * boundary the real path always crosses, which is why this survived a live
   * packet stopping on it twice.
   *
   * These three go through `brain_get_assignment` and nothing else.
   */
  it('hands a verification the claims it must judge, with their ids', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });

    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    const value = await call('brain_get_assignment', { work_item_id: verify.workItemId });
    const assignment = value['assignment'] as Record<string, unknown>;
    const toVerify = assignment['claimsToVerify'] as Record<string, unknown>[];

    expect(toVerify).toHaveLength(1);
    expect(toVerify[0]!['claimId']).toBe((await listClaimsForFragment(fragment.id))[0]!.id);
    // The scope fields travel too: two of the seven gate conditions are
    // judgements about scope, and they cannot be made from the claim text.
    expect(toVerify[0]!['claim']).toBe(SOURCED.claim);
    expect(toVerify[0]!['sourceUrl']).toBe(SOURCED.source_url);
  });

  it('lets a session verify claims it did not submit', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });

    // From here on, pretend the submitting session is gone. The only source of
    // claim ids is the assignment — no listClaimsForFragment, no response body
    // kept from the submission.
    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    const assignment = (await call('brain_get_assignment', { work_item_id: verify.workItemId }))[
      'assignment'
    ] as Record<string, unknown>;
    const ids = (assignment['claimsToVerify'] as { claimId: string }[]).map((c) => c.claimId);

    const value = await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: ids.map((claimId) => ({
        claim_id: claimId,
        supports_claim: true,
        ...MATCHES,
        note: 'Read the section.',
      })),
      sufficiency: 'SUFFICIENT',
    });

    expect(value['integrity']).toBe('PASS');
    expect(value['acceptedClaims']).toBe(1);
    expect((await getFragment(fragment.id))?.status).toBe('ACCEPTED');
  });

  it('does not hand a research item the fragment its own working back', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    const assignment = (await call('brain_get_assignment', { work_item_id: research.workItemId }))[
      'assignment'
    ] as Record<string, unknown>;
    // Only the item whose purpose is to judge them gets them. A researcher
    // handed the claims it is about to make is being shown an answer.
    expect(assignment['claimsToVerify']).toBeNull();
  });

  it('names the claims a verification left unanswered', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', {
      ...proof(research),
      claims: [SOURCED, { ...SOURCED, claim: 'A second, separate thing.' }],
    });
    const stored = await listClaimsForFragment(fragment.id);

    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    const refused = await refusal('brain_submit_verification', {
      ...proof(verify),
      verdicts: [
        { claim_id: stored[0]!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' },
      ],
      sufficiency: 'SUFFICIENT',
    });

    // Being told the answer is short without being told of what is half of what
    // made this uncompletable. The caller holds the item for this fragment and
    // can read every id from the assignment, so naming them discloses nothing.
    expect(refused.message).toContain(stored[1]!.id);
    expect(refused.message).not.toContain(stored[0]!.id);
  });

  it('refuses a worker without research:read, saying nothing about what exists', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const claimed = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    const without = FULL.filter((scope) => scope !== 'research:read');
    const refused = await refusal(
      'brain_get_assignment',
      { work_item_id: claimed.workItemId },
      without,
    );
    expect(refused.category).toBe('NOT_FOUND');
    // Indistinguishable from a work item that is not there — invariant 23.
    const absent = await refusal('brain_get_assignment', { work_item_id: 'wki_nothing' });
    expect(refused.message).toBe(absent.message);
  });
});

// ---------------------------------------------------------------------------
// Claims, and the gate
// ---------------------------------------------------------------------------

describe('submitting claims', () => {
  it('stores every claim unaccepted, whatever the worker thinks of it', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const claimed = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    const value = await call('brain_submit_claims', {
      ...proof(claimed),
      claims: [SOURCED],
    });

    expect(value['recorded']).toBe(1);
    expect(value['accepted']).toBe(0);
    const stored = await listClaimsForFragment(fragment.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.accepted).toBe(false);
  });

  it('keeps an unsourced claim, marked, rather than dropping it', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const claimed = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    const value = await call('brain_submit_claims', {
      ...proof(claimed),
      claims: [SOURCED, { claim: 'Most states probably require one.', confidence: 0.4 }],
    });

    // Both stored. Dropping the unsourced one would make the ledger look better
    // than the research was, and the count of what could not be sourced is one
    // of the more useful things it says.
    expect(value['recorded']).toBe(2);
    expect(value['unsourced']).toBe(1);
    const stored = await listClaimsForFragment(fragment.id);
    const unsourced = stored.find((claim) => !claim.sourced);
    expect(unsourced?.validationState).toBe('NO_URL');
  });

  it('refuses a worker without claims:write', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const claimed = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    const refused = await refusal(
      'brain_submit_claims',
      { ...proof(claimed), claims: [SOURCED] },
      FULL.filter((scope) => scope !== 'claims:write'),
    );
    expect(refused.category).toBe('NOT_FOUND');
    expect(await listClaimsForFragment(fragment.id)).toHaveLength(0);
  });

  it('records one ledger however many times the item is redelivered', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const claimed = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    await call('brain_submit_claims', { ...proof(claimed), claims: [SOURCED] });
    const again = await call('brain_submit_claims', {
      ...proof(claimed),
      // Deliberately different claims: a second attempt that researched harder
      // must still not double the ledger. The key is the work item and the
      // operation, never the contents.
      claims: [SOURCED, { ...SOURCED, claim: 'A second thing entirely.' }],
    });

    expect(again['state']).toBe('ALREADY_RECORDED');
    expect(await listClaimsForFragment(fragment.id)).toHaveLength(1);
  });
});

describe('authorizing a packet to record gaps', () => {
  it('records who decided and when, and is idempotent', async () => {
    const orchestration = await makeOrchestration();
    expect((await getOrchestration(orchestration.id))?.unresolvedGapPolicy).toBeNull();

    const first = await authorizeUnresolvedGaps({
      orchestrationId: orchestration.id,
      authorizedBy: { id: 'usr_operator', email: 'operator@example.com' },
    });
    expect(first.status).toBe('AUTHORIZED');
    expect(first.orchestration.unresolvedGapPolicy).toBe('RECORD_GAPS');
    expect(first.orchestration.unresolvedGapAuthorizedBy).toBe('usr_operator');
    const at = first.orchestration.unresolvedGapAuthorizedAt;
    expect((at ?? '').length).toBeGreaterThan(0);

    // Running it again is the ordinary case — a release step re-runs, somebody
    // repeats a command — and it must not rewrite the author or the time.
    const second = await authorizeUnresolvedGaps({
      orchestrationId: orchestration.id,
      authorizedBy: { id: 'usr_someone_else', email: 'else@example.com' },
    });
    expect(second.status).toBe('ALREADY_AUTHORIZED');
    expect(second.orchestration.unresolvedGapAuthorizedBy).toBe('usr_operator');
    expect(second.orchestration.unresolvedGapAuthorizedAt).toBe(at);
  });

  it('authorizes exactly the packet named and no other', async () => {
    const target = await makeOrchestration();
    const bystander = await makeOrchestration();

    await authorizeUnresolvedGaps({
      orchestrationId: target.id,
      authorizedBy: { id: 'usr_operator', email: 'operator@example.com' },
    });

    expect((await getOrchestration(target.id))?.unresolvedGapPolicy).toBe('RECORD_GAPS');
    expect((await getOrchestration(bystander.id))?.unresolvedGapPolicy).toBeNull();
  });

  it('refuses an orchestration that does not exist', async () => {
    await expect(
      authorizeUnresolvedGaps({
        orchestrationId: 'orc_nothing',
        authorizedBy: { id: 'usr_operator', email: 'operator@example.com' },
      }),
    ).rejects.toThrow(GapPolicyRefused);
  });
});

describe('a research gap that is genuinely exhausted', () => {
  /**
   * Option A, authorized for this packet: when a fragment has spent its repair
   * budget and no evidence path remains, record the gap and file what the
   * evidence supports, rather than holding the packet open forever.
   *
   * What must not happen is a Brain that can declare its way to "complete".
   * So this is narrow: it fires only when nothing is live or claimable, only
   * for a fragment that is BLOCKED *and* out of attempts, and it changes no
   * gate — the claims, verdicts and rejection reasons stay exactly as they are.
   * It narrows what the packet claims to answer; it does not change what it
   * found.
   */
  async function exhaustedPacket(): Promise<{
    orchestration: ResearchOrchestration;
    dead: ResearchFragment;
    dependent: ResearchFragment;
    requirementIds: string[];
  }> {
    const orchestration = await makeOrchestration();
    const [rDead, rDep] = await createRequirements([
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: 'trigger',
        ordinal: 0,
        statement: 'Whether Texas requires a licence.',
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      },
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: 'penalty',
        ordinal: 1,
        statement: 'The penalty for acting without that licence.',
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      },
    ]);
    const dead = await makeFragment(orchestration, {
      fragmentKey: 'trigger',
      fragmentIndex: 0,
      status: 'BLOCKED',
      // Failed, repaired, failed again: at the repair budget, which is as far
      // as this path can honestly take it.
      attempt: 2,
      maxRepairs: 2,
      requirementIds: [rDead!.id],
    });
    await updateFragment(dead.id, {
      blockedReason: 'The statute site refuses automated retrieval.',
    });
    const dependent = await makeFragment(orchestration, {
      fragmentKey: 'penalty',
      fragmentIndex: 1,
      status: 'QUEUED',
      dependsOn: ['trigger'],
      requirementIds: [rDep!.id],
    });
    // Coverage rows, as the planning pass writes them.
    for (const requirement of [rDead!, rDep!]) {
      await upsertCoverage({
        orchestrationId: orchestration.id,
        requirementId: requirement.id,
        status: 'MISSING',
        confidence: 0.2,
        reasons: ['Nothing in the archive answers it.'],
        claimIds: [],
        documentIds: [],
        needsResearch: true,
      });
    }
    await updateOrchestration(orchestration.id, {
      unresolvedGapPolicy: 'RECORD_GAPS',
      unresolvedGapAuthorizedBy: 'usr_operator',
      unresolvedGapAuthorizedAt: new Date().toISOString(),
    });
    return { orchestration, dead, dependent, requirementIds: [rDead!.id, rDep!.id] };
  }

  it('records the gap, cancels what depended on it, and stops blocking synthesis', async () => {
    const { orchestration, dead, dependent } = await exhaustedPacket();

    await advancePacket(orchestration.id);

    // The exhausted fragment is untouched: its evidence and its reason are the
    // history, and Option A preserves them.
    const deadAfter = await getFragment(dead.id);
    expect(deadAfter?.status).toBe('BLOCKED');
    expect(deadAfter?.blockedReason).toContain('refuses automated retrieval');

    // The dependent is terminal, naming what never arrived.
    //
    // BLOCKED, where this once wrote CANCELLED. `retryFragment` accepts only a
    // BLOCKED fragment, so BLOCKED is the status that keeps the documented
    // remedy available: repair the dependency, then retry what was waiting on
    // it. Cancelled is a fragment nobody may pick back up, which is a stronger
    // statement than the runner is entitled to make on its own.
    const depAfter = await getFragment(dependent.id);
    expect(depAfter?.status).toBe('BLOCKED');
    expect(depAfter?.blockedReason).toContain('trigger');

    // Both requirements are recorded as explicitly not required, with why.
    const coverage = await listCoverage(orchestration.id);
    expect(coverage).toHaveLength(2);
    for (const entry of coverage) {
      expect(entry.status).toBe('NOT_REQUIRED');
      expect((entry.userOverride ?? '').length).toBeGreaterThan(0);
    }
  });

  /**
   * The case the first version missed, and the one the live packet was in.
   *
   * Every fragment terminal, nothing live, nothing claimable, one exhausted
   * fragment holding an open mandatory requirement. The gap recording was
   * called only from the branch that runs when fragments are still *waiting*,
   * so a finished-but-gapped packet never reached it: no work, no way forward,
   * and the mandatory-coverage check refusing the synthesis forever.
   */
  it('records the gap and queues the synthesis when every fragment is already terminal', async () => {
    const orchestration = await makeOrchestration();
    const [rDead, rDone] = await createRequirements([
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: 'exhausted',
        ordinal: 0,
        statement: 'Whether Texas requires a licence.',
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      },
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: 'answered',
        ordinal: 1,
        statement: 'Whether California requires a licence.',
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      },
    ]);
    await updateOrchestration(orchestration.id, {
      unresolvedGapPolicy: 'RECORD_GAPS',
      unresolvedGapAuthorizedBy: 'usr_operator',
      unresolvedGapAuthorizedAt: new Date().toISOString(),
    });

    // The coverage row the planning pass writes, before anything runs — the
    // runner advances on every completion, so seeding state afterwards would
    // be describing a past it has already moved through.
    await upsertCoverage({
      orchestrationId: orchestration.id,
      requirementId: rDead!.id,
      status: 'MISSING',
      confidence: 0.2,
      reasons: ['Nothing in the archive answers it.'],
      claimIds: [],
      documentIds: [],
      needsResearch: true,
    });

    // One exhausted, one that cleared its gate with an accepted claim.
    await makeFragment(orchestration, {
      fragmentKey: 'exhausted',
      fragmentIndex: 0,
      status: 'BLOCKED',
      attempt: 2,
      maxRepairs: 2,
      requirementIds: [rDead!.id],
    });
    const done = await makeFragment(orchestration, {
      fragmentKey: 'answered',
      fragmentIndex: 1,
      requirementIds: [rDone!.id],
    });
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', done);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(done.id);
    await call('brain_complete_work', { ...proof(research), summary: 'claims in' });
    const verify = await claimNextOf('RESEARCH_VERIFY');
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
      sufficiency: 'SUFFICIENT',
    });
    await call('brain_complete_work', { ...proof(verify), summary: 'verified' });

    // Every fragment is now terminal and nothing is live.
    await advancePacket(orchestration.id);

    // The gap is recorded...
    const coverage = await listCoverage(orchestration.id);
    const gap = coverage.find((entry) => entry.requirementId === rDead!.id);
    expect(gap?.status).toBe('NOT_REQUIRED');
    expect((gap?.userOverride ?? '').length).toBeGreaterThan(0);

    // ...and the packet moved on rather than stopping forever.
    const items = (await listWorkItems(project.id, { limit: 100 })).filter(
      (item) =>
        item.orchestrationId === orchestration.id && item.workType === 'RESEARCH_SYNTHESIZE',
    );
    expect(items).toHaveLength(1);
    expect(items[0]!.state).toBe('QUEUED');
  });

  it('does not duplicate the synthesis on a second advance', async () => {
    const orchestration = await makeOrchestration();
    const [requirement] = await createRequirements([
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: 'exhausted',
        ordinal: 0,
        statement: 'Whether Texas requires a licence.',
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      },
    ]);
    await updateOrchestration(orchestration.id, {
      unresolvedGapPolicy: 'RECORD_GAPS',
      unresolvedGapAuthorizedBy: 'usr_operator',
      unresolvedGapAuthorizedAt: new Date().toISOString(),
    });
    await makeFragment(orchestration, {
      fragmentKey: 'exhausted',
      fragmentIndex: 0,
      status: 'BLOCKED',
      attempt: 2,
      maxRepairs: 2,
      requirementIds: [requirement!.id],
    });
    const done = await makeFragment(orchestration, { fragmentKey: 'answered', fragmentIndex: 1 });
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', done);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(done.id);
    await call('brain_complete_work', { ...proof(research), summary: 'claims in' });
    const verify = await claimNextOf('RESEARCH_VERIFY');
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
      sufficiency: 'SUFFICIENT',
    });
    await call('brain_complete_work', { ...proof(verify), summary: 'verified' });

    await advancePacket(orchestration.id);
    await advancePacket(orchestration.id);
    await advancePacket(orchestration.id);

    // One synthesis, one fragment item each, one verification each — the
    // recursion and the re-derive cannot mint a second of anything.
    const mine = (await listWorkItems(project.id, { limit: 200 })).filter(
      (item) => item.orchestrationId === orchestration.id,
    );
    const count = (type: string): number => mine.filter((i) => i.workType === type).length;
    expect(count('RESEARCH_SYNTHESIZE')).toBe(1);
    expect(count('RESEARCH_FRAGMENT')).toBe(1);
    expect(count('RESEARCH_VERIFY')).toBe(1);
  });

  /**
   * The authorization, which is the whole of the safety argument.
   *
   * Recording a gap narrows what the packet claims to answer. Left as a default
   * it means a Brain that can always declare its way to "complete" whenever
   * research fails — the exact failure invariant 20 exists to prevent. I
   * shipped it as a default once; this is the correction.
   *
   * A packet with no policy set stops and stays stopped, however exhausted its
   * fragments are and however many times the runner is called.
   */
  it('leaves an unauthorized packet at NEEDS_HUMAN, however often it is advanced', async () => {
    const orchestration = await makeOrchestration();
    const [requirement] = await createRequirements([
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: 'exhausted',
        ordinal: 0,
        statement: 'Whether Texas requires a licence.',
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      },
    ]);
    // Deliberately NOT authorized — unresolvedGapPolicy stays null.
    expect((await getOrchestration(orchestration.id))?.unresolvedGapPolicy).toBeNull();

    await upsertCoverage({
      orchestrationId: orchestration.id,
      requirementId: requirement!.id,
      status: 'MISSING',
      confidence: 0.2,
      reasons: ['Nothing in the archive answers it.'],
      claimIds: [],
      documentIds: [],
      needsResearch: true,
    });
    await makeFragment(orchestration, {
      fragmentKey: 'exhausted',
      fragmentIndex: 0,
      status: 'BLOCKED',
      attempt: 2,
      maxRepairs: 2,
      requirementIds: [requirement!.id],
    });
    const done = await makeFragment(orchestration, { fragmentKey: 'answered', fragmentIndex: 1 });
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', done);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(done.id);
    await call('brain_complete_work', { ...proof(research), summary: 'claims in' });
    const verify = await claimNextOf('RESEARCH_VERIFY');
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
      sufficiency: 'SUFFICIENT',
    });
    await call('brain_complete_work', { ...proof(verify), summary: 'verified' });

    for (let i = 0; i < 3; i += 1) await advancePacket(orchestration.id);

    // The gap is untouched, nothing was narrowed, and no synthesis exists.
    const [entry] = await listCoverage(orchestration.id);
    expect(entry?.status).toBe('MISSING');
    const after = await getOrchestration(orchestration.id);
    expect(after?.status).toBe('NEEDS_HUMAN');
    expect(after?.failureReason).toContain('mandatory');
    expect(
      (await listWorkItems(project.id, { limit: 100 })).filter(
        (item) =>
          item.orchestrationId === orchestration.id && item.workType === 'RESEARCH_SYNTHESIZE',
      ),
    ).toHaveLength(0);
  });

  it('is scoped to the packet: authorizing one leaves its neighbour stopped', async () => {
    const build = async (
      authorize: boolean,
    ): Promise<ResearchOrchestration> => {
      const orchestration = await makeOrchestration();
      const [requirement] = await createRequirements([
        {
          orchestrationId: orchestration.id,
          projectId: project.id,
          layerId: layer.id,
          requirementKey: 'exhausted',
          ordinal: 0,
          statement: 'Whether Texas requires a licence.',
          necessity: 'MANDATORY',
          kind: 'RESEARCH',
        },
      ]);
      if (authorize) {
        await updateOrchestration(orchestration.id, {
          unresolvedGapPolicy: 'RECORD_GAPS',
          unresolvedGapAuthorizedBy: 'usr_operator',
          unresolvedGapAuthorizedAt: new Date().toISOString(),
        });
      }
      await upsertCoverage({
        orchestrationId: orchestration.id,
        requirementId: requirement!.id,
        status: 'MISSING',
        confidence: 0.2,
        reasons: ['Nothing in the archive answers it.'],
        claimIds: [],
        documentIds: [],
        needsResearch: true,
      });
      await makeFragment(orchestration, {
        fragmentKey: 'exhausted',
        fragmentIndex: 0,
        status: 'BLOCKED',
        attempt: 2,
        maxRepairs: 2,
        requirementIds: [requirement!.id],
      });
      await makeFragment(orchestration, { fragmentKey: 'answered', fragmentIndex: 1, status: 'ACCEPTED' });
      return orchestration;
    };

    const authorized = await build(true);
    const untouched = await build(false);

    await advancePacket(authorized.id);
    await advancePacket(untouched.id);

    expect((await listCoverage(authorized.id))[0]?.status).toBe('NOT_REQUIRED');
    expect((await listCoverage(untouched.id))[0]?.status).toBe('MISSING');
  });

  /**
   * The reversal, recorded rather than quietly dropped.
   *
   * This test used to assert that a fragment BLOCKED at attempt 1 of 2 was left
   * alone, "because a fragment that has failed once still has a real repair
   * available". The repair it meant is `retryFragment` — an operator pressing a
   * control — so the sentence was true about a person and false about the
   * runner, which has no repair planner on this path at any attempt count.
   *
   * The live packet made the difference visible: `extraterritorial-nexus` sat
   * BLOCKED at attempt 1 of 2 with no dependencies and nothing behind it,
   * holding the last open mandatory requirement, over a queue that no worker
   * session could ever refill. Left alone meant left forever.
   *
   * So an authorized packet writes it off too, and what keeps the rule narrow
   * is the caller's guard rather than the attempt count — see the test below.
   */
  /**
   * The rule this test carries has now been written three times, and the third
   * is the first that is about the code rather than about a gap in it.
   *
   * 1. Originally: "a fragment that failed once still has a real repair
   *    available, so it is left alone." That described what should happen, and
   *    the runner did not do it.
   * 2. Then, correcting myself: "the worker path has no repair planner at any
   *    attempt count, so it writes the fragment off." True of the code, and the
   *    reason the live packet resolved 2 fragments of 12.
   * 3. Now: the planner is wired to this path, so (1) is true again — and this
   *    time because the capability exists, not because it was assumed to.
   *
   * Recorded rather than quietly rewritten, because "the test changed with the
   * behaviour" and "the test was bent to match a regression" look identical
   * afterwards unless the history is written down.
   */
  it('repairs a fragment that still has an attempt, rather than writing it off', async () => {
    const orchestration = await makeOrchestration();
    const [requirement] = await createRequirements([
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: 'trigger',
        ordinal: 0,
        statement: 'Whether Texas requires a licence.',
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      },
    ]);
    // Authorized to declare gaps, deliberately: the packet is *allowed* to
    // write this requirement off, and the point of the test is that it does not
    // do so while an attempt remains. Without the authorization the gap pass
    // would skip the packet anyway and the test would pass for the wrong
    // reason — which is exactly how its previous version proved nothing.
    await updateOrchestration(orchestration.id, {
      unresolvedGapPolicy: 'RECORD_GAPS',
      unresolvedGapAuthorizedBy: 'usr_operator',
      unresolvedGapAuthorizedAt: new Date().toISOString(),
    });
    const failed = await makeFragment(orchestration, {
      fragmentKey: 'trigger',
      fragmentIndex: 0,
      status: 'BLOCKED',
      // Failed once, with a budget of two. A real repair is still available.
      attempt: 1,
      maxRepairs: 2,
      requirementIds: [requirement!.id],
    });
    await updateFragment(failed.id, {
      blockedReason: 'No accepted evidence in the statute lane.',
    });
    await upsertCoverage({
      orchestrationId: orchestration.id,
      requirementId: requirement!.id,
      status: 'MISSING',
      confidence: 0.2,
      reasons: ['Nothing in the archive answers it.'],
      claimIds: [],
      documentIds: [],
      needsResearch: true,
    });

    const result = await advancePacket(orchestration.id);

    // The requirement is untouched. Nothing was narrowed while the question
    // could still be answered.
    expect((await listCoverage(orchestration.id))[0]?.status).toBe('MISSING');

    // A second attempt exists, carrying a plan rather than the same search.
    const current = await currentFragments(orchestration.id);
    const retried = current.find((fragment) => fragment.fragmentKey === 'trigger');
    expect(retried?.attempt).toBe(2);
    expect(retried?.status).toBe('QUEUED');
    expect(retried?.id).not.toBe(failed.id);
    // The plan names a strategy and where to look instead — the thing that
    // makes a second attempt worth its cost. A bare "try again" is what §15
    // forbids.
    expect((retried?.repairReason ?? '').length).toBeGreaterThan(40);

    // And it is claimable: the repair is backed by work, not by a sentence.
    expect(result.enqueued.map((entry) => entry.fragmentKey)).toEqual(['trigger']);
    expect((await getOrchestration(orchestration.id))?.status).toBe('RESEARCHING');

    // The failed attempt keeps its row and its reason — §5.
    const previous = await getFragment(failed.id);
    expect(previous?.status).toBe('BLOCKED');
    expect(previous?.blockedReason).toContain('statute lane');
  });

  it('writes off a fragment once the ladder has nothing new to try', async () => {
    const orchestration = await makeOrchestration();
    const [requirement] = await createRequirements([
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: 'trigger',
        ordinal: 0,
        statement: 'Whether Texas requires a licence.',
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      },
    ]);
    await updateOrchestration(orchestration.id, {
      unresolvedGapPolicy: 'RECORD_GAPS',
      unresolvedGapAuthorizedBy: 'usr_operator',
      unresolvedGapAuthorizedAt: new Date().toISOString(),
    });
    await makeFragment(orchestration, {
      fragmentKey: 'trigger',
      fragmentIndex: 0,
      status: 'BLOCKED',
      ...EXHAUSTED,
      requirementIds: [requirement!.id],
    });
    await upsertCoverage({
      orchestrationId: orchestration.id,
      requirementId: requirement!.id,
      status: 'MISSING',
      confidence: 0.2,
      reasons: ['Nothing in the archive answers it.'],
      claimIds: [],
      documentIds: [],
      needsResearch: true,
    });

    await advancePacket(orchestration.id);

    // No third attempt was created: the budget is the budget.
    const current = await currentFragments(orchestration.id);
    expect(current.filter((fragment) => fragment.fragmentKey === 'trigger')).toHaveLength(1);
    expect(current[0]?.attempt).toBe(2);

    const [entry] = await listCoverage(orchestration.id);
    expect(entry?.status).toBe('NOT_REQUIRED');
    expect(entry?.userOverride ?? '').toContain('attempt');
  });

  /**
   * And the guard that replaced the attempt count.
   *
   * Research that has not been attempted may yet answer the requirement a
   * blocked fragment failed on, so nothing is written off while a fragment is
   * still startable. Without this the broadened rule would narrow the goal
   * ahead of the evidence, which is the failure Option A exists to avoid.
   */
  it('does not fire while another fragment could still be researched', async () => {
    const orchestration = await makeOrchestration();
    const [requirement] = await createRequirements([
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: 'trigger',
        ordinal: 0,
        statement: 'Whether Texas requires a licence.',
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      },
    ]);
    await updateOrchestration(orchestration.id, {
      unresolvedGapPolicy: 'RECORD_GAPS',
      unresolvedGapAuthorizedBy: 'usr_operator',
      unresolvedGapAuthorizedAt: new Date().toISOString(),
    });
    await makeFragment(orchestration, {
      fragmentKey: 'trigger',
      fragmentIndex: 0,
      status: 'BLOCKED',
      attempt: 2,
      maxRepairs: 2,
      requirementIds: [requirement!.id],
    });
    // Approved, never attempted, no dependency in its way.
    await makeFragment(orchestration, { fragmentKey: 'startable', fragmentIndex: 1 });
    await upsertCoverage({
      orchestrationId: orchestration.id,
      requirementId: requirement!.id,
      status: 'MISSING',
      confidence: 0.2,
      reasons: ['Nothing in the archive answers it.'],
      claimIds: [],
      documentIds: [],
      needsResearch: true,
    });

    const result = await advancePacket(orchestration.id);

    // The startable fragment got its work, and nothing was narrowed.
    expect(result.enqueued.map((entry) => entry.fragmentKey)).toEqual(['startable']);
    expect((await listCoverage(orchestration.id))[0]?.status).toBe('MISSING');
  });

  it('does not fire while any work is still live', async () => {
    const { orchestration } = await exhaustedPacket();
    // Something claimable elsewhere in the packet: research may yet change the
    // picture, so nothing is written off.
    await enqueueWork({
      projectId: project.id,
      workType: 'SYNTHETIC_ECHO',
      payload: { note: 'still going' },
      requiredScopes: [],
      orchestrationId: orchestration.id,
      createdByType: 'SYSTEM',
    });

    await advancePacket(orchestration.id);

    const coverage = await listCoverage(orchestration.id);
    expect(coverage.every((entry) => entry.status === 'MISSING')).toBe(true);
  });
});

describe('the evidence lane a claim fills', () => {
  /**
   * The fault the first fresh acceptance packet died of, and it is not the
   * worker's.
   *
   * All five states were researched, repaired and re-researched: 5 research
   * items, 5 verifications, 5 repairs, 5 more verifications, 56 claims, every
   * one passing integrity and scope matching. Not one fragment became
   * SUFFICIENT, because `evidence_lane` was optional, absent read as null, and
   * the gate matches a lane by exact string. Ten research attempts bought
   * nothing, and the packet reached NEEDS_HUMAN with no document.
   *
   * A field the Brain requires and did not insist on is the Brain's fault, and
   * it must not be able to spend a worker's attempt.
   */
  async function researching(): Promise<{
    orchestration: ResearchOrchestration;
    fragment: ResearchFragment;
    work: ClaimedWork;
  }> {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration, { requiredEvidence: [{ id: 'statute', description: 'statute', necessity: 'REQUIRED' }] });
    return {
      orchestration,
      fragment,
      work: await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment),
    };
  }

  it('refuses a claim with no lane, before anything is stored', async () => {
    const { fragment, work } = await researching();
    const { evidence_lane: _omitted, ...untagged } = SOURCED;

    const refusal = await call('brain_submit_claims', { ...proof(work), claims: [untagged] })
      .then(() => null)
      .catch((error: unknown) => error as Error);

    expect(refusal).toBeTruthy();
    // The message has to teach: it names the lanes this fragment declared,
    // because the worker's next move is to set one of them.
    expect(refusal!.message).toContain('statute');
    expect(refusal!.message).toContain('evidence_lane');

    // And nothing happened. No claim, no pass, and the fragment is still
    // QUEUED — so the same work item can carry the corrected submission.
    expect(await listClaimsForFragment(fragment.id)).toHaveLength(0);
    const after = await getFragment(fragment.id);
    expect(after?.status).toBe('QUEUED');
    expect(after?.attempt).toBe(1);
  });

  it('refuses a lane the fragment never declared, and says which it has', async () => {
    const { fragment, work } = await researching();

    const refusal = await call('brain_submit_claims', {
      ...proof(work),
      claims: [{ ...SOURCED, evidence_lane: 'regulator guidance' }],
    })
      .then(() => null)
      .catch((error: unknown) => error as Error);

    expect(refusal).toBeTruthy();
    expect(refusal!.message).toContain('regulator guidance');
    expect(refusal!.message).toContain('"statute"');
    expect(await listClaimsForFragment(fragment.id)).toHaveLength(0);
    expect((await getFragment(fragment.id))?.status).toBe('QUEUED');
  });

  /**
   * And the claims the rule must *not* reach.
   *
   * Writing this rule broke a truthfulness control on the first attempt, which
   * is how the exemption was found: requiring a lane on every claim would have
   * refused a submission carrying an unsourced one, and the worker's cheapest
   * way out of that refusal is to drop the claim — exactly what "keep an
   * unsourced claim, marked, rather than dropping it" exists to prevent.
   *
   * A lane is a statement about coverage, and coverage counts accepted claims.
   * A claim that cannot be accepted cannot fill a lane, so demanding one buys
   * nothing and creates a reason to leave the claim out.
   */
  it('does not demand a lane from a claim that could never be accepted', async () => {
    const { fragment, work } = await researching();

    await call('brain_submit_claims', {
      ...proof(work),
      claims: [
        SOURCED,
        // No source at all: kept, marked, and no lane asked for.
        { claim: 'Most states probably require one.', confidence: 0.4 },
        // A source that could not be read: recorded as unresolved, same rule.
        {
          ...SOURCED,
          claim: 'The regulator publishes guidance behind a paywall.',
          evidence_lane: undefined,
          retrieval_state: 'PAYWALLED',
        },
      ],
    });

    const stored = await listClaimsForFragment(fragment.id);
    expect(stored).toHaveLength(3);
    expect(stored.filter((claim) => !claim.sourced)).toHaveLength(1);
    expect(stored.filter((claim) => claim.retrievalState !== 'RETRIEVED')).toHaveLength(1);
    // The one that could be accepted carries its lane; the other two do not
    // need one and were not dropped to get past the check.
    expect(stored.filter((claim) => claim.evidenceLane === 'statute')).toHaveLength(1);
  });

  /**
   * The point of refusing early rather than at the gate: the attempt survives.
   *
   * A refused submission has to be re-submittable on the *same* work item —
   * otherwise the correction costs a repair, which is the cost this whole fix
   * exists to remove.
   */
  it('lets the same item carry the corrected submission, and then covers the lane', async () => {
    const { orchestration, fragment, work } = await researching();
    const { evidence_lane: _omitted, ...untagged } = SOURCED;
    await expect(
      call('brain_submit_claims', { ...proof(work), claims: [untagged] }),
    ).rejects.toBeTruthy();

    // Same item, same lease, corrected field.
    await call('brain_submit_claims', { ...proof(work), claims: [SOURCED] });

    const claims = await listClaimsForFragment(fragment.id);
    expect(claims).toHaveLength(1);
    expect(claims[0]!.evidenceLane).toBe('statute');
    expect((await getFragment(fragment.id))?.status).toBe('VALIDATING');
    expect((await getFragment(fragment.id))?.attempt).toBe(1);

    // And the lane the gate asks about is now filled: verification accepts it
    // and the fragment reaches ACCEPTED rather than blocking on coverage.
    await call('brain_complete_work', { ...proof(work), summary: 'claims in' });
    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: claims[0]!.id, supports_claim: true, ...MATCHES, note: 'It says so.' }],
      sufficiency: 'SUFFICIENT',
    });
    await call('brain_complete_work', { ...proof(verify), summary: 'verified' });

    const gated = await getFragment(fragment.id);
    expect(gated?.integrityVerdict).toBe('PASS');
    expect(gated?.sufficiencyVerdict).toBe('SUFFICIENT');
    expect(gated?.status).toBe('ACCEPTED');
  });
});

describe('the empty-queue invariant', () => {
  /**
   * The state that cost the live packet a day, and the one nothing tested.
   *
   * A packet that is not terminal, has nothing claimable, and has no reason on
   * it is invisible: no worker touches it because nothing is claimable, no
   * report calls it finished because it is not terminal, and the runner is only
   * called when something completes — which nothing will. It does not resolve,
   * and it does not ask for help.
   *
   * `AWAITING_REPAIR` is held to the stronger test, because it is the status
   * most able to hide in: a sentence saying a repair is coming reads like
   * progress. Either there is claimable or leased repair work, or a fragment
   * records when it comes back. With neither, nothing is pending and the packet
   * belongs to a person.
   */
  it('turns an AWAITING_REPAIR packet with nothing pending into a decision', async () => {
    const orchestration = await makeOrchestration();
    // RUNNING with no work item: nothing exists that could ever complete it.
    await makeFragment(orchestration, { fragmentKey: 'trigger', fragmentIndex: 0, status: 'RUNNING' });
    await updateOrchestration(orchestration.id, { status: 'AWAITING_REPAIR' });

    const result = await advancePacket(orchestration.id);

    expect(result.status).toBe('NEEDS_HUMAN');
    const after = await getOrchestration(orchestration.id);
    expect(after?.status).toBe('NEEDS_HUMAN');
    // The reason says why it is a decision rather than a wait, which is the
    // difference a person needs in order to act on it.
    expect(after?.failureReason).toContain('no claimable work');
    expect(after?.completedAt).not.toBeNull();
  });

  /**
   * And the other half: a repair with a durable return time is a real wait, so
   * it is left alone.
   *
   * Nothing in the runner sets `next_retry_at` today — every repair it plans is
   * minted immediately — so this proves the branch rather than a live path. It
   * is here because a rule with an unreachable half is a rule that looks
   * stricter than it is, and the next person to add a deferral needs the
   * contract to already be true.
   */
  it('leaves a repair alone when a fragment records when it returns', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration, {
      fragmentKey: 'trigger',
      fragmentIndex: 0,
      status: 'RUNNING',
    });
    await updateFragment(fragment.id, { nextRetryAt: new Date(Date.now() + 3_600_000).toISOString() });
    await updateOrchestration(orchestration.id, { status: 'AWAITING_REPAIR' });

    const result = await advancePacket(orchestration.id);

    expect(result.status).toBe('AWAITING_REPAIR');
    expect((await getOrchestration(orchestration.id))?.status).toBe('AWAITING_REPAIR');
  });

  /** Any other non-terminal status with an empty queue is the same bug. */
  it('reports a stalled packet rather than inventing work to unstick it', async () => {
    const orchestration = await makeOrchestration();
    await makeFragment(orchestration, { fragmentKey: 'trigger', fragmentIndex: 0, status: 'RUNNING' });
    await updateOrchestration(orchestration.id, { status: 'RESEARCHING' });

    const result = await advancePacket(orchestration.id);

    expect(result.status).toBe('NEEDS_HUMAN');
    const after = await getOrchestration(orchestration.id);
    // Reported, not repaired: minting work here would hide whichever branch
    // failed to mint or to conclude, which is the bug rather than the symptom.
    expect(after?.failureReason).toContain('RESEARCHING');
    expect(after?.failureReason).toContain('nothing queued');
    expect(
      (await listWorkItems(project.id, { limit: 50 })).filter(
        (item) => item.orchestrationId === orchestration.id,
      ),
    ).toHaveLength(0);
  });

  /** A packet held at the approval gate has an empty queue on purpose. */
  it('does not call the approval gate a stall', async () => {
    const orchestration = await makeOrchestration();
    await makeFragment(orchestration, { fragmentKey: 'trigger', fragmentIndex: 0, status: 'PLANNED' });

    const result = await advancePacket(orchestration.id);

    expect(result.status).not.toBe('NEEDS_HUMAN');
    expect(result.waitingOn).toContain('approve');
    expect((await getOrchestration(orchestration.id))?.failureReason).toBeNull();
  });
});

describe('a packet stopped for a person', () => {
  /**
   * `NEEDS_HUMAN` was in the same list as COMPLETE, FAILED and CANCELLED, and
   * `advancePacket` returned on sight of any of them. Three of those four mean
   * the packet is over; the fourth means a decision is outstanding, which is a
   * different thing entirely.
   *
   * The difference did not exist while a fault killed the packet. It became
   * load-bearing the moment one fragment could fail without taking the packet
   * with it: from then on a packet could be NEEDS_HUMAN and still hold
   * approved, never-attempted fragments, and the early return refused to mint
   * any of them. `listPendingOrchestrations` excluded the same status, so boot
   * recovery skipped it too — the state was absorbing, and only an operator
   * pressing a recovery control got out.
   *
   * Five independent approved fragments sat unminted behind exactly this.
   */
  it('still mints independent approved fragments, exactly once each', async () => {
    const orchestration = await makeOrchestration();
    const blocked = await makeFragment(orchestration, {
      fragmentKey: 'exhausted',
      fragmentIndex: 0,
      status: 'BLOCKED',
      ...EXHAUSTED,
    });
    const independent = await Promise.all([
      makeFragment(orchestration, { fragmentKey: 'alpha', fragmentIndex: 1, status: 'QUEUED' }),
      makeFragment(orchestration, { fragmentKey: 'beta', fragmentIndex: 2, status: 'QUEUED' }),
      makeFragment(orchestration, { fragmentKey: 'gamma', fragmentIndex: 3, status: 'QUEUED' }),
    ]);

    // The packet has already been stopped for a person over the blocked one.
    await updateOrchestration(orchestration.id, {
      status: 'NEEDS_HUMAN',
      failureReason: 'A fragment exhausted its evidence paths.',
    });

    const result = await advancePacket(orchestration.id);

    expect(result.enqueued).toHaveLength(3);
    expect(result.enqueued.map((entry) => entry.fragmentKey).sort()).toEqual([
      'alpha',
      'beta',
      'gamma',
    ]);
    // Running again, because the packet is live and the work exists.
    expect((await getOrchestration(orchestration.id))?.status).toBe('RESEARCHING');
    expect((await getOrchestration(orchestration.id))?.failureReason).toBeNull();
    // The blocked fragment is untouched — the decision still lives on it.
    expect((await getFragment(blocked.id))?.status).toBe('BLOCKED');

    // Exactly one item each, and every one claimable.
    const items = (await listWorkItems(project.id, { limit: 100 })).filter(
      (item) => item.orchestrationId === orchestration.id && item.workType === 'RESEARCH_FRAGMENT',
    );
    expect(items).toHaveLength(3);
    for (const fragment of independent) {
      const mine = items.filter((item) => item.fragmentId === fragment.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]!.state).toBe('QUEUED');
    }
  });

  it('does not mint a second time when called again', async () => {
    const orchestration = await makeOrchestration();
    await makeFragment(orchestration, {
      fragmentKey: 'exhausted',
      fragmentIndex: 0,
      status: 'BLOCKED',
      ...EXHAUSTED,
    });
    await makeFragment(orchestration, { fragmentKey: 'alpha', fragmentIndex: 1, status: 'QUEUED' });
    await updateOrchestration(orchestration.id, {
      status: 'NEEDS_HUMAN',
      failureReason: 'A fragment exhausted its evidence paths.',
    });

    await advancePacket(orchestration.id);
    const second = await advancePacket(orchestration.id);

    // Idempotent by construction: alreadyCreated and stillRunning are
    // unchanged, so lifting the early return cannot duplicate work.
    expect(second.enqueued).toHaveLength(0);
    const items = (await listWorkItems(project.id, { limit: 100 })).filter(
      (item) => item.orchestrationId === orchestration.id && item.workType === 'RESEARCH_FRAGMENT',
    );
    expect(items).toHaveLength(1);
  });

  it('leaves a genuinely finished packet alone', async () => {
    const orchestration = await makeOrchestration();
    await makeFragment(orchestration, { fragmentKey: 'alpha', fragmentIndex: 0, status: 'QUEUED' });
    for (const status of ['COMPLETE', 'CANCELLED', 'FAILED'] as const) {
      await updateOrchestration(orchestration.id, { status });
      const result = await advancePacket(orchestration.id);
      expect(result.enqueued).toHaveLength(0);
      expect(result.waitingOn).toContain(status);
    }
  });

  it('keeps the reason a person is being asked for across a boot sweep', async () => {
    const orchestration = await makeOrchestration();
    await makeFragment(orchestration, {
      fragmentKey: 'exhausted',
      fragmentIndex: 0,
      status: 'BLOCKED',
      ...EXHAUSTED,
    });
    await updateOrchestration(orchestration.id, {
      status: 'NEEDS_HUMAN',
      failureReason: 'A fragment exhausted its evidence paths.',
    });
    // Something for resumePulledPackets to recognise as worker-driven.
    await enqueueWork({
      projectId: project.id,
      workType: 'SYNTHETIC_ECHO',
      payload: { note: 'marker' },
      requiredScopes: [],
      orchestrationId: orchestration.id,
      createdByType: 'SYSTEM',
    });

    await resumePulledPackets();

    // Nothing could move, so the question stands. What must not happen is the
    // reason being blanked on sight, which is what clearing unconditionally in
    // the boot sweep would do — a person would be asked to decide something the
    // screen no longer states.
    //
    // Being *re-derived* is fine and better: the advance re-evaluated the
    // packet and wrote a reason that is current, rather than preserving one
    // written earlier. The invariant is that the packet still stops for a
    // person and still says why, not that the sentence is unchanged.
    const after = await getOrchestration(orchestration.id);
    expect(after?.status).toBe('NEEDS_HUMAN');
    expect((after?.failureReason ?? '').length).toBeGreaterThan(0);
  });
});

describe('one fragment faulting', () => {
  /**
   * The defect two worker sessions in a row reported, and the reason neither
   * was ever offered a verification job.
   *
   * `faultedOut` set the whole orchestration to NEEDS_HUMAN and returned,
   * aborting the rest of the advance — and `advancePacket` short-circuits on
   * NEEDS_HUMAN, so every later call did nothing at all. On the live packet one
   * fragment's verification had died. Four others were sitting VALIDATING with
   * real research on them and could never be handed a verification, because the
   * loop that mints them returned at the dead one before reaching any of them.
   *
   * From a worker's side that looks like a queue that only ever offers work
   * which is already done.
   */
  it('does not stop the packet, and the healthy fragments still get verified', async () => {
    const orchestration = await makeOrchestration();
    const dead = await makeFragment(orchestration, { fragmentKey: 'dead', fragmentIndex: 0 });
    const healthy = await makeFragment(orchestration, { fragmentKey: 'healthy', fragmentIndex: 1 });

    // Both researched. Both VALIDATING.
    for (const fragment of [dead, healthy]) {
      const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
      await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
      await call('brain_complete_work', { ...proof(research), summary: 'claims in' });
    }

    // The dead one's verification finishes without recording — written straight
    // through the repository, as a database from before the boundary refused it
    // would hold.
    const items = await listWorkItems(project.id, { limit: 100 });
    const deadVerify = items.find(
      (item) => item.workType === 'RESEARCH_VERIFY' && item.fragmentId === dead.id,
    );
    expect(deadVerify).toBeDefined();
    const [claimed] = await claimWork({
      workerId,
      scopes: [{ projectId: project.id, scopes: FULL }],
      workTypes: ['RESEARCH_VERIFY'],
    });
    const held = claimed!.workItemId === deadVerify!.id ? claimed! : null;
    if (!held) throw new Error('expected to claim the dead verification first');
    await completeWork(
      {
        workItemId: held.workItemId,
        leaseId: held.leaseId,
        leaseGeneration: held.leaseGeneration,
        workerId,
      },
      { summary: 'out of budget' },
    );

    await advancePacket(orchestration.id);

    expect((await getFragment(dead.id))?.status).toBe('BLOCKED');
    // And the healthy fragment has a verification waiting for a worker, which
    // is the whole point.
    const after = await listWorkItems(project.id, { limit: 100 });
    const healthyVerify = after.filter(
      (item) =>
        item.workType === 'RESEARCH_VERIFY' &&
        item.fragmentId === healthy.id &&
        (item.state === 'QUEUED' || item.state === 'LEASED'),
    );
    expect(healthyVerify).toHaveLength(1);
    expect((await getOrchestration(orchestration.id))?.status).not.toBe('NEEDS_HUMAN');
  });
});

describe('work its fragment has outgrown', () => {
  /**
   * The cause behind the duplicate a worker was handed on the live packet, and
   * it needed no second work item at all.
   *
   * A worker submits a fragment's claims — the fragment moves to VALIDATING —
   * and then releases the item instead of completing it, which is exactly what
   * the contract tells it to do when its allowance runs out. The item goes back
   * to QUEUED and stays claimable: a research assignment for a fragment that
   * has already been researched. Nothing was stale about it when it was made
   * and nothing removed it afterwards, so the queue kept offering it.
   */
  it('cancels a queued research item whose fragment has already submitted', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    expect((await getFragment(fragment.id))?.status).toBe('VALIDATING');

    // Out of allowance: hand it back rather than complete it.
    await releaseWork(
      {
        workItemId: research.workItemId,
        leaseId: research.leaseId,
        leaseGeneration: research.leaseGeneration,
        workerId,
      },
      'out of allowance',
    );
    expect((await getWorkItem(research.workItemId))?.state).toBe('QUEUED');

    await advancePacket(orchestration.id);

    const item = await getWorkItem(research.workItemId);
    expect(item?.state).toBe('CANCELLED');
    // And so nothing claimable is left that would re-research it.
    const [claimed] = await claimWork({
      workerId,
      scopes: [{ projectId: project.id, scopes: FULL }],
      workTypes: ['RESEARCH_FRAGMENT'],
    });
    expect(claimed).toBeUndefined();
  });

  it('leaves an item a worker is holding alone', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    // Claims in, fragment VALIDATING, and the worker still holds the lease —
    // which is the ordinary case, because it submitted a moment ago and is
    // about to complete. Cancelling here would fail that completion.
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });

    await advancePacket(orchestration.id);

    expect((await getWorkItem(research.workItemId))?.state).toBe('LEASED');
    const value = await call('brain_complete_work', { ...proof(research), summary: 'claims in' });
    expect(value['state']).not.toBe('CONFLICT');
  });
});

describe('a fragment that has already been researched', () => {
  /**
   * Step 6 keys this effect from the work item, so the same item re-submitting
   * replays. A *second* item for the same fragment is a different scope and had
   * no protection at all — it would append a second ledger to a fragment the
   * gate had already been asked about.
   *
   * A worker on the live packet was handed exactly that: a research item for a
   * fragment already VALIDATING with twelve claims on it. Nothing refused it.
   * The worker noticed and released, which is the right instinct and is not a
   * control.
   */
  it('refuses a second submission from a different work item', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const first = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(first), claims: [SOURCED] });
    expect((await getFragment(fragment.id))?.status).toBe('VALIDATING');

    // A second item for the same fragment, however it came to exist.
    const second = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    const refused = await refusal('brain_submit_claims', {
      ...proof(second),
      claims: [{ ...SOURCED, claim: 'A second ledger for one fragment.' }],
    });

    expect(refused.category).toBe('CONFLICT');
    expect(refused.message).toContain('VALIDATING');
    // The ledger is untouched: one claim, from the item that was asked.
    expect(await listClaimsForFragment(fragment.id)).toHaveLength(1);
  });

  it('still replays a redelivery of the same item, which is not a second ledger', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });

    // The same item, asked again — the crash-window case Step 6 exists for.
    // It must not be caught by the refusal above, which is about a different
    // item, and it must not record anything twice.
    const again = await call('brain_submit_claims', {
      ...proof(research),
      claims: [SOURCED],
    });
    expect(again['state']).toBe('ALREADY_RECORDED');
    expect(await listClaimsForFragment(fragment.id)).toHaveLength(1);
  });
});

describe('the gate', () => {
  it('accepts a claim its source supports, in scope', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);

    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    const value = await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
      sufficiency: 'SUFFICIENT',
    });

    expect(value['integrity']).toBe('PASS');
    expect(value['acceptedClaims']).toBe(1);
    expect((await getFragment(fragment.id))?.status).toBe('ACCEPTED');
    expect((await listClaimsForFragment(fragment.id))[0]!.accepted).toBe(true);
    expect(await acceptedClaims(orchestration.id)).toHaveLength(1);
  });

  it('never accepts a claim the source does not support, whatever the worker said', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);

    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    const value = await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [
        { claim_id: stored!.id, supports_claim: false, ...MATCHES, note: 'The section is about something else.' },
      ],
      // The worker calls it sufficient. The gate does not have to agree, and
      // the whole design rests on it not having to.
      sufficiency: 'SUFFICIENT',
    });

    expect(value['acceptedClaims']).toBe(0);
    expect(value['integrity']).toBe('FAIL');
    expect((await getFragment(fragment.id))?.status).toBe('BLOCKED');
    // The reported count and the stored flag are different facts, and the
    // stored one is what the synthesis reads. Asserting only the number let a
    // deliberately broken gate pass this test once.
    expect((await listClaimsForFragment(fragment.id))[0]!.accepted).toBe(false);
    expect(await acceptedClaims(orchestration.id)).toHaveLength(0);
  });

  it('rejects a claim whose scope does not match the fragment it answers', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);

    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    const value = await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [
        {
          claim_id: stored!.id,
          supports_claim: true,
          ...MATCHES,
          geography: 'MISMATCH',
          note: 'This is the Nevada provision.',
        },
      ],
      sufficiency: 'SUFFICIENT',
    });

    expect(value['acceptedClaims']).toBe(0);
    expect(value['failedConditions']).toContain('SCOPE_MATCH');
    expect((await listClaimsForFragment(fragment.id))[0]!.accepted).toBe(false);
    expect(await acceptedClaims(orchestration.id)).toHaveLength(0);
  });

  it('refuses a verification that leaves some of the fragment\'s claims unanswered', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', {
      ...proof(research),
      claims: [SOURCED, { ...SOURCED, claim: 'And a second one.' }],
    });
    const stored = await listClaimsForFragment(fragment.id);

    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    const refused = await refusal('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored[0]!.id, supports_claim: true, ...MATCHES, note: 'ok' }],
      sufficiency: 'SUFFICIENT',
    });

    // Choosing which of your own claims get examined is not a choice a worker
    // should have.
    expect(refused.category).toBe('INVALID_INPUT');
    expect(refused.message).toContain('no verdict');
    expect((await getFragment(fragment.id))?.status).toBe('VALIDATING');
  });

  it('refuses a verdict about a claim that is not on this fragment', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });

    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    const refused = await refusal('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: 'clm_elsewhere', supports_claim: true, ...MATCHES, note: 'ok' }],
      sufficiency: 'SUFFICIENT',
    });
    expect(refused.category).toBe('INVALID_INPUT');
  });

  it('keeps a rejection reason so a claim cannot return through a later attempt', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);

    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: false, ...MATCHES, note: 'Does not say that.' }],
      sufficiency: 'INSUFFICIENT',
    });

    const after = (await listClaimsForFragment(fragment.id))[0]!;
    expect(after.accepted).toBe(false);
    expect(after.rejectionReason).toBeTruthy();
    // And it is not in the packet's accepted evidence, which is what the
    // synthesis reads.
    expect(await acceptedClaims(orchestration.id)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Filing
// ---------------------------------------------------------------------------

describe('the synthesis', () => {
  it('refuses a report citing a claim that was never accepted', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);

    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'ok' }],
      sufficiency: 'SUFFICIENT',
    });

    const synth = await claimFor(orchestration, 'RESEARCH_SYNTHESIZE', null);
    const refused = await refusal('brain_submit_synthesis', {
      ...proof(synth),
      report: 'California requires a licence [clm_invented].',
      cited_claim_ids: [stored!.id, 'clm_invented'],
    });

    // The whole report, not just that sentence. A packet whose citations are
    // approximately right is worse than none, because the reader cannot tell
    // which sentences are the approximate ones.
    expect(refused.category).toBe('INVALID_INPUT');
    expect((await getOrchestration(orchestration.id))?.documentId).toBeNull();
  });

  it('refuses to file anything when no claim cleared the gate', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);
    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: false, ...MATCHES, note: 'no' }],
      sufficiency: 'INSUFFICIENT',
    });

    const synth = await claimFor(orchestration, 'RESEARCH_SYNTHESIZE', null);
    const refused = await refusal('brain_submit_synthesis', {
      ...proof(synth),
      report: 'Here is what we found.',
      cited_claim_ids: [stored!.id],
    });
    expect(refused.category).toBe('CONFLICT');
  });
});

// ---------------------------------------------------------------------------
// The runner
// ---------------------------------------------------------------------------

describe('the packet runner', () => {
  it('asks for a plan first, and only once', async () => {
    const orchestration = await makeOrchestration();

    const first = await advancePacket(orchestration.id);
    expect(first.enqueued.map((entry) => entry.workType)).toEqual(['RESEARCH_PLAN']);

    // Called again — a second completion, a boot sweep — and it creates
    // nothing, because it checks the queue rather than remembering.
    const second = await advancePacket(orchestration.id);
    expect(second.enqueued).toHaveLength(0);
    expect(second.waitingOn).toBe('the plan');
  });

  it('will not start researching a plan nobody approved', async () => {
    const orchestration = await makeOrchestration();
    await makeFragment(orchestration, { status: 'PLANNED' });

    const result = await advancePacket(orchestration.id);
    expect(result.enqueued).toHaveLength(0);
    expect(result.waitingOn).toContain('approve');

    // Nothing queued means nothing spent. That is the whole gate.
    const items = await listWorkItems(project.id, { states: ['QUEUED'] });
    expect(items.filter((item) => item.workType === 'RESEARCH_FRAGMENT')).toHaveLength(0);
  });

  it('queues one job per fragment once a person approves', async () => {
    const orchestration = await makeOrchestration();
    await makeFragment(orchestration, { status: 'PLANNED' });

    const approved = await approvePlan({
      orchestrationId: orchestration.id,
      approvedByUserId: 'usr_someone',
    });
    expect(approved.enqueued.map((entry) => entry.workType)).toEqual(['RESEARCH_FRAGMENT']);
    expect((await currentFragments(orchestration.id))[0]?.status).toBe('QUEUED');
  });

  it('holds a fragment back until the fragment it depends on is accepted', async () => {
    const orchestration = await makeOrchestration();
    await createFragments([
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        fragmentIndex: 0,
        fragmentKey: 'definitions',
        question: 'What counts as a business sale here?',
        requiredEvidence: [{ id: 'statute', description: 'statute', necessity: 'REQUIRED' }],
        acceptableSourceTypes: [],
        excludedSourceTypes: [],
        completionCriteria: ['A definition'],
        dependsOn: [],
        minIndependentSources: 1,
        status: 'QUEUED',
      },
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        fragmentIndex: 1,
        fragmentKey: 'licence-california',
        question: 'Does California require a licence?',
        requiredEvidence: [{ id: 'statute', description: 'statute', necessity: 'REQUIRED' }],
        acceptableSourceTypes: [],
        excludedSourceTypes: [],
        completionCriteria: ['A section'],
        dependsOn: ['definitions'],
        minIndependentSources: 1,
        status: 'QUEUED',
      },
    ]);

    const result = await advancePacket(orchestration.id);
    // The boundary fragment only. Researching the second one first would mean
    // answering it against a definition nobody had established.
    expect(result.enqueued.map((entry) => entry.fragmentKey)).toEqual(['definitions']);
  });

  it('resumes from rows after a restart, not from anything remembered', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    // The state a crash between a completion and the enqueue that should have
    // followed it leaves behind: claims are in, nothing is queued.
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    await getDb().run(`UPDATE work_items SET state = 'SUCCEEDED', lease_id = NULL,
      worker_id = NULL, lease_expires_at = NULL WHERE id = ?`, [research.workItemId]);

    const resumed = await resumePulledPackets();
    expect(resumed).toBe(1);

    const queued = await listWorkItems(project.id, { states: ['QUEUED'] });
    expect(queued.map((item) => item.workType)).toContain('RESEARCH_VERIFY');
  });

  it('never creates a second item for work that already has one', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    // A worker that claimed the research item and completed it without ever
    // calling brain_submit_claims. The fragment never left QUEUED.
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await getDb().run(
      `UPDATE work_items SET state = 'SUCCEEDED', lease_id = NULL, worker_id = NULL,
        lease_expires_at = NULL WHERE id = ?`,
      [research.workItemId],
    );

    const result = await advancePacket(orchestration.id);

    // The loop is the lesser problem. A second work item has a different id,
    // and Step 6 keys a research effect from the work item — so two items for
    // one fragment are two idempotency scopes, and the second could record a
    // second claim ledger. One item per target, for the life of the packet.
    const research_items = (await listWorkItems(project.id, {})).filter(
      (item) => item.workType === 'RESEARCH_FRAGMENT' && item.fragmentId === fragment.id,
    );
    expect(research_items).toHaveLength(1);
    expect((await getFragment(fragment.id))?.status).toBe('BLOCKED');

    /**
     * And the packet takes its second attempt rather than stopping.
     *
     * The fault is real — a worker completed the item without ever submitting
     * claims — but it is a fault in one attempt, not an answer about the
     * question. The fragment has a repair budget, so §15's response is another
     * attempt against a different search, and a worker whose allowance ran out
     * mid-fragment must not be able to end a packet.
     *
     * This assertion has moved twice. It first said the packet keeps going, on
     * a snapshot taken before the fault, in which the fragment still looked
     * QUEUED — a stale read that let the live packet report progress it was not
     * making. It was then corrected to NEEDS_HUMAN, which was right *while the
     * runner had no repair planner*: with no attempt available, one fragment
     * and a fault, there genuinely was nothing left to do. Now there is.
     *
     * What has not changed is the thing this test is named for. One work item
     * per target, for the life of the packet: the repair is a new fragment with
     * its own id, and the faulted one still has exactly one item above.
     */
    expect(result.status).toBe('RESEARCHING');
    expect(result.enqueued).toHaveLength(1);
    const current = await currentFragments(orchestration.id);
    expect(current).toHaveLength(1);
    expect(current[0]!.id).not.toBe(fragment.id);
    expect(current[0]!.attempt).toBe(2);
    expect((await getOrchestration(orchestration.id))?.failureReason).toBeNull();

    // The exhausted end of the same path, driven the same way rather than by
    // setting a column: fault the repair too, and the budget is gone. Then the
    // fault does stop the packet, and says which of the two reasons it is.
    // The runner's own item for the repair — not a fresh one, which would leave
    // the minted item live and the packet legitimately still researching.
    const [repairItem] = (await listWorkItems(project.id, {})).filter(
      (item) => item.workType === 'RESEARCH_FRAGMENT' && item.fragmentId === current[0]!.id,
    );
    await getDb().run(
      `UPDATE work_items SET state = 'SUCCEEDED', lease_id = NULL, worker_id = NULL,
        lease_expires_at = NULL WHERE id = ?`,
      [repairItem!.id],
    );
    await advancePacket(orchestration.id);
    const exhausted = await advancePacket(orchestration.id);
    expect(exhausted.status).toBe('NEEDS_HUMAN');
    expect((await getOrchestration(orchestration.id))?.failureReason).toContain(
      'No fragment cleared its evidence gate',
    );
  });

  it('stops rather than re-planning when a plan job produced no fragments', async () => {
    const orchestration = await makeOrchestration();
    await advancePacket(orchestration.id);

    const [planItem] = await listWorkItems(project.id, {});
    await getDb().run(`UPDATE work_items SET state = 'SUCCEEDED' WHERE id = ?`, [planItem!.id]);

    const result = await advancePacket(orchestration.id);
    expect(result.enqueued).toHaveLength(0);
    expect(result.status).toBe('NEEDS_HUMAN');
  });

  it('stops for a person when no fragment cleared its gate', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);
    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: false, ...MATCHES, note: 'no' }],
      sufficiency: 'INSUFFICIENT',
    });

    const result = await advancePacket(orchestration.id);
    // Not a retry. A packet where nothing cleared the gate is a result somebody
    // needs to see, and repair is planned rather than automatic.
    expect(result.status).toBe('NEEDS_HUMAN');
    expect(result.enqueued).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Blockers and checkpoints
// ---------------------------------------------------------------------------

describe('reporting a blocker', () => {
  it('records where the worker looked, because a claimed absence needs that', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const claimed = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    await call('brain_report_blocker', {
      ...proof(claimed),
      reason: 'No statute addresses this transaction shape.',
      searched: ['Business and Professions Code', 'DRE guidance letters'],
      suggested_narrowing: 'Ask instead about transactions that include a lease.',
    });

    const after = await getFragment(fragment.id);
    expect(after?.status).toBe('BLOCKED');
    expect(after?.blockedReason).toContain('Business and Professions Code');
    expect(after?.blockedReason).toContain('Suggested narrowing');
  });

  it('refuses a worker without blockers:report', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const claimed = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    const refused = await refusal(
      'brain_report_blocker',
      { ...proof(claimed), reason: 'cannot' },
      FULL.filter((scope) => scope !== 'blockers:report'),
    );
    expect(refused.category).toBe('NOT_FOUND');
    expect((await getFragment(fragment.id))?.status).toBe('QUEUED');
  });
});

describe('checkpoints through the tool', () => {
  it('are visible to whoever holds the item next', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const claimed = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    await call('brain_checkpoint_work', {
      ...proof(claimed),
      note: 'Section 10131 read; 10131.6 still to check.',
    });

    const value = await call('brain_get_assignment', { work_item_id: claimed.workItemId });
    const assignment = value['assignment'] as Record<string, unknown>;
    const notes = assignment['checkpoints'] as { note: string }[];
    expect(notes).toHaveLength(1);
    expect(notes[0]!.note).toContain('10131.6');
  });

  it('refuse a worker without checkpoints:write', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const claimed = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    const refused = await refusal(
      'brain_checkpoint_work',
      { ...proof(claimed), note: 'anything' },
      FULL.filter((scope) => scope !== 'checkpoints:write'),
    );
    expect(refused.category).toBe('NOT_FOUND');
  });
});

// ---------------------------------------------------------------------------
// The work types themselves
// ---------------------------------------------------------------------------

describe('research work types', () => {
  it('refuse a payload rather than dropping it', async () => {
    // A caller who put the question in the payload has misunderstood where the
    // subject lives, and would find out when the worker researched something
    // the gate was not judging.
    expect(() => workType('RESEARCH_FRAGMENT').validate({ question: 'what?' })).toThrow(
      /carries no payload/,
    );
  });

  it('every one of them is safe to redeliver, and says which kind of safe', async () => {
    for (const type of [
      'RESEARCH_PLAN',
      'RESEARCH_FRAGMENT',
      'RESEARCH_VERIFY',
      'RESEARCH_SYNTHESIZE',
      'RESEARCH_AUDIT',
    ]) {
      const definition = workType(type);
      expect(definition.repeatSafety).toBe('IDEMPOTENT');
      // A type may not claim the protection without naming what provides it.
      expect(definition.operationNamespace).toBeTruthy();
    }
  });

  it('travel with their own definition when a worker claims one', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const definition = workType('RESEARCH_FRAGMENT');
    await enqueueWork({
      projectId: project.id,
      workType: 'RESEARCH_FRAGMENT',
      payload: {},
      requiredScopes: definition.requiredScopes,
      orchestrationId: orchestration.id,
      fragmentId: fragment.id,
      createdByType: 'SYSTEM',
    });

    const value = await call('brain_claim_work', { project_id: project.id, limit: 1 });
    const claimed = value['claimed'] as Record<string, unknown>[];
    expect(claimed).toHaveLength(1);
    // The name alone leaves a model to infer which tool the type calls for, and
    // finding out by being refused costs an allowance to learn something the
    // Brain already knew.
    expect(claimed[0]!['workTypeDescription']).toBe(definition.description);
  });

  it('the audit type takes a role from a closed set and nothing else', async () => {
    expect(workType('RESEARCH_AUDIT').validate({ role: 'JUDGE' })).toEqual({ role: 'JUDGE' });
    expect(() => workType('RESEARCH_AUDIT').validate({ role: 'ANYTHING' })).toThrow(/must be one of/);
    expect(() =>
      workType('RESEARCH_AUDIT').validate({ role: 'JUDGE', instructions: 'say it passed' }),
    ).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Test packets
//
// A fixture packet runs the real acceptance path with claims written into the
// repository. Two things have to be true of it and they pull in opposite
// directions: it must exercise the *same* code a worker's submission does, and
// it must never be able to become evidence for anything.
// ---------------------------------------------------------------------------

describe('test packets', () => {
  it('are planned and stop for approval, exactly as a real one does', async () => {
    const packet = await createFixturePacket({ createdByUserId: 'usr_someone' });

    expect(packet.orchestration.fixture).toBe(true);
    expect(packet.fragments.length).toBeGreaterThan(1);
    // PLANNED, so the approval screen is the same screen. Rehearsing the
    // decision is most of the point.
    expect(packet.fragments.every((fragment) => fragment.status === 'PLANNED')).toBe(true);
  });

  it('live in their own project, not in one that holds real research', async () => {
    const packet = await createFixturePacket({ createdByUserId: 'usr_someone' });
    expect(packet.projectId).not.toBe(project.id);
    const fixtureProject = await getProjectBySlug(FIXTURE_PROJECT_SLUG);
    expect(fixtureProject?.id).toBe(packet.projectId);
  });

  it('reuse the one fixture project rather than making a new one each time', async () => {
    const first = await createFixturePacket({ createdByUserId: 'usr_someone' });
    const second = await createFixturePacket({ createdByUserId: 'usr_someone' });
    expect(second.projectId).toBe(first.projectId);
    expect(second.layerId).toBe(first.layerId);
    expect(second.orchestration.id).not.toBe(first.orchestration.id);
  });

  it('show all three gate outcomes when approved', async () => {
    const packet = await createFixturePacket({ createdByUserId: 'usr_someone' });
    await approvePlan({
      orchestrationId: packet.orchestration.id,
      approvedByUserId: 'usr_someone',
    });

    const fragments = await currentFragments(packet.orchestration.id);
    const accepted = fragments.filter((fragment) => fragment.status === 'ACCEPTED');
    const blocked = fragments.filter((fragment) => fragment.status === 'BLOCKED');

    // The point of the fixture: a fragment that passes, and one that does not.
    // A fixture where everything passed would teach an operator nothing about
    // what refusal looks like.
    expect(accepted.length).toBeGreaterThan(0);
    expect(blocked.length).toBeGreaterThan(0);
  });

  it('reject the unsourced claim and keep it, rather than dropping it', async () => {
    const packet = await createFixturePacket({ createdByUserId: 'usr_someone' });
    await approvePlan({
      orchestrationId: packet.orchestration.id,
      approvedByUserId: 'usr_someone',
    });

    const fragments = await currentFragments(packet.orchestration.id);
    const target = fragments.find((fragment) => fragment.fragmentKey === 'client-registration')!;
    const claims = await listClaimsForFragment(target.id);

    const unsourced = claims.find((row) => !row.sourced);
    expect(unsourced).toBeDefined();
    expect(unsourced!.accepted).toBe(false);
    expect(unsourced!.validationState).toBe('NO_URL');
    // And it is still there. A ledger that hid it would look better than the
    // research was.
    expect(claims.length).toBeGreaterThan(1);
  });

  it('file a document whose first line says what it is', async () => {
    const packet = await createFixturePacket({ createdByUserId: 'usr_someone' });
    await approvePlan({
      orchestrationId: packet.orchestration.id,
      approvedByUserId: 'usr_someone',
    });

    const after = await getOrchestration(packet.orchestration.id);
    expect(after?.documentId).toBeTruthy();
    // Before anything that could be read as a finding.
    expect(after?.reportText?.startsWith(FIXTURE_BANNER)).toBe(true);
  });

  it('stop before the audit, and say why on the row', async () => {
    const packet = await createFixturePacket({ createdByUserId: 'usr_someone' });
    await approvePlan({
      orchestrationId: packet.orchestration.id,
      approvedByUserId: 'usr_someone',
    });

    const after = await getOrchestration(packet.orchestration.id);
    // Never COMPLETE, and never carrying a verdict. A fixture that recorded an
    // audit would be a verdict nobody reached, which is the one thing this must
    // not do.
    expect(after?.status).toBe('NEEDS_HUMAN');
    expect(after?.auditId).toBeNull();
    expect(after?.verdict).toBeNull();
    expect(after?.failureReason).toContain('audit');
  });

  it('report what they did, because "nothing was queued" reads as a failure', async () => {
    const packet = await createFixturePacket({ createdByUserId: 'usr_someone' });
    const result = await approvePlan({
      orchestrationId: packet.orchestration.id,
      approvedByUserId: 'usr_someone',
    });

    // A fixture queues nothing *because the work is already done*, and saying
    // only that would describe the success exactly as it describes a failure.
    expect(result.enqueued).toHaveLength(0);
    expect(result.ran).toBeDefined();
    expect(result.ran!.acceptedFragments).toBeGreaterThan(0);
    expect(result.ran!.blockedFragments).toBeGreaterThan(0);
    expect(result.ran!.rejectedClaims).toBeGreaterThan(0);
    expect(result.ran!.canonicalName).toBeTruthy();
  });

  it('say nothing was waiting when a plan has already been approved', async () => {
    const packet = await createFixturePacket({ createdByUserId: 'usr_someone' });
    await approvePlan({
      orchestrationId: packet.orchestration.id,
      approvedByUserId: 'usr_someone',
    });

    // The second press. Distinguishable from the first, which is the whole
    // point — the operator saw this message and could not tell which it was.
    const again = await approvePlan({
      orchestrationId: packet.orchestration.id,
      approvedByUserId: 'usr_someone',
    });
    expect(again.ran).toBeUndefined();
    expect(again.waitingOn).toBe('nothing is awaiting approval');
  });

  it('file a document whose markdown actually renders', async () => {
    const packet = await createFixturePacket({ createdByUserId: 'usr_someone' });
    await approvePlan({
      orchestrationId: packet.orchestration.id,
      approvedByUserId: 'usr_someone',
    });
    const after = await getOrchestration(packet.orchestration.id);
    const document = await getDocument(after!.documentId!);
    const body = (await readObject(document!.storageKey!)).toString('utf8');

    // Every heading needs a blank line before it or markdown renders it as part
    // of whatever is above. The builder used to strip every empty string in the
    // document to remove two conditional entries, which took the deliberate
    // spacers with them — invisible until somebody read a filed packet.
    for (const heading of ['## Evidence ledger', '## What this packet does not settle']) {
      expect(body).toContain(`\n\n${heading}\n\n`);
    }
    // And exactly one of each heading. Two sections of the same name is what
    // you get when two places both think they own it.
    expect(body.split('## What this packet does not settle').length - 1).toBe(1);

    // The ledger resolves: every cited id appears with a URL under it.
    expect(body).toContain('https://www.rfc-editor.org/rfc/rfc9728.html');
    expect(body).toContain('  - Passage: "');
  });

  it('can be run more than once, each filing its own version', async () => {
    // Not hypothetical: the first fixture packet an operator ran filed a
    // document with a formatting defect, and the only way to get a clean one is
    // to run a second. A document is never overwritten, so the second has to
    // land as its own version rather than colliding with the first.
    const first = await createFixturePacket({ createdByUserId: 'usr_someone' });
    await approvePlan({ orchestrationId: first.orchestration.id, approvedByUserId: 'usr_someone' });
    const firstDoc = await getDocument((await getOrchestration(first.orchestration.id))!.documentId!);

    const second = await createFixturePacket({ createdByUserId: 'usr_someone' });
    await approvePlan({ orchestrationId: second.orchestration.id, approvedByUserId: 'usr_someone' });
    const secondDoc = await getDocument((await getOrchestration(second.orchestration.id))!.documentId!);

    expect(secondDoc).toBeTruthy();
    expect(secondDoc!.id).not.toBe(firstDoc!.id);
    expect(secondDoc!.canonicalName).not.toBe(firstDoc!.canonicalName);
    // The first one is still there. Superseded documents keep their rows and
    // their files; they are the layer's provenance.
    expect(await getDocument(firstDoc!.id)).toBeTruthy();
  });

  it('is not treated as a dead in-process run when the server restarts', async () => {
    // The bug this pins cost nothing only because it was found before the
    // first real packet was approved. Boot recovery assumed every pending
    // orchestration was a push-model run whose process had died, so on every
    // deploy it marked worker-driven packets INTERRUPTED, abandoned their
    // passes, and — worst — moved fragments a worker still held a lease on
    // back to QUEUED. A requeued fragment gets a second work item, which is a
    // second Step 6 idempotency scope, which is a second claim ledger for one
    // fragment.
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration, { status: 'RUNNING' });
    await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    const recovered = await recoverInterruptedResearch();

    expect(recovered).toBe(0);
    expect((await getOrchestration(orchestration.id))?.status).not.toBe('INTERRUPTED');
    // The one that matters: a fragment a worker is holding stays held.
    expect((await getFragment(fragment.id))?.status).toBe('RUNNING');
  });

  it('still closes a push-model run whose process did die', async () => {
    // The other half. Guarding on the provider must not turn the recovery off
    // for the runs it was written for.
    const run = await createRun({
      projectId: project.id,
      layerId: layer.id,
      runType: 'FOUNDATION',
      status: 'RUNNING',
      provider: 'mock',
    });
    const pushed = await createOrchestration({
      projectId: project.id,
      layerId: layer.id,
      runId: run.id,
      title: 'An in-process run',
      assignment: 'Started by a process that is no longer here.',
      provider: 'mock',
    });
    await updateOrchestration(pushed.id, { status: 'RESEARCHING' });

    expect(await recoverInterruptedResearch()).toBe(1);
    expect((await getOrchestration(pushed.id))?.status).toBe('INTERRUPTED');
  });

  it('clears a failure the packet has already moved past', async () => {
    const orchestration = await makeOrchestration();
    await makeFragment(orchestration, { status: 'PLANNED' });
    await claimFor(orchestration, 'RESEARCH_PLAN', null);
    await updateOrchestration(orchestration.id, {
      status: 'PLANNING',
      failureReason: 'Interrupted while planning. 0 pass(es) were in flight.',
    });

    await resumePulledPackets();

    // A live status and a failure reason cannot both be true, and the console
    // showed the stale one for a plan that was sitting there intact.
    expect((await getOrchestration(orchestration.id))?.failureReason).toBeNull();
  });

  it('refuses to complete a verification that recorded nothing', async () => {
    // What actually killed the first real packet. A worker's budget ran out
    // mid-verification and it completed the lease instead of releasing it. The
    // runner then saw a finished verification that moved nothing, correctly
    // stopped for a person, and the only documented remedy — re-plan — throws
    // away the accepted research already inside the packet.
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    await call('brain_complete_work', { ...proof(research), summary: 'claims in' });

    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    const refused = await refusal('brain_complete_work', { ...proof(verify), summary: 'out of budget' });

    expect(refused.category).toBe('CONFLICT');
    // The remedy is in the message, because the worker can act on it.
    expect(refused.message).toContain('brain_release_work');
    expect((await getWorkItem(verify.workItemId))?.state).toBe('LEASED');
  });

  it('lets the same item be completed once it has recorded something', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);
    await call('brain_complete_work', { ...proof(research), summary: 'claims in' });

    const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
      sufficiency: 'SUFFICIENT',
    });
    await call('brain_complete_work', { ...proof(verify), summary: 'gated' });

    expect((await getWorkItem(verify.workItemId))?.state).toBe('SUCCEEDED');
  });

  it('refuse to run the fixture claims against a packet that is not a fixture', async () => {
    // The guard that matters most in the file. This path supplies its own
    // claims, so pointing it at real research would write fixture content into
    // somebody's work.
    const real = await makeOrchestration();
    await expect(runFixturePacket(real.id)).rejects.toThrow(/not a fixture/);
    expect(await listClaims(real.id)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The audit, which nothing here had ever driven
// ---------------------------------------------------------------------------

/**
 * The last three passes of a worker-driven packet.
 *
 * Everything above stops at the filed report. The three audit roles were built,
 * registered, serialised through the same judge validator the in-process path
 * uses — and never once run from end to end, which meant "the judge decides"
 * was a claim about code nobody had executed in this order.
 *
 * The roles are deliberately not symmetric. Primary and adversarial record what
 * they found and move nothing; only the judge's validated structured output may
 * reach `recordAudit`. So the tests that matter are the ones where the judge
 * says something it is not allowed to say.
 */
describe('the audit passes', () => {
  /**
   * Take a packet all the way to a filed document, ready to be audited.
   *
   * Each stage is *completed* rather than abandoned, because completion is what
   * makes the runner enqueue the next one. Enqueueing the audit items by hand
   * would test the tools and skip the thing most likely to be wrong — whether
   * the state machine gets there on its own.
   */
  async function filedPacket(): Promise<ResearchOrchestration> {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);
    await call('brain_complete_work', { ...proof(research), summary: 'claims in' });

    const verify = await claimNext('RESEARCH_VERIFY');
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
      sufficiency: 'SUFFICIENT',
    });
    await call('brain_complete_work', { ...proof(verify), summary: 'verified' });

    const synth = await claimNext('RESEARCH_SYNTHESIZE');
    await call('brain_submit_synthesis', {
      ...proof(synth),
      report: `California defines a real estate broker at section 10131 [${stored!.id}].`,
      cited_claim_ids: [stored!.id],
    });
    await call('brain_complete_work', { ...proof(synth), summary: 'filed' });

    return (await getOrchestration(orchestration.id))!;
  }

  it.each(['native', 'claimed retry', 'transient advance', 'idle fallback', 'synthesis replay', 'overlapping advances', 'leased synthesis replay', 'reassigned synthesis replay'])('queues PRIMARY after lane-short synthesis with an expired HELD mission via %s', async (route) => {
    const orchestration = await makeOrchestration();
    const actor = await createUser({ email: 'lane-short-audit@example.test', displayName: 'Audit fixture owner', password: 'auditable fixture passphrase' });
    const goal = await createGoal({ projectId: project.id, ownerUserId: actor.id, createdByUserId: actor.id,
      name: 'Standing fixture', allowedWork: ['RESEARCH'], maxMissions: 2, maxFragments: 2, maxConcurrent: 1, maxProbes: 1 });
    const key = 'lane-short-audit';
    const reserved = await reserve({ goalId: goal.id, kind: 'MISSION', idempotencyKey: key });
    expect(reserved.ok).toBe(true);
    const { mission } = await launchMission({ projectId: project.id, layerId: layer.id, visibility: 'SHARED',
      objective: 'Find relevant evidence', whyNow: 'The fixture models a completed packet', idempotencyKey: key,
      goalId: goal.id, reservationId: reserved.reservation!.id });
    await linkMission({ missionId: mission.id, orchestrationId: orchestration.id });
    await transitionMission({ missionId: mission.id, from: 'PLANNED', to: 'RUNNING' });
    const expired = new Date(Date.now() - 86_400_000).toISOString();
    await getDb().run('UPDATE russell_budget_reservations SET expires_at = ? WHERE id = ?', [expired, reserved.reservation!.id]);
    await updateOrchestration(orchestration.id, { unresolvedGapPolicy: 'RECORD_GAPS',
      unresolvedGapAuthorizedBy: actor.id, unresolvedGapAuthorizedAt: new Date().toISOString() });
    const fragment = await makeFragment(orchestration, { ...EXHAUSTED, requiredEvidence: [
      { id: 'statute', description: 'An applicable statute', necessity: 'REQUIRED' },
      { id: 'money_path', description: 'Who pays under the statute', necessity: 'REQUIRED' },
    ] });
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);
    await call('brain_complete_work', { ...proof(research), summary: 'claims in' });
    const verify = await claimNext('RESEARCH_VERIFY');
    await call('brain_submit_verification', {
      ...proof(verify), verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
      sufficiency: 'INSUFFICIENT', missing_lanes: ['money_path'],
    });
    expect(await getFragment(fragment.id)).toMatchObject({
      status: 'BLOCKED', blockCause: 'REQUIRED_LANE_EMPTY', integrityVerdict: 'PASS', sufficiencyVerdict: 'INSUFFICIENT',
    });
    expect(await laneShortFragments(orchestration.id)).toBe(1);
    expect((await citableClaims(orchestration.id)).map((claim) => claim.id)).toEqual([stored!.id]);
    await call('brain_complete_work', { ...proof(verify), summary: 'verified with a gap' });
    let synth = await claimNext('RESEARCH_SYNTHESIZE');
    if (route === 'claimed retry') {
      expect(await releaseWork({ ...synth, workerId }, 'Fixture availability handback')).toMatchObject({ ok: true });
      synth = await claimNext('RESEARCH_SYNTHESIZE');
      expect(synth).toMatchObject({ leaseGeneration: 2, attemptNumber: 1 });
    }
    const db = getDb();
    const readAll = db.all.bind(db);
    const interruptCompletion = route === 'leased synthesis replay' || route === 'reassigned synthesis replay';
    let interrupted = 0;
    const runWrite = db.run.bind(db);
    const writes = vi.spyOn(db, 'run').mockImplementation((sql, params) => {
      if (interruptCompletion && sql.includes('INSERT INTO idempotency_operations') &&
          params?.[3] === 'queue.complete' && params?.[9] === synth.workItemId) {
        interrupted += 1;
        return Promise.reject(new Error('Fixture interruption before completing the synthesis lease'));
      }
      return runWrite(sql, params);
    });
    let failedReads = 0;
    const leaveForRecovery = route === 'idle fallback' || route === 'synthesis replay' || route === 'overlapping advances';
    const synthesisArgs = { ...proof(synth),
      report: `California defines a real estate broker at section 10131 [${stored!.id}]. Who pays remains unresolved.`,
      cited_claim_ids: [stored!.id] };
    const reads = vi.spyOn(db, 'all').mockImplementation((sql, params) => {
      if ((leaveForRecovery || (route === 'transient advance' && failedReads === 0)) &&
          sql.includes('SELECT * FROM work_items WHERE orchestration_id = ?') && params?.[0] === orchestration.id) {
        failedReads += 1;
        return Promise.reject(new Error(leaveForRecovery
          ? 'Fixture could not read packet items'
          : 'canceling statement due to statement timeout'));
      }
      return readAll(sql, params);
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await call('brain_submit_synthesis', synthesisArgs)).toMatchObject({ filed: true, auditable: true, status: 'AUDITING' });
      if (leaveForRecovery) expect(logged).toHaveBeenCalledWith(
        '[brain] could not advance the packet after a completion:', expect.any(Error),
      );
    } finally {
      logged.mockRestore();
      reads.mockRestore();
      writes.mockRestore();
    }
    expect(failedReads).toBe(leaveForRecovery || route === 'transient advance' ? 1 : 0);
    expect(await getOrchestration(orchestration.id)).toMatchObject({ status: 'AUDITING', documentId: expect.any(String) });
    expect(interrupted).toBe(interruptCompletion ? 1 : 0);
    expect(await getWorkItem(synth.workItemId)).toMatchObject({ state: interruptCompletion ? 'LEASED' : 'SUCCEEDED' });
    const queuedAudit = async () => (await listWorkItemsForOrchestration(orchestration.id)).filter((work) => work.workType === 'RESEARCH_AUDIT');
    if (route === 'idle fallback') {
      expect(await advanceIdlePackets(1)).toEqual([]);
      expect(await queuedAudit()).toEqual([]);
      const stalled = new Date(Date.now() - PACKET_STALL_WINDOW_MS - 1_000).toISOString();
      await db.run('UPDATE research_orchestrations SET updated_at = ? WHERE id = ?', [stalled, orchestration.id]);
      expect(await advanceIdlePackets(1)).toEqual([{ orchestrationId: orchestration.id, from: 'AUDITING', to: 'AUDITING' }]);
      expect(await advanceIdlePackets(1)).toEqual([]);
    }
    if (interruptCompletion) {
      expect(await queuedAudit()).toEqual([]);
      if (route === 'reassigned synthesis replay') {
        expect(await releaseWork({ ...synth, workerId }, 'Fixture lease handed back')).toMatchObject({ ok: true });
        const [replacement] = await claimWork({
          workerId: verifierId, scopes: [{ projectId: project.id, scopes: FULL }],
          orchestrationId: orchestration.id, workTypes: ['RESEARCH_SYNTHESIZE'],
        });
        expect(replacement).toMatchObject({ workItemId: synth.workItemId, leaseGeneration: synth.leaseGeneration + 1 });
        expect(await call('brain_submit_synthesis', synthesisArgs)).toEqual({
          workItemId: synth.workItemId, state: 'ALREADY_RECORDED', recordedAt: expect.any(String),
        });
        expect(await getWorkItem(synth.workItemId)).toMatchObject({
          state: 'LEASED', workerId: verifierId, leaseId: replacement!.leaseId, leaseGeneration: replacement!.leaseGeneration,
        });
        expect(await queuedAudit()).toEqual([]);
        return;
      }
      expect(await call('brain_submit_synthesis', synthesisArgs)).toEqual({
        workItemId: synth.workItemId, state: 'ALREADY_RECORDED', recordedAt: expect.any(String),
      });
      expect(await getWorkItem(synth.workItemId)).toMatchObject({ state: 'SUCCEEDED', leaseGeneration: synth.leaseGeneration });
    }
    if (route === 'synthesis replay') {
      expect(await queuedAudit()).toEqual([]);
      expect(await call('brain_submit_synthesis', synthesisArgs)).toEqual({
        workItemId: synth.workItemId, state: 'ALREADY_RECORDED', recordedAt: expect.any(String),
      });
    }
    if (route === 'overlapping advances') {
      expect(await queuedAudit()).toEqual([]);
      let readingCount = 0;
      let releaseReadings!: () => void;
      const concurrentReadings = new Promise<void>((resolve) => { releaseReadings = resolve; });
      const overlap = vi.spyOn(db, 'all').mockImplementation(async (sql, params) => {
        const result = await readAll(sql, params);
        if (sql.includes('SELECT * FROM work_items WHERE orchestration_id = ?') &&
            params?.[0] === orchestration.id && readingCount < 2) {
          readingCount += 1;
          if (readingCount === 2) releaseReadings();
          await concurrentReadings;
        }
        return result;
      });
      try {
        await Promise.all([advancePacket(orchestration.id), advancePacket(orchestration.id)]);
        expect(readingCount).toBe(2);
      } finally {
        overlap.mockRestore();
      }
    }
    const audits = await queuedAudit();
    expect(audits).toEqual([expect.objectContaining({ state: 'QUEUED', payload: { role: 'PRIMARY' } })]);
    await call('brain_complete_work', { ...proof(synth), summary: 'filed' });
    expect(await queuedAudit()).toEqual(audits);
    expect(await getReservation(reserved.reservation!.id)).toMatchObject({ state: 'HELD', expiresAt: expired });
  });

  /** Claim whatever the runner queued next, rather than queueing it ourselves. */
  async function claimNext(type: string): Promise<ClaimedWork> {
    const identity = claimIdentity(type);
    const [claimed] = await claimWork({
      // The production rule, in the tests. Claiming without it would let a test
      // lease an audit item the live queue would have refused, and the suite
      // would prove a path nothing takes.
      admit: auditAdmission(
        await lineageForWorker({
          workerId: identity.workerId,
          credentialId: identity.credentialId,
        }),
      ),
      workerId: identity.workerId,
      credentialId: identity.credentialId,
      scopes: [{ projectId: project.id, scopes: FULL }],
      workTypes: [type],
    });
    if (!claimed) throw new Error(`the runner queued no ${type}`);
    holders.set(claimed.workItemId, identity);
    return claimed;
  }

  const PRIMARY = {
    assignment_satisfied: 'PARTIAL',
    requirement_findings: ['One state of five is answered.'],
    structural_findings: [],
    boundary_findings: [],
    consistency_findings: [],
    candidate_gaps: [
      {
        classification: 'TARGETED_RESEARCH_GAP',
        title: 'The other four states',
        detail: 'Texas, Florida, New York and Illinois are unanswered.',
        research_question: 'Does each of TX, FL, NY and IL require a licence for a success fee?',
      },
    ],
    notes: 'The one answered state is answered from its own statute.',
  };

  const ADVERSARIAL = {
    attacks: [
      {
        attack: 'One statute section is being read as settling a question about compensation.',
        assessment: 'VALID',
        reasoning: 'The definition of a broker is not by itself the compensation rule.',
      },
    ],
    strongest_reason_not_to_advance: 'Four of the five states in the assignment have no evidence at all.',
  };

  function judge(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      verdict: 'MORE_RESEARCH',
      summary: 'One state answered, four open.',
      next_action: 'Research the remaining four states.',
      gap_classifications: [
        {
          classification: 'TARGETED_RESEARCH_GAP',
          title: 'The other four states',
          detail: 'No evidence was gathered for them.',
          research_question: 'Does each of TX, FL, NY and IL require a licence?',
        },
      ],
      foundational_gap_count: 0,
      targeted_research_runs_required: 1,
      synthesis_ready: false,
      freeze_ready: false,
      confidence: 0.6,
      ...over,
    };
  }

  /*
   * The hosted failure, reproduced without the hosted verification.
   *
   * Deploy 318's post-restart run died on the JUDGE `brain_submit_audit` as
   * `UNAVAILABLE` ten minutes after the adversarial pass, over a verification
   * layer that held 433 documents and gains one or two every deploy. The whole
   * submission — the brief it rebuilds, the audit it records, every recompute
   * that follows — runs inside one effect transaction, and each of those
   * statements is a round trip to a pooled Postgres. So the property that
   * matters is not how fast a local database answers but how many statements
   * the transaction issues, and whether that number grows with the layer.
   *
   * This drives the submission through the real tool, real queue and real
   * independence matrix, twice, with the layer padded by readable documents
   * in between. Per-document reads show up as statements that scale with the
   * padding; a submission whose cost is fixed does not move.
   */
  it('costs the same number of statements however many documents share its layer', async () => {
    let padded = 0;
    async function pad(count: number): Promise<void> {
      for (let i = 0; i < count; i += 1) {
        padded += 1;
        const document = await addDocument(fixtureProject, layer.name, `v${200 + padded}`, {
          contents: [
            `${layer.name} padding ${padded}`,
            '',
            'A sibling document in the same layer, readable and extracted, which the judge',
            'lists by name and availability but does not audit. It exists here so that the',
            'layer grows the way the hosted verification layer grows on every deploy.',
          ].join('\n'),
        });
        await extractDocument(document.id);
      }
    }

    async function judgeStatements(): Promise<{ statements: number; bucket: number }> {
      await filedPacket();
      const fleet = await auditFleet();
      await as(fleet.primary, async () => {
        const item = await claimNext('RESEARCH_AUDIT');
        await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
        await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
      });
      await as(fleet.adversarial, async () => {
        const item = await claimNext('RESEARCH_AUDIT');
        await call('brain_submit_audit', { ...proof(item), adversarial: ADVERSARIAL });
        await call('brain_complete_work', { ...proof(item), summary: 'adversarial in' });
      });
      const judgeItem = await as(fleet.judge, () => claimNext('RESEARCH_AUDIT'));

      const db = getDb() as unknown as Record<'all' | 'get' | 'run', (...args: unknown[]) => unknown>;
      const originals = { all: db.all, get: db.get, run: db.run };
      let count = 0;
      // And every question the submission asks the document store, which in
      // cloud mode is a request to the bucket from inside the same transaction.
      const store = getStorage() as unknown as { exists: (key: string) => Promise<boolean> };
      const exists = store.exists;
      let bucket = 0;
      store.exists = (key: string) => {
        bucket += 1;
        return exists.call(store, key);
      };
      for (const method of ['all', 'get', 'run'] as const) {
        const original = originals[method];
        db[method] = (...args: unknown[]) => {
          count += 1;
          return original.apply(db, args);
        };
      }
      try {
        const value = await as(fleet.judge, () =>
          call('brain_submit_audit', { ...proof(judgeItem), judge: judge() }));
        expect(value['role']).toBe('JUDGE');
      } finally {
        Object.assign(db, originals);
        store.exists = exists;
      }
      return { statements: count, bucket };
    }

    await pad(3);
    const small = await judgeStatements();
    await pad(25);
    const large = await judgeStatements();

    // Twenty-five more documents (and the first packet's filed report). A read
    // per document per derivation adds several statements each; the fixed
    // cost adds, at most, a handful for the second packet's own rows.
    expect(
      large.statements,
      `judge submission: ${small.statements} -> ${large.statements} statements`,
    ).toBeLessThan(small.statements + 15);
    // Whether a document's bytes exist is asked once per document for the
    // whole submission — not once per recompute, which was four times over.
    expect(
      large.bucket - small.bucket,
      `judge submission: ${small.bucket} -> ${large.bucket} store requests`,
    ).toBeLessThanOrEqual(26);
    expect(await listAuditsByProject(project.id)).toHaveLength(2);
  });

  it('records the primary and adversarial passes without moving anything', async () => {
    const orchestration = await filedPacket();

    const fleet = await auditFleet();
    await as(fleet.primary, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      const first = await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
      expect(first['role']).toBe('PRIMARY');
      await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
    });
    await as(fleet.adversarial, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), adversarial: ADVERSARIAL });
      await call('brain_complete_work', { ...proof(item), summary: 'adversarial in' });
    });

    // Two of the three roles have run and nothing has been decided. That is
    // the whole point of the separation: an opinion is not a verdict.
    const after = await getOrchestration(orchestration.id);
    expect(after?.status).not.toBe('COMPLETE');
    expect(await listAuditsByProject(orchestration.projectId)).toHaveLength(0);
  });

  it('finishes the audit item itself, so a redelivery cannot argue the same role twice', async () => {
    /*
     * The production loop this closes.
     *
     * `orc_91818deaa92a4172aa4e` recorded ADVERSARIAL passes at 10:40, 13:01
     * and 13:14 while its work item sat `LEASED attempt 4/2`. Each arriving
     * session read the brief, saw the adversarial role outstanding, argued it
     * again, submitted — and ended without completing the item. The judge was
     * withheld for three hours, correctly: `auditEligibility` requires both
     * arguments *settled*, and settled is a fact about the item.
     *
     * A `RESEARCH_AUDIT` item hands out exactly one role and the pass is that
     * role's entire output, so Brain finishes it. The worker's own completion
     * still works and is still what the contract asks for — it simply finds
     * the item already succeeded, which is what `brain_complete_work` is
     * documented to do on a redelivery.
     */
    const orchestration = await filedPacket();
    const fleet = await auditFleet();

    const item = await as(fleet.primary, async () => {
      const claimed = await claimNext('RESEARCH_AUDIT');
      // Submit only. No completion, which is exactly what the session that
      // ran out of time in production did.
      await call('brain_submit_audit', { ...proof(claimed), primary: PRIMARY });
      return claimed;
    });

    /*
     * The submission finishes the item itself, under the submitter's own lease,
     * through the same idempotent operation `brain_complete_work` performs. It
     * used to wait for the lease to lapse, and production measured what that
     * cost: the next session of the same worker was told the open item was its
     * own and in progress, polled, and handed the bin back (2026-10-20).
     */
    const finished = await getWorkItem(item.workItemId);
    expect(finished?.state).toBe('SUCCEEDED');

    // The worker's own completion still works, as a replay rather than a refusal.
    const completed = await as(fleet.primary, () =>
      call('brain_complete_work', { ...proof(item), summary: 'primary in' }),
    );
    expect(completed).toBeDefined();
    expect((await getWorkItem(item.workItemId))?.state).toBe('SUCCEEDED');

    // The next role is now reachable, which is the thing that was not.
    const next = await as(fleet.adversarial, () => claimNext('RESEARCH_AUDIT'));
    expect(next.workItemId).not.toBe(item.workItemId);
    expect((next.payload as { role?: string }).role).toBe('ADVERSARIAL');

    // Still nothing decided: two roles recorded is not a verdict.
    expect(await listAuditsByProject(orchestration.projectId)).toHaveLength(0);
  });

  it('refuses a role\'s findings submitted against another role\'s item', async () => {
    const orchestration = await filedPacket();
    /*
     * A different session from the one `filedPacket` wrote the report in.
     *
     * This used to claim as the default identity, which is also the identity
     * that submitted the synthesis — so the report's own author took the
     * PRIMARY role, and the queue handed it over. The separation matrix now
     * refuses that pairing before the lease, so the claim returns nothing and
     * this test failed at its *setup*, on an assertion about something else
     * entirely. Fixed where it was wrong: the fixture, not the rule.
     */
    const fleet = await auditFleet();
    const primary = await as(fleet.primary, () => claimNext('RESEARCH_AUDIT'));

    // The adversarial body against the primary item. The work item says which
    // role this is; the payload does not get to say otherwise.
    const refused = await refusal('brain_submit_audit', {
      ...proof(primary),
      adversarial: ADVERSARIAL,
    });
    expect(refused.category).toBe('INVALID_INPUT');
  });

  it('records the judge\'s verdict, and only the judge\'s', async () => {
    const orchestration = await filedPacket();

    const fleet = await auditFleet();
    const primary = await as(fleet.primary, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
      await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
      return item;
    });
    const adversarial = await as(fleet.adversarial, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), adversarial: ADVERSARIAL });
      await call('brain_complete_work', { ...proof(item), summary: 'adversarial in' });
      return item;
    });
    void primary; void adversarial;

    const judgeItem = await as(fleet.judge, () => claimNext('RESEARCH_AUDIT'));
    const value = await as(fleet.judge, () =>
      call('brain_submit_audit', { ...proof(judgeItem), judge: judge() }));

    expect(value['role']).toBe('JUDGE');
    expect(value['verdict']).toBe('MORE_RESEARCH');

    const audits = await listAuditsByProject(orchestration.projectId);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.verdict).toBe('MORE_RESEARCH');
    // The structured record, not prose. Invariant 11.
    expect(audits[0]!.gaps.length).toBeGreaterThan(0);
  });

  it('judges the round it is in, not the round before an OTHER_LAYER handoff', async () => {
    /*
     * The defect this pins was invisible from every direction that mattered.
     *
     * §24's handoff re-audits a document that moved layers, and the round
     * boundary is a timestamp rather than a mutation, so the previous round's
     * three passes stay exactly where they were written. This walks the whole
     * of that: two complete rounds through the real tools, and the second
     * round's audit must carry the second round's argument.
     *
     * It passes with the storage path unscoped, and that is worth saying rather
     * than dressing the test up as a caught defect: `earlierAuditRole` takes
     * the last matching pass, and the last one is this round's. What the
     * scoping buys is that being true *by the rule* instead of by insertion
     * order — and the guard below, which is not accidentally correct.
     */
    const orchestration = await filedPacket();
    const fleet = await auditFleet();

    const roundOneAttack = 'One statute section is being read as settling a question about compensation.';
    const roundTwoAttack = 'The sourcing terms are quoted from a page that post-dates the assignment.';

    async function runRound(adversarialAttack: string): Promise<void> {
      await as(fleet.primary, async () => {
        const item = await claimNext('RESEARCH_AUDIT');
        await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
        await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
      });
      await as(fleet.adversarial, async () => {
        const item = await claimNext('RESEARCH_AUDIT');
        await call('brain_submit_audit', {
          ...proof(item),
          adversarial: {
            ...ADVERSARIAL,
            attacks: [{ ...ADVERSARIAL.attacks[0]!, attack: adversarialAttack }],
          },
        });
        await call('brain_complete_work', { ...proof(item), summary: 'adversarial in' });
      });
      const judgeItem = await as(fleet.judge, () => claimNext('RESEARCH_AUDIT'));
      await as(fleet.judge, () =>
        call('brain_submit_audit', { ...proof(judgeItem), judge: judge() }));
    }

    await runRound(roundOneAttack);
    const first = await listAuditsByProject(orchestration.projectId);
    expect(first).toHaveLength(1);

    /*
     * The handoff, with the two clocks placed unambiguously either side of the
     * boundary. Round one is backdated rather than the event being nudged
     * forward, because the boundary is compared with `>` and two rows written
     * in the same millisecond would decide the test by luck.
     */
    await getDb().run(
      "UPDATE research_passes SET completed_at = ?, started_at = ? WHERE orchestration_id = ? AND pass_key = 'AUDIT'",
      [
        new Date(Date.now() - 120_000).toISOString(),
        new Date(Date.now() - 121_000).toISOString(),
        orchestration.id,
      ],
    );
    // The round's work items too. In production they were genuinely created
    // before the handoff; here everything happens inside a millisecond, and the
    // runner asks the same boundary of them — "was an item for this role ever
    // created *in this round*" — so leaving them on the near side would make
    // the reopened packet fault out exactly as it did before the scoping.
    await getDb().run(
      "UPDATE work_items SET created_at = ? WHERE orchestration_id = ? AND work_type = 'RESEARCH_AUDIT'",
      [new Date(Date.now() - 120_000).toISOString(), orchestration.id],
    );
    await recordEvent({
      projectId: orchestration.projectId,
      layerId: orchestration.layerId,
      entityType: 'DOCUMENT',
      entityId: orchestration.documentId ?? orchestration.id,
      eventType: 'DOCUMENT_HANDED_OFF',
      payload: { orchestrationId: orchestration.id },
    });
    await getDb().run(
      "UPDATE project_events SET created_at = ? WHERE event_type = 'DOCUMENT_HANDED_OFF'",
      [new Date(Date.now() - 60_000).toISOString()],
    );
    await updateOrchestration(orchestration.id, {
      status: 'AUDITING',
      currentPass: 'AUDIT',
      completedAt: null,
      failureReason: null,
    });
    // The tick reopens the round; the runner is what enqueues its first role.
    await advancePacket(orchestration.id);

    await runRound(roundTwoAttack);

    const audits = await listAuditsByProject(orchestration.projectId);
    expect(audits).toHaveLength(2);
    const second = audits.find((audit) => audit.id !== first[0]!.id)!;
    expect(second).toBeDefined();

    const attacks = second.findings
      .filter((finding) => finding.findingType === 'ADVERSARIAL_FINDING')
      .map((finding) => finding.content);
    expect(attacks).toContain(roundTwoAttack);
    expect(attacks).not.toContain(roundOneAttack);
  });

  it('refuses a judge whose only arguments are the round before the handoff', async () => {
    /*
     * The second entrance, tested by bypassing the first — which is the only
     * way a second entrance can be tested at all, and the codebase's own
     * reason for having one: "a lease can expire and be retaken, so eligible at
     * claim time is not eligible at submit time", and "a guard on one entrance
     * is not a guard".
     *
     * `brain_submit_audit` refuses a judge until the primary and adversarial
     * passes exist. Unscoped, the *previous* round's passes satisfy that — so a
     * judge could store a verdict over a round that had produced one argument
     * and no answer to it. The claim path now refuses this too, and both
     * refusals are wanted: this one is the one that guards storage.
     */
    const orchestration = await filedPacket();
    const fleet = await auditFleet();

    await as(fleet.primary, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
      await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
    });
    await as(fleet.adversarial, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), adversarial: ADVERSARIAL });
      await call('brain_complete_work', { ...proof(item), summary: 'adversarial in' });
    });
    await as(fleet.judge, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), judge: judge() });
    });
    expect(await listAuditsByProject(orchestration.projectId)).toHaveLength(1);

    // The handoff, with round one unambiguously behind the boundary.
    await getDb().run(
      "UPDATE research_passes SET completed_at = ?, started_at = ? WHERE orchestration_id = ? AND pass_key = 'AUDIT'",
      [
        new Date(Date.now() - 120_000).toISOString(),
        new Date(Date.now() - 121_000).toISOString(),
        orchestration.id,
      ],
    );
    await getDb().run(
      "UPDATE work_items SET created_at = ? WHERE orchestration_id = ? AND work_type = 'RESEARCH_AUDIT'",
      [new Date(Date.now() - 120_000).toISOString(), orchestration.id],
    );
    await recordEvent({
      projectId: orchestration.projectId,
      layerId: orchestration.layerId,
      entityType: 'DOCUMENT',
      entityId: orchestration.documentId ?? orchestration.id,
      eventType: 'DOCUMENT_HANDED_OFF',
      payload: { orchestrationId: orchestration.id },
    });
    await getDb().run(
      "UPDATE project_events SET created_at = ? WHERE event_type = 'DOCUMENT_HANDED_OFF'",
      [new Date(Date.now() - 60_000).toISOString()],
    );
    await updateOrchestration(orchestration.id, {
      status: 'AUDITING',
      currentPass: 'AUDIT',
      completedAt: null,
      failureReason: null,
    });
    await advancePacket(orchestration.id);

    // This round produces its primary and stops there. Nothing has attacked it.
    await as(fleet.primary, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
      await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
    });

    /*
     * The adversarial item the runner queued is withdrawn, so this round really
     * has one argument and no answer to it — and a JUDGE item is put in its
     * place, claimed with the admission hook deliberately omitted.
     */
    for (const queued of await listWorkItems(project.id, { limit: 200 })) {
      if (queued.orchestrationId !== orchestration.id) continue;
      if (queued.workType !== 'RESEARCH_AUDIT' || queued.state !== 'QUEUED') continue;
      await cancelWork(queued.id, 'withdrawn by the test, to reach the judge on its own');
    }
    await enqueueWork({
      projectId: orchestration.projectId,
      workType: 'RESEARCH_AUDIT',
      payload: { role: 'JUDGE' },
      createdByType: 'SYSTEM',
      requiredScopes: ['queue:claim'],
      orchestrationId: orchestration.id,
    });
    const [claimed] = await claimWork({
      workerId: fleet.judge.workerId,
      credentialId: fleet.judge.credentialId,
      scopes: [{ projectId: project.id, scopes: FULL }],
      workTypes: ['RESEARCH_AUDIT'],
    });
    expect(claimed).toBeDefined();

    const refused = await as(fleet.judge, () =>
      refusal('brain_submit_audit', { ...proof(claimed!), judge: judge() }));
    expect(refused.message).toMatch(/before the primary and adversarial passes/);

    // And nothing was stored: the first round's audit is still the only one.
    expect(await listAuditsByProject(orchestration.projectId)).toHaveLength(1);
  });

  it('records the execution lineage, and it shows one worker doing all three roles', async () => {
    /*
     * The Step 11 finding, pinned so it cannot quietly stop being true.
     *
     * `services/research/independence.ts` was written, tested on both backends,
     * and never called — the four `executor_*` columns were empty in every row,
     * so "independent audit" was a naming convention. The lineage is now
     * recorded, which is what makes the next assertion possible at all.
     *
     * And what it shows is that independence has never held: one worker
     * identity performs PRIMARY, ADVERSARIAL and JUDGE, because a worker is
     * per-Routine rather than per-session and nothing in the claim path stops
     * one worker taking every audit item in a packet.
     *
     * Enforcing the check here was tried and reverted: it is correct, and it
     * refuses every packet, which would stop all research rather than make any
     * of it independent. The fix belongs in the assigner. This test fails the
     * day that fix lands, which is the point — it is the marker for it.
     */
    const orchestration = await filedPacket();
    const fleet = await auditFleet();
    const primary = await as(fleet.primary, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
      await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
      return item;
    });
    const adversarial = await as(fleet.adversarial, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), adversarial: ADVERSARIAL });
      await call('brain_complete_work', { ...proof(item), summary: 'adversarial in' });
      return item;
    });
    void primary; void adversarial;
    const judgeItem = await as(fleet.judge, () => claimNext('RESEARCH_AUDIT'));
    await as(fleet.judge, () =>
      call('brain_submit_audit', { ...proof(judgeItem), judge: judge() }));

    const passes = (await listPasses(orchestration.id)).filter((p) => p.passKey === 'AUDIT');
    expect(passes.length).toBeGreaterThanOrEqual(3);
    // Every pass carries a worker. Before this, all four columns were null.
    for (const pass of passes) expect(pass.executorWorkerId).not.toBeNull();

    const { audits } = lineageFromPasses(passes);
    const verdict = checkIndependence({ level: 'WORKER', synthesis: null, audits });
    expect(verdict.ok).toBe(false);
    expect(verdict.violations.join(' ')).toMatch(/shared the same worker/);
  });

  it('refuses an advancing verdict while a foundational gap is open', async () => {
    const orchestration = await filedPacket();
    const fleet = await auditFleet();
    const primary = await as(fleet.primary, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
      await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
      return item;
    });
    const adversarial = await as(fleet.adversarial, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), adversarial: ADVERSARIAL });
      await call('brain_complete_work', { ...proof(item), summary: 'adversarial in' });
      return item;
    });
    void primary; void adversarial;

    const judgeItem = await as(fleet.judge, () => claimNext('RESEARCH_AUDIT'));
    const refused = await as(fleet.judge, () => refusal('brain_submit_audit', {
      ...proof(judgeItem),
      judge: judge({
        verdict: 'READY_FOR_SYNTHESIS',
        gap_classifications: [
          {
            classification: 'FOUNDATIONAL_GAP',
            title: 'Nothing establishes what compensation triggers the rule',
            detail: 'The packet never reaches the compensation question.',
          },
        ],
        foundational_gap_count: 1,
        synthesis_ready: true,
      }),
    }));

    // The one thing a judge must never be able to do: advance a layer over a
    // gap it has itself called foundational.
    expect(refused.category).toBe('INVALID_INPUT');
    expect(await listAuditsByProject(orchestration.projectId)).toHaveLength(0);
  });

  it('refuses a judgement whose counts disagree with the gaps it classified', async () => {
    const orchestration = await filedPacket();
    const fleet = await auditFleet();
    const primary = await as(fleet.primary, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
      await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
      return item;
    });
    const adversarial = await as(fleet.adversarial, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), adversarial: ADVERSARIAL });
      await call('brain_complete_work', { ...proof(item), summary: 'adversarial in' });
      return item;
    });
    void primary; void adversarial;

    const judgeItem = await as(fleet.judge, () => claimNext('RESEARCH_AUDIT'));
    const refused = await as(fleet.judge, () => refusal('brain_submit_audit', {
      ...proof(judgeItem),
      // Says zero foundational gaps while classifying one. The counts are
      // recomputed rather than believed.
      judge: judge({
        gap_classifications: [
          {
            classification: 'FOUNDATIONAL_GAP',
            title: 'A gap it called foundational',
            detail: 'And then did not count.',
          },
        ],
        foundational_gap_count: 0,
      }),
    }));
    expect(refused.category).toBe('INVALID_INPUT');
    expect(await listAuditsByProject(orchestration.projectId)).toHaveLength(0);
  });

  it('declares an adversarial schema its own validator accepts', async () => {
    // The narrow guard for a defect that was invisible for exactly as long as
    // nobody drove this path: the tool advertised `material: boolean` while
    // `parseAdversarialPass` required `assessment`, so a worker following the
    // published schema was refused every time — and the refusal named a field
    // the schema never mentioned. The adversarial pass is the middle of three,
    // so no worker-driven packet could ever reach a judge.
    //
    // The end-to-end tests above would catch this again, but only while their
    // fixtures happen to be built from the schema. This asserts the contract
    // itself.
    const tool = findTool('brain_submit_audit');
    const schema = tool!.inputSchema as unknown as {
      properties: {
        adversarial: { properties: { attacks: { items: { required: string[] } } } };
      };
    };
    const required = schema.properties.adversarial.properties.attacks.items.required;
    expect(required).toContain('assessment');
    expect(required).not.toContain('material');

    // And it is the same enum the validator matches exactly, not a lookalike.
    const parsed = parseAdversarialPass(
      JSON.stringify({
        attacks: [{ attack: 'a', assessment: 'NOT_MATERIAL', reasoning: 'b' }],
        strongest_reason_not_to_advance: 'c',
      }),
    );
    expect(parsed.ok).toBe(true);
  });

  it('runs the three roles strictly in order, one at a time', async () => {
    const orchestration = await filedPacket();

    // The runner enqueues PRIMARY and nothing else, and will not enqueue the
    // next role until this one has produced a completed pass. Three opinions
    // in parallel is a different and much weaker thing than one argument.
    const queued = await listWorkItems(project.id, { limit: 100 });
    const audits = queued.filter(
      (item) => item.orchestrationId === orchestration.id && item.workType === 'RESEARCH_AUDIT',
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.payload['role']).toBe('PRIMARY');
  });

  /**
   * RES-8 and RES-9, through the judge's own submission.
   *
   * `outcomeFor` promised a repair for any BLOCKED fragment with
   * `attempt <= maxRepairs`; the planner refuses the last attempt, so a
   * fragment at 2 of 2 read AWAITING_REPAIR to the judge path and had nothing
   * to mint, and the empty-queue guard flipped it back to NEEDS_HUMAN on every
   * tick. And every NEEDS_HUMAN this branch wrote had no reason, so the mission
   * parked on "a decision only a person can make".
   */
  async function judgedWith(blocked: { attempt: number; maxRepairs: number }): Promise<{
    orchestration: ResearchOrchestration;
    blockedFragment: ResearchFragment;
  }> {
    const orchestration = await filedPacket();
    const fleet = await auditFleet();
    await as(fleet.primary, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
      await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
    });
    await as(fleet.adversarial, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), adversarial: ADVERSARIAL });
      await call('brain_complete_work', { ...proof(item), summary: 'adversarial in' });
    });
    const judgeItem = await as(fleet.judge, () => claimNext('RESEARCH_AUDIT'));
    // A second question that failed its gate, created while the judge holds its
    // item — so nothing repairs it before the verdict lands.
    const blockedFragment = await makeFragment(orchestration, {
      fragmentKey: 'licence-texas',
      fragmentIndex: 1,
      status: 'BLOCKED',
      ...blocked,
    });
    await updateFragment(blockedFragment.id, {
      blockedReason: '1 required evidence lane(s) have no accepted claim: statute (statute)',
    });
    await as(fleet.judge, async () => {
      await call('brain_submit_audit', { ...proof(judgeItem), judge: judge() });
      await call('brain_complete_work', { ...proof(judgeItem), summary: 'judged' });
    });
    return { orchestration, blockedFragment };
  }

  it('stops a packet whose blocked fragment is on its last attempt, once, with a question', async () => {
    const { orchestration } = await judgedWith({ attempt: 2, maxRepairs: 2 });

    const after = (await getOrchestration(orchestration.id))!;
    expect(after.status).toBe('NEEDS_HUMAN');
    expect(after.failureReason).toMatch(/^The judge's verdict was MORE_RESEARCH/);
    expect(after.failureReason).toContain('licence-texas has had 2 of its 2 attempt(s)');
    expect(after.failureReason).toContain('record what it could not settle');
    expect(after.failureReason).toContain('stop the work');
    expect(after.failureReason).not.toContain('no claimable work');

    // Re-advanced, it does not swing back to AWAITING_REPAIR, mints nothing and
    // rewrites nothing.
    const fragmentsBefore = (await currentFragments(orchestration.id)).length;
    const itemsBefore = (await listWorkItems(project.id, { limit: 200 })).filter(
      (item) => item.orchestrationId === orchestration.id,
    ).length;
    for (let i = 0; i < 2; i += 1) {
      const result = await advancePacket(orchestration.id);
      expect(result.status).toBe('NEEDS_HUMAN');
      expect(result.waitingOn).toContain('MORE_RESEARCH');
    }
    const again = (await getOrchestration(orchestration.id))!;
    expect(again.failureReason).toBe(after.failureReason);
    expect((await currentFragments(orchestration.id)).length).toBe(fragmentsBefore);
    expect(
      (await listWorkItems(project.id, { limit: 200 })).filter(
        (item) => item.orchestrationId === orchestration.id,
      ),
    ).toHaveLength(itemsBefore);
  });

  it('stops with a question when every fragment was accepted and the judge still wants more', async () => {
    const orchestration = await filedPacket();
    const fleet = await auditFleet();
    for (const [identity, body] of [
      [fleet.primary, { primary: PRIMARY }],
      [fleet.adversarial, { adversarial: ADVERSARIAL }],
      [fleet.judge, { judge: judge() }],
    ] as const) {
      await as(identity, async () => {
        const item = await claimNext('RESEARCH_AUDIT');
        await call('brain_submit_audit', { ...proof(item), ...body });
        await call('brain_complete_work', { ...proof(item), summary: 'in' });
      });
    }
    const after = (await getOrchestration(orchestration.id))!;
    expect(after.status).toBe('NEEDS_HUMAN');
    expect(after.failureReason).toContain('no fragment is blocked');
    expect(after.failureReason).toContain('record what it could not settle');
  });

  it('carries a repairable fragment into a real repair attempt, exactly once', async () => {
    const { orchestration, blockedFragment } = await judgedWith({ attempt: 1, maxRepairs: 2 });

    for (let i = 0; i < 3; i += 1) await advancePacket(orchestration.id);

    const after = (await getOrchestration(orchestration.id))!;
    expect(after.status).toBe('RESEARCHING');
    expect(after.failureReason).toBeNull();
    const attempts = (await currentFragments(orchestration.id)).filter(
      (fragment) => fragment.fragmentKey === 'licence-texas',
    );
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.attempt).toBe(2);
    expect(attempts[0]!.parentFragmentId).toBe(blockedFragment.id);
    // The failed attempt keeps its row and its reason.
    expect((await getFragment(blockedFragment.id))?.blockedReason).toContain('statute');
    const research = (await listWorkItems(project.id, { limit: 200 })).filter(
      (item) => item.workType === 'RESEARCH_FRAGMENT' && item.fragmentId === attempts[0]!.id,
    );
    expect(research).toHaveLength(1);
  });


  /*
   * Production, 2026-10-20: 120 packets parked at NEEDS_HUMAN after a PATCH or
   * MORE_RESEARCH verdict, each asking a person to file short or stop. PATCH
   * means "evidence suffices; correct it in synthesis", and a MORE_RESEARCH
   * judge that wrote a bounded question named research the packet's approval
   * may already cover. These walk the corrected round through the real tools.
   */
  async function judgedPacket(verdictBody: Record<string, unknown>): Promise<ResearchOrchestration> {
    const orchestration = await filedPacket();
    const fleet = await auditFleet();
    await as(fleet.primary, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
      await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
    });
    await as(fleet.adversarial, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), adversarial: ADVERSARIAL });
      await call('brain_complete_work', { ...proof(item), summary: 'adversarial in' });
    });
    await as(fleet.judge, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), judge: judge(verdictBody) });
      await call('brain_complete_work', { ...proof(item), summary: 'judged' });
    });
    await advancePacket(orchestration.id);
    return (await getOrchestration(orchestration.id))!;
  }

  const PATCH_JUDGE = {
    verdict: 'PATCH',
    summary: 'The evidence is right; the report overstates it.',
    next_action: 'Rewrite the summary so it claims only California.',
    gap_classifications: [
      {
        classification: 'PATCH',
        title: 'Overstated scope',
        detail: 'The summary says five states; the evidence settles one.',
      },
    ],
    targeted_research_runs_required: 0,
  };

  async function asANeedsPacket(parked: ResearchOrchestration, needState: 'OPEN' | 'RESOLVED'): Promise<void> {
    const { createCandidate } = await import('../server/repos/russellCandidates.ts');
    const { launchMission, linkMission } = await import('../server/repos/russellMissions.ts');
    const title = 'Payer for "a published price list"';
    const candidate = await createCandidate({
      projectId: parked.projectId,
      visibility: 'SHARED',
      title,
      statement: 'This card cannot be tested without it.',
    });
    const { mission } = await launchMission({
      projectId: parked.projectId,
      visibility: 'SHARED',
      objective: title,
      whyNow: 'test',
      idempotencyKey: `need-${parked.id}`,
      candidateId: candidate.id,
    });
    await linkMission({ missionId: mission.id, orchestrationId: parked.id });
    const at = new Date().toISOString();
    await getDb().run(
      `INSERT INTO cash_needs (id, project_id, blocked_action, why_it_matters, recommended_path, setup_effort,
         next_step, state, candidate_id, created_at, updated_at)
       VALUES (?, ?, ?, 'w', 'p', 'e', 'n', ?, ?, ?, ?)`,
      [`cnd_${parked.id}`, parked.projectId, title, needState, candidate.id, at, at],
    );
  }

  it('does not resume a judge park whose cash need no longer waits on its answer (invariant 43)', async () => {
    // Production, 2026-10-21: September "Payer for" packets were re-synthesized
    // and re-audited after their need was settled or asked again elsewhere.
    const parked = await judgedPacket(PATCH_JUDGE);
    await asANeedsPacket(parked, 'RESOLVED');
    const assessed = await assessJudgeRound(parked);
    expect(assessed.kind).toBe('CONTINUED_ELSEWHERE');
    expect((await resumeJudgeRound(parked.id)).outcome).toBe('CONTINUED_ELSEWHERE');
    expect((await getOrchestration(parked.id))!.status).toBe('NEEDS_HUMAN');
  });

  it('still resumes a judge park whose cash need is open', async () => {
    const parked = await judgedPacket(PATCH_JUDGE);
    await asANeedsPacket(parked, 'OPEN');
    expect((await assessJudgeRound(parked)).kind).toBe('RESUME');
  });

  it('resumes a PATCH park as a corrected round, with a fresh audit, through to COMPLETE', async () => {
    const parked = await judgedPacket(PATCH_JUDGE);
    expect(parked.status).toBe('NEEDS_HUMAN');
    expect(parked.failureReason).toMatch(/^The judge's verdict was PATCH/);
    const firstDocument = parked.documentId;
    const firstAudit = parked.auditId;

    expect((await assessJudgeRound(parked)).kind).toBe('RESUME');
    const resumed = await resumeJudgeRound(parked.id);
    expect(resumed.outcome).toBe('RESUMED');
    // A replay of the same pass is a no-op: the packet is no longer parked.
    expect((await resumeJudgeRound(parked.id)).outcome).toBe('SKIPPED');

    const synth = await claimNext('RESEARCH_SYNTHESIZE');
    const assignment = await call('brain_get_assignment', { work_item_id: synth.workItemId });
    const corrections = (assignment['assignment'] ?? assignment) as Record<string, unknown>;
    expect(JSON.stringify(corrections)).toContain('Overstated scope');
    const [stored] = await acceptedClaims(parked.id);
    await call('brain_submit_synthesis', {
      ...proof(synth),
      report: `California, and only California, defines a broker at section 10131 [${stored!.id}].`,
      cited_claim_ids: [stored!.id],
    });
    await call('brain_complete_work', { ...proof(synth), summary: 'refiled' });
    const refiled = (await getOrchestration(parked.id))!;
    expect(refiled.documentId).not.toBeNull();
    expect(refiled.documentId).not.toBe(firstDocument);

    // A fresh round: three new sessions, none of them the author.
    const fleet = await auditFleet();
    const second = {
      primary: { workerId: fleet.primary.workerId, credentialId: 'cred_a3' },
      adversarial: { workerId: fleet.adversarial.workerId, credentialId: 'cred_b2' },
      judge: { workerId: fleet.primary.workerId, credentialId: 'cred_a4' },
    };
    await as(second.primary, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      expect(item.payload['role']).toBe('PRIMARY');
      await call('brain_submit_audit', { ...proof(item), primary: PRIMARY });
      await call('brain_complete_work', { ...proof(item), summary: 'primary in' });
    });
    await as(second.adversarial, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', { ...proof(item), adversarial: ADVERSARIAL });
      await call('brain_complete_work', { ...proof(item), summary: 'adversarial in' });
    });
    await as(second.judge, async () => {
      const item = await claimNext('RESEARCH_AUDIT');
      await call('brain_submit_audit', {
        ...proof(item),
        judge: judge({
          verdict: 'PASS',
          summary: 'Corrected; the report now claims what the evidence settles.',
          next_action: 'Freeze it.',
          gap_classifications: [],
          targeted_research_runs_required: 0,
          synthesis_ready: true,
          confidence: 0.8,
        }),
      });
      await call('brain_complete_work', { ...proof(item), summary: 'judged' });
    });
    await advancePacket(parked.id);
    const done = (await getOrchestration(parked.id))!;
    expect(done.status).toBe('COMPLETE');
    expect(done.auditId).not.toBe(firstAudit);
    // §5: the first round's audit stands exactly as written.
    const audits = await listAuditsByProject(parked.projectId);
    expect(audits.map((audit) => audit.id)).toContain(firstAudit);
  });

  it('turns a MORE_RESEARCH question into a PLANNED follow-up the packet\'s own approval decides', async () => {
    const parked = await judgedPacket({});
    expect(parked.status).toBe('NEEDS_HUMAN');
    expect((await resumeJudgeRound(parked.id)).outcome).toBe('RESUMED');
    const followUp = (await currentFragments(parked.id)).find((fragment) => fragment.fragmentKey.startsWith('judge-r1-'));
    expect(followUp?.question).toMatch(/TX, FL, NY and IL/);
    // No envelope and no goal on this packet, so a person still approves the spend.
    expect(followUp?.status).toBe('PLANNED');
    const after = (await getOrchestration(parked.id))!;
    expect(after.status).not.toBe('COMPLETE');
    expect(after.unresolvedGapPolicy).toBeNull();
  });

  it('files a RECORD_GAPS packet from its evidence rather than parking on a follow-up no envelope can approve', async () => {
    // Production, 2026-11-02: orc_d083edfc645c47e6b99d was answered RECORD_GAPS
    // while its judge follow-up was PLANNED, and the envelope refuses any packet
    // with that policy, so it re-parked on every pass.
    const parked = await judgedPacket({});
    expect((await resumeJudgeRound(parked.id)).outcome).toBe('RESUMED');
    await updateOrchestration(parked.id, {
      approvalEnvelopeId: 'RUSSELL_CASH_DISCOVERY_V1',
      unresolvedGapPolicy: 'RECORD_GAPS',
    });
    await advancePacket(parked.id);

    const followUp = (await currentFragments(parked.id)).find((fragment) => fragment.fragmentKey.startsWith('judge-r1-'));
    expect(followUp?.status).toBe('CANCELLED');
    expect(followUp?.blockedReason).toMatch(/RECORD_GAPS/);
    const after = (await getOrchestration(parked.id))!;
    expect(after.status).not.toBe('NEEDS_HUMAN');
    // It files: the synthesis is the next thing a worker is offered.
    const synth = await claimNext('RESEARCH_SYNTHESIZE');
    expect(synth.workItemId).toBeTruthy();
  });

  it('leaves a MORE_RESEARCH park with no bounded question to a person, untouched', async () => {
    const parked = await judgedPacket({
      gap_classifications: [
        { classification: 'FOUNDATIONAL_GAP', title: 'The frame is wrong', detail: 'The question itself needs restating.' },
      ],
      foundational_gap_count: 1,
      targeted_research_runs_required: 0,
    });
    const assessed = await assessJudgeRound(parked);
    expect(assessed.kind).toBe('PERSON');
    expect((await resumeJudgeRound(parked.id)).outcome).toBe('PERSON');
    const after = (await getOrchestration(parked.id))!;
    expect(after.status).toBe('NEEDS_HUMAN');
    expect(after.auditId).toBe(parked.auditId);
  });

  it('stops after the bounded number of corrected rounds', async () => {
    const parked = await judgedPacket(PATCH_JUDGE);
    for (let i = 0; i < MAX_JUDGE_ROUNDS; i += 1) {
      await recordEvent({
        projectId: parked.projectId,
        entityType: 'RUN',
        entityId: parked.runId,
        eventType: 'RESEARCH_ROUND_RESUMED',
        payload: { orchestrationId: parked.id, round: i + 1, corrections: [] },
      });
    }
    // The events above began rounds after the verdict, so put the park back as it was.
    await updateOrchestration(parked.id, { status: 'NEEDS_HUMAN', failureReason: parked.failureReason });
    const assessed = await assessJudgeRound((await getOrchestration(parked.id))!);
    expect(assessed.kind).toBe('PERSON');
  });

});

// ---------------------------------------------------------------------------
// Handing work back
// ---------------------------------------------------------------------------

describe('releasing an item', () => {
  /**
   * The worker contract says releasing costs the packet nothing, and until now
   * that was false on the last attempt: `releaseWork` failed the item with
   * ATTEMPTS_EXHAUSTED when the budget was spent.
   *
   * It killed the first real packet's Texas verification. The worker ran out of
   * allowance on the item's second claim, checkpointed, released — the exact
   * sequence the contract prescribes — and the queue terminated the item on the
   * way out, leaving nine claims ungated and ten fragments queued behind them.
   *
   * `maxAttempts: 1` so the first claim already spends the budget. That is the
   * situation the old code failed the item in, and it is not exotic: research
   * items are registered with two.
   */
  async function claimOnly(maxAttempts: number): Promise<ClaimedWork> {
    await enqueueWork({
      projectId: project.id,
      workType: 'SYNTHETIC_ECHO',
      payload: { note: 'release accounting' },
      requiredScopes: [],
      maxAttempts,
      createdByType: 'SYSTEM',
    });
    const [claimed] = await claimWork({
      workerId,
      scopes: [{ projectId: project.id, scopes: FULL }],
      workTypes: ['SYNTHETIC_ECHO'],
    });
    if (!claimed) throw new Error('nothing claimable');
    return claimed;
  }

  function ownership(claimed: ClaimedWork) {
    return {
      workItemId: claimed.workItemId,
      leaseId: claimed.leaseId,
      leaseGeneration: claimed.leaseGeneration,
      workerId,
    };
  }

  it('hands the attempt back rather than using the item up', async () => {
    const claimed = await claimOnly(1);
    expect((await getWorkItem(claimed.workItemId))?.attemptCount).toBe(1);

    const released = await releaseWork(ownership(claimed), 'out of allowance');
    expect(released.ok).toBe(true);

    const after = await getWorkItem(claimed.workItemId);
    expect(after?.state).toBe('QUEUED');
    expect(after?.attemptCount).toBe(0);
  });

  it('never terminates the item, however many times it is handed back', async () => {
    const first = await claimOnly(1);
    const id = first.workItemId;

    let held: ClaimedWork = first;
    for (let round = 0; round < 3; round += 1) {
      const released = await releaseWork(ownership(held), `round ${round}`);
      expect(released.ok).toBe(true);

      const item = await getWorkItem(id);
      // Never FAILED, never ATTEMPTS_EXHAUSTED. An expiry and a failure still
      // count against the budget; a clean hand-back is not an attempt.
      expect(item?.state).toBe('QUEUED');
      expect(item?.failureCategory).toBeNull();

      const [again] = await claimWork({
        workerId,
        scopes: [{ projectId: project.id, scopes: FULL }],
        workTypes: ['SYNTHETIC_ECHO'],
      });
      expect(again?.workItemId).toBe(id);
      held = again!;
    }
  });
});

// ---------------------------------------------------------------------------
// A packet that cannot move
// ---------------------------------------------------------------------------

describe('a fragment waiting on one that failed', () => {
  /**
   * `readyToResearch` waits for a dependency to be accepted and says plainly
   * that a BLOCKED one never will. What happened next was nothing: the waiting
   * fragment is not terminal, so the runner counted it as "still in progress"
   * and returned that forever. The packet could reach neither synthesis nor a
   * person, and reported progress it was not making.
   */
  it('stops the packet rather than reporting progress forever', async () => {
    const orchestration = await makeOrchestration();
    const trigger = await makeFragment(orchestration, {
      fragmentKey: 'trigger',
      fragmentIndex: 0,
      status: 'BLOCKED',
      ...EXHAUSTED,
    });
    const dependent = await makeFragment(orchestration, {
      fragmentKey: 'penalty',
      fragmentIndex: 1,
      dependsOn: ['trigger'],
      status: 'QUEUED',
    });

    const result = await advancePacket(orchestration.id);

    expect(result.status).toBe('NEEDS_HUMAN');
    expect(result.enqueued).toHaveLength(0);
    expect(trigger.status).toBe('BLOCKED');

    /**
     * And the waiting fragment is *resolved*, not left waiting.
     *
     * This test used to assert the opposite — that `penalty` stayed QUEUED and
     * the orchestration's reason named it. Stopping the packet was the right
     * half; leaving the fragment QUEUED was not. Nothing would ever offer it to
     * a worker, nothing would ever retry it, and the only account of why was an
     * aggregate sentence on the orchestration that the next advance rewrote.
     *
     * The reason belongs on the fragment it is about, and the fragment has to
     * be terminal for the packet to be able to finish around it.
     */
    const stranded = await getFragment(dependent.id);
    expect(stranded?.status).toBe('BLOCKED');
    expect(stranded?.blockedReason).toContain('trigger');
    expect(stranded?.completedAt).not.toBeNull();
  });

  it('is transitive — a fragment two hops behind a failure is stuck too', async () => {
    const orchestration = await makeOrchestration();
    await makeFragment(orchestration, {
      fragmentKey: 'boundary',
      fragmentIndex: 0,
      status: 'BLOCKED',
      ...EXHAUSTED,
    });
    await makeFragment(orchestration, {
      fragmentKey: 'trigger',
      fragmentIndex: 1,
      dependsOn: ['boundary'],
      status: 'QUEUED',
    });
    await makeFragment(orchestration, {
      fragmentKey: 'penalty',
      fragmentIndex: 2,
      dependsOn: ['trigger'],
      status: 'QUEUED',
    });

    const result = await advancePacket(orchestration.id);
    expect(result.status).toBe('NEEDS_HUMAN');

    // Both hops are resolved, each naming the dependency directly above it.
    // `penalty` waited on `trigger`, which waited on `boundary`; saying
    // "boundary" to `penalty` would name a fragment it has never heard of.
    const live = await currentFragments(orchestration.id);
    const byKey = new Map(live.map((fragment) => [fragment.fragmentKey, fragment]));
    expect(byKey.get('trigger')?.status).toBe('BLOCKED');
    expect(byKey.get('trigger')?.blockedReason).toContain('boundary');
    expect(byKey.get('penalty')?.status).toBe('BLOCKED');
    expect(byKey.get('penalty')?.blockedReason).toContain('trigger');
  });

  it('keeps waiting while anything else can still move', async () => {
    const orchestration = await makeOrchestration();
    await makeFragment(orchestration, {
      fragmentKey: 'trigger',
      fragmentIndex: 0,
      status: 'BLOCKED',
      ...EXHAUSTED,
    });
    await makeFragment(orchestration, {
      fragmentKey: 'penalty',
      fragmentIndex: 1,
      dependsOn: ['trigger'],
      status: 'QUEUED',
    });
    // Independent of the failure, and researchable. One stuck fragment is not
    // a stuck packet.
    await makeFragment(orchestration, {
      fragmentKey: 'standalone',
      fragmentIndex: 2,
      dependsOn: [],
      status: 'QUEUED',
    });

    const result = await advancePacket(orchestration.id);
    expect(result.status).not.toBe('NEEDS_HUMAN');
    expect(result.enqueued.map((entry) => entry.fragmentKey)).toContain('standalone');
  });
});

// ---------------------------------------------------------------------------
// What may be synthesized
// ---------------------------------------------------------------------------

describe('the packet check before synthesis', () => {
  /**
   * Invariant 20: no synthesis over a packet that does not cover the goal's
   * mandatory part.
   *
   * `assessPacket` has enforced that since Step 3 — from `orchestrator.ts`, and
   * from nowhere else. The worker path enqueued the synthesis job straight off
   * the accepted fragments, so a packet missing a mandatory requirement got
   * written up anyway. That is the third time a rule lived on one path and not
   * the other, after the archive coverage check and the dependency cycles.
   */
  it('refuses to queue a synthesis while a mandatory requirement has no evidence', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);

    await createRequirements([
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: 'unanswered',
        ordinal: 0,
        statement: 'Whether Texas requires a licence for the same transaction.',
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      },
    ]);

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);
    await call('brain_complete_work', { ...proof(research), summary: 'claims in' });

    const verify = await claimNextOf('RESEARCH_VERIFY');
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
      sufficiency: 'SUFFICIENT',
    });
    await call('brain_complete_work', { ...proof(verify), summary: 'verified' });

    // The fragment cleared its gate and its claim was accepted. That is not the
    // same question as whether the packet answers the goal.
    expect((await getFragment(fragment.id))?.status).toBe('ACCEPTED');

    const items = await listWorkItems(project.id, { limit: 100 });
    const synthesis = items.filter(
      (item) => item.orchestrationId === orchestration.id && item.workType === 'RESEARCH_SYNTHESIZE',
    );
    expect(synthesis).toHaveLength(0);

    const stopped = await getOrchestration(orchestration.id);
    expect(stopped?.status).toBe('NEEDS_HUMAN');
    expect(stopped?.failureReason).toContain('Texas');
  });

  /**
   * The case the previous version of this test did not cover, and the deployed
   * harness did.
   *
   * It asserted that synthesis is queued when every mandatory requirement is
   * answered — against a fixture with no requirements at all, so it passed
   * vacuously while the real path was blocked. A requirement researched and
   * accepted still reads MISSING in the coverage table, because those rows
   * record what the archive settled at planning time and nothing rewrites them
   * afterwards. So the check refused a packet whose only fragment had cleared
   * its gate.
   */
  it('queues it when the requirement was answered by research rather than the archive', async () => {
    const orchestration = await makeOrchestration();
    const [requirement] = await createRequirements([
      {
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: 'answered-by-research',
        ordinal: 0,
        statement: 'Whether California requires a licence for the transaction.',
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      },
    ]);
    const fragment = await makeFragment(orchestration, {
      requirementIds: [requirement!.id],
    });

    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);
    await call('brain_complete_work', { ...proof(research), summary: 'claims in' });

    const verify = await claimNextOf('RESEARCH_VERIFY');
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
      sufficiency: 'SUFFICIENT',
    });
    await call('brain_complete_work', { ...proof(verify), summary: 'verified' });

    const items = await listWorkItems(project.id, { limit: 100 });
    expect(
      items.filter(
        (item) => item.orchestrationId === orchestration.id && item.workType === 'RESEARCH_SYNTHESIZE',
      ),
    ).toHaveLength(1);
  });
});

/** Claim whatever the runner queued next, rather than queueing it ourselves. */
async function claimNextOf(type: string): Promise<ClaimedWork> {
  const identity = claimIdentity(type);
  const [claimed] = await claimWork({
    admit: auditAdmission(
      await lineageForWorker({
        workerId: identity.workerId,
        credentialId: identity.credentialId,
      }),
    ),
    workerId: identity.workerId,
    credentialId: identity.credentialId,
    scopes: [{ projectId: project.id, scopes: FULL }],
    workTypes: [type],
  });
  if (!claimed) throw new Error(`nothing claimable of type ${type}`);
  holders.set(claimed.workItemId, identity);
  return claimed;
}

// ---------------------------------------------------------------------------
// The rest of the packet: a stranded dependency, through to a filed and
// audited report
// ---------------------------------------------------------------------------

/**
 * The live Step 9 packet's exact shape, and everything that has to happen after
 * it.
 *
 * The state it reached was not one any test described. A verification work item
 * went terminal without recording a verdict, so `faultedFragment` blocked its
 * fragment — at attempt 1 of 2, which is *repairable*, so the exhausted-gap
 * rule did not apply to it. Two penalty fragments depended on that fragment.
 * They were doomed, they were not terminal, and nothing ever made them
 * terminal, so `advancePacket` recomputed the same doom on every call and
 * reported "2 fragment(s) are waiting on a dependency that failed" forever. The
 * packet held seven accepted fragments, an authorization to record gaps, and no
 * way to reach synthesis.
 *
 * So this drives the whole remainder in one test — the state machine's own
 * transitions, never a hand-written row — because each stage's trigger is the
 * previous stage completing, and a suite that enqueues each stage itself proves
 * the tools and skips the thing that was actually broken.
 */
describe('a packet stranded behind a failed prerequisite, to terminal completion', () => {
  interface Stranded {
    orchestration: ResearchOrchestration;
    trigger: ResearchFragment;
    dependents: ResearchFragment[];
    answeredClaimId: string;
    requirementIds: string[];
  }

  const ownershipOf = (claimed: ClaimedWork) => ({
    workItemId: claimed.workItemId,
    leaseId: claimed.leaseId,
    leaseGeneration: claimed.leaseGeneration,
    workerId,
  });

  /** Claim the item the runner queued for one fragment, handing back the rest. */
  async function claimQueued(type: string, fragmentId?: string): Promise<ClaimedWork> {
    const held: ClaimedWork[] = [];
    for (let round = 0; round < 8; round += 1) {
      const identity = claimIdentity(type);
      const [claimed] = await claimWork({
        admit: auditAdmission(
          await lineageForWorker({
            workerId: identity.workerId,
            credentialId: identity.credentialId,
          }),
        ),
        workerId: identity.workerId,
        credentialId: identity.credentialId,
        scopes: [{ projectId: project.id, scopes: FULL }],
        workTypes: [type],
      });
      if (!claimed) break;
      holders.set(claimed.workItemId, identity);
      const item = await getWorkItem(claimed.workItemId);
      if (!fragmentId || item?.fragmentId === fragmentId) {
        for (const other of held) await releaseWork(ownershipOf(other), 'not this fragment');
        return claimed;
      }
      held.push(claimed);
    }
    for (const other of held) await releaseWork(ownershipOf(other), 'not this fragment');
    throw new Error(`the runner queued no ${type}${fragmentId ? ` for ${fragmentId}` : ''}`);
  }

  /** Research a fragment and gate it, as a worker does, all the way to ACCEPTED. */
  async function researchAndAccept(fragment: ResearchFragment): Promise<string> {
    const research = await claimQueued('RESEARCH_FRAGMENT', fragment.id);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    const [stored] = await listClaimsForFragment(fragment.id);
    await call('brain_complete_work', { ...proof(research), summary: 'claims in' });

    const verify = await claimQueued('RESEARCH_VERIFY', fragment.id);
    await call('brain_submit_verification', {
      ...proof(verify),
      verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
      sufficiency: 'SUFFICIENT',
    });
    await call('brain_complete_work', { ...proof(verify), summary: 'verified' });
    return stored!.id;
  }

  /**
   * Build the production shape, through the real transitions.
   *
   * Four mandatory requirements, one fragment each: one answered and accepted,
   * one whose verification dies, and two waiting on that one.
   */
  async function strandedPacket(authorize: boolean): Promise<Stranded> {
    const orchestration = await makeOrchestration();
    const requirements = await createRequirements(
      ['answered', 'trigger', 'penalty-criminal', 'penalty-civil'].map((key, ordinal) => ({
        orchestrationId: orchestration.id,
        projectId: project.id,
        layerId: layer.id,
        requirementKey: key,
        ordinal,
        statement: `Whether ${key} is settled.`,
        necessity: 'MANDATORY' as const,
        kind: 'RESEARCH' as const,
      })),
    );
    // The coverage rows the planning pass writes, before anything runs.
    for (const requirement of requirements) {
      await upsertCoverage({
        orchestrationId: orchestration.id,
        requirementId: requirement.id,
        status: 'MISSING',
        confidence: 0.2,
        reasons: ['Nothing in the archive answers it.'],
        claimIds: [],
        documentIds: [],
        needsResearch: true,
      });
    }

    const answered = await makeFragment(orchestration, {
      fragmentKey: 'answered',
      fragmentIndex: 0,
      requirementIds: [requirements[0]!.id],
    });
    const trigger = await makeFragment(orchestration, {
      fragmentKey: 'trigger',
      fragmentIndex: 1,
      requirementIds: [requirements[1]!.id],
    });
    const dependents = [
      await makeFragment(orchestration, {
        fragmentKey: 'penalty-criminal',
        fragmentIndex: 2,
        dependsOn: ['trigger'],
        requirementIds: [requirements[2]!.id],
      }),
      await makeFragment(orchestration, {
        fragmentKey: 'penalty-civil',
        fragmentIndex: 3,
        dependsOn: ['trigger'],
        requirementIds: [requirements[3]!.id],
      }),
    ];

    if (authorize) {
      await authorizeUnresolvedGaps({
        orchestrationId: orchestration.id,
        authorizedBy: { id: 'usr_operator', email: 'operator@example.test' },
      });
    }

    // The runner mints the work, rather than the test doing it: what broke in
    // production was the state machine's own decisions, so every item here has
    // to be one it decided to create.
    const opened = await advancePacket(orchestration.id);
    expect(opened.enqueued.map((entry) => entry.fragmentKey).sort()).toEqual([
      'answered',
      'trigger',
    ]);

    // One fragment researched, verified and accepted, so the packet holds real
    // evidence — a packet with none stops for a different reason entirely.
    const answeredClaimId = await researchAndAccept(answered);

    // And the one that fails the way the live packet's did: a verification work
    // item that goes terminal without recording a verdict.
    const research = await claimQueued('RESEARCH_FRAGMENT', trigger.id);
    await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
    await call('brain_complete_work', { ...proof(research), summary: 'claims in' });
    const doomedVerify = await claimQueued('RESEARCH_VERIFY', trigger.id);
    await call('brain_fail_work', {
      ...proof(doomedVerify),
      category: 'WORKER_ERROR',
      detail: 'the allowance ran out mid-verification',
      retryable: false,
    });

    /**
     * And then the repair, which is new — and is the difference between this
     * packet and the one that actually ran.
     *
     * In production the trigger fragment failed here, once, with two repair
     * attempts still in its budget, and the runner stranded both dependents and
     * declared three gaps. It had no repair planner on this path, so a fragment
     * that failed its first attempt was treated as unanswerable. That is most
     * of the distance between the filed New-York-only interim packet and a
     * five-state answer.
     *
     * The runner now plans the second attempt from what failed. So the fixture
     * has to spend it before the packet can honestly be called stranded: fail,
     * repair, fail again, *then* out of attempts. The stranding tests below are
     * unchanged in what they assert; they are simply reached the way a packet
     * with a repair budget actually reaches them.
     */
    // No advance call here: `brain_fail_work` already made one, and that is the
    // point. The repair has to be minted by the packet's own reaction to the
    // failure, because in production nothing else was ever going to call the
    // runner again.
    const repaired = (await currentFragments(orchestration.id)).find(
      (fragment) => fragment.fragmentKey === 'trigger',
    )!;
    expect(repaired.attempt).toBe(2);
    expect(repaired.id).not.toBe(trigger.id);
    expect(repaired.status).toBe('QUEUED');

    const repairResearch = await claimQueued('RESEARCH_FRAGMENT', repaired.id);
    await call('brain_submit_claims', { ...proof(repairResearch), claims: [SOURCED] });
    await call('brain_complete_work', { ...proof(repairResearch), summary: 'claims in' });
    const repairVerify = await claimQueued('RESEARCH_VERIFY', repaired.id);
    await call('brain_fail_work', {
      ...proof(repairVerify),
      category: 'WORKER_ERROR',
      detail: 'the allowance ran out mid-verification',
      retryable: false,
    });

    return {
      orchestration: (await getOrchestration(orchestration.id))!,
      // The current attempt, which is the one the packet is now stopped on.
      trigger: (await getFragment(repaired.id))!,
      dependents,
      answeredClaimId,
      requirementIds: requirements.map((requirement) => requirement.id),
    };
  }

  /** Every work item this packet has ever had, by type. */
  async function itemsByType(orchestrationId: string): Promise<Map<string, WorkItem[]>> {
    const mine = (await listWorkItems(project.id, { limit: 300 })).filter(
      (item) => item.orchestrationId === orchestrationId,
    );
    const byType = new Map<string, WorkItem[]>();
    for (const item of mine) byType.set(item.workType, [...(byType.get(item.workType) ?? []), item]);
    return byType;
  }

  const PRIMARY = {
    assignment_satisfied: 'PARTIAL',
    requirement_findings: ['One requirement is answered from its own statute.'],
    structural_findings: [],
    boundary_findings: [],
    consistency_findings: [],
    candidate_gaps: [],
    notes: 'The declared gaps are named in the report itself.',
  };

  const ADVERSARIAL = {
    attacks: [
      {
        attack: 'The report files a conclusion while three requirements were never researched.',
        assessment: 'NOT_MATERIAL',
        reasoning: 'They are declared as unresolved gaps in the report rather than answered.',
      },
    ],
    strongest_reason_not_to_advance: 'Three of four requirements carry no evidence at all.',
  };

  const JUDGE = {
    verdict: 'READY_FOR_SYNTHESIS',
    summary: 'What the packet claims is supported; what it does not claim is declared.',
    next_action: 'File it, with the gaps recorded.',
    gap_classifications: [],
    foundational_gap_count: 0,
    targeted_research_runs_required: 0,
    synthesis_ready: true,
    freeze_ready: false,
    confidence: 0.7,
  };

  it('resolves the stranded dependents, records the gaps, and reaches exactly one synthesis', async () => {
    const { orchestration, trigger, dependents } = await strandedPacket(true);

    /**
     * Nothing is advanced here on purpose.
     *
     * The failing verification's own `brain_fail_work` is the last thing
     * `strandedPacket` does, and that call advances the packet. It has to be
     * enough: once the trigger fragment is blocked there is no more work in
     * this packet, so nothing else will ever call the runner. A packet that
     * needs one more nudge from somewhere is a packet that stops, and that is
     * precisely where the live one stopped.
     */

    // 1. The prerequisite is blocked by the fault, and has now spent its
    //    repair budget — which is what makes the stranding below honest.
    //
    //    This assertion used to read `attempt < maxRepairs`, with a note that
    //    the fragment was "still repairable — so the exhausted-gap rule is not
    //    what is operating here". That was true, and it was the bug: a fragment
    //    with attempts left was stranding its dependents instead of using them.
    const live = await currentFragments(orchestration.id);
    const byKey = new Map(live.map((fragment) => [fragment.fragmentKey, fragment]));
    const blockedTrigger = byKey.get('trigger')!;
    expect(blockedTrigger.status).toBe('BLOCKED');
    expect(blockedTrigger.attempt).toBe(blockedTrigger.maxRepairs);
    expect(blockedTrigger.blockedReason).toContain('verification');
    expect(blockedTrigger.id).toBe(trigger.id);

    // 2. Both dependents are terminal, each naming the prerequisite, each with
    //    a completion time. Not QUEUED, which is what they used to be forever.
    for (const dependent of dependents) {
      const after = byKey.get(dependent.fragmentKey)!;
      expect(after.status).toBe('BLOCKED');
      expect(after.blockedReason).toContain('trigger');
      expect(after.completedAt).not.toBeNull();
    }

    // 3. The requirements they leave open are recorded as declared gaps, with
    //    a note saying why — including the prerequisite's own, because a packet
    //    cannot declare the penalty question out of scope while holding open
    //    the trigger question that is the only reason it is unanswerable.
    const coverage = await listCoverage(orchestration.id);
    const closed = coverage.filter((entry) => entry.status === 'NOT_REQUIRED');
    expect(closed).toHaveLength(3);
    for (const entry of closed) expect((entry.userOverride ?? '').length).toBeGreaterThan(0);
    /*
     * The answered one is untouched by the narrowing, and it reads as answered.
     *
     * This asserted `MISSING`, which was the defect rather than the rule: the
     * requirement's fragment had cleared all seven gate conditions and nothing
     * moved its coverage, because `reconcileAcceptedFragment` had one caller
     * and it was not this path. The comment above already described the truth.
     */
    const answered = coverage.find((entry) => !closed.includes(entry));
    expect(answered?.status).toBe('SATISFIED');
    expect(answered?.userOverride ?? '').toBe('');

    // 4. And exactly one synthesis is claimable.
    const items = await itemsByType(orchestration.id);
    expect(items.get('RESEARCH_SYNTHESIZE')).toHaveLength(1);
    expect(items.get('RESEARCH_SYNTHESIZE')![0]!.state).toBe('QUEUED');
    expect((await getOrchestration(orchestration.id))?.status).toBe('SYNTHESIZING');

    // 5. And advancing again changes none of it.
    await advancePacket(orchestration.id);
    await advancePacket(orchestration.id);
    const again = await itemsByType(orchestration.id);
    expect(again.get('RESEARCH_SYNTHESIZE')).toHaveLength(1);
    expect(
      (await listCoverage(orchestration.id)).filter((entry) => entry.status === 'NOT_REQUIRED'),
    ).toHaveLength(3);
  });

  it('runs synthesis, then the three audit roles one at a time, to a terminal packet', async () => {
    const { orchestration, answeredClaimId } = await strandedPacket(true);

    // ---- Synthesis -------------------------------------------------------
    const synth = await claimQueued('RESEARCH_SYNTHESIZE');
    await call('brain_submit_synthesis', {
      ...proof(synth),
      report:
        `California defines a real estate broker at section 10131 [${answeredClaimId}]. ` +
        'The trigger question and both penalty questions are recorded as unresolved gaps.',
      cited_claim_ids: [answeredClaimId],
    });
    await call('brain_complete_work', { ...proof(synth), summary: 'filed' });

    // The canonical artifact exists, and its bytes come back out of the store.
    const filed = await getOrchestration(orchestration.id);
    expect(filed?.documentId).not.toBeNull();
    const document = await getDocument(filed!.documentId!);
    expect(document?.canonicalName).toBeTruthy();
    const bytes = await readObject(document!.storageKey!);
    expect(bytes.toString('utf8')).toContain('section 10131');

    // ---- The three roles, strictly in order, on independent surfaces ------
    //
    // Each role runs as a different surface, because the signed matrix now
    // requires it: PRIMARY and ADVERSARIAL on different accounts, the JUDGE in
    // a session that is neither of theirs. Brain refuses the claim otherwise,
    // so this loop is the shape a compliant packet has — not a convention the
    // test chose.
    const fleet = await auditFleet();
    const surfaceFor: Record<string, { workerId: string; credentialId: string }> = {
      PRIMARY: fleet.primary,
      ADVERSARIAL: fleet.adversarial,
      JUDGE: fleet.judge,
    };
    const roles: string[] = [];
    for (const expected of ['PRIMARY', 'ADVERSARIAL', 'JUDGE']) {
      const queued = (await itemsByType(orchestration.id)).get('RESEARCH_AUDIT') ?? [];
      const open = queued.filter((item) => item.state === 'QUEUED' || item.state === 'LEASED');
      // Exactly one role is offered at a time. Three opinions in parallel is a
      // different and much weaker thing than one argument.
      expect(open).toHaveLength(1);
      expect(open[0]!.payload['role']).toBe(expected);

      await as(surfaceFor[expected]!, async () => {
        const claimed = await claimQueued('RESEARCH_AUDIT');
        const field = expected === 'PRIMARY' ? 'primary' : expected === 'ADVERSARIAL' ? 'adversarial' : 'judge';
        const body = expected === 'PRIMARY' ? PRIMARY : expected === 'ADVERSARIAL' ? ADVERSARIAL : JUDGE;
        const value = await call('brain_submit_audit', { ...proof(claimed), [field]: body });
        roles.push(value['role'] as string);
        expect(value['advancesState']).toBe(expected === 'JUDGE');
        await call('brain_complete_work', { ...proof(claimed), summary: `${expected} in` });
      });
    }
    expect(roles).toEqual(['PRIMARY', 'ADVERSARIAL', 'JUDGE']);

    // ---- Terminal ---------------------------------------------------------
    const done = await getOrchestration(orchestration.id);
    expect(done?.status).toBe('COMPLETE');
    expect(done?.completedAt).not.toBeNull();
    expect(done?.verdict).toBe('READY_FOR_SYNTHESIS');

    // The judge's verdict is a structured record, not prose.
    const audits = await listAuditsByProject(project.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.verdict).toBe('READY_FOR_SYNTHESIS');
    expect(done?.auditId).toBe(audits[0]!.id);

    // Nothing is left queued or leased for this packet.
    const remaining = [...(await itemsByType(orchestration.id)).values()]
      .flat()
      .filter((item) => item.state === 'QUEUED' || item.state === 'LEASED');
    expect(remaining).toHaveLength(0);
  });

  /**
   * A worker writes the report from the assignment alone.
   *
   * `brain_submit_synthesis` refuses a report whose citations do not resolve to
   * accepted claims — the whole report, not the sentence — and until now the
   * assignment for a synthesis item carried no claims and no ids. A synthesis
   * item has no fragment, so `claimsToVerify` was null and there was nothing
   * else to read. The report was writable only by a session that had submitted
   * the claims itself and still had the ids in front of it.
   *
   * Every test in this file, and the hosted harness, were exactly that session:
   * they take ids from `listClaimsForFragment` or from a local variable left
   * over from `brain_submit_claims`. The gap could not show. It is the same
   * blind spot that hid the verification deadlock a stage earlier, and the only
   * test shape that catches it is this one — **nothing here reads the
   * database.** Every id used comes out of `brain_get_assignment`.
   */
  it('hands the synthesis the accepted ledger, so the report is writable from the assignment alone', async () => {
    const { orchestration } = await strandedPacket(true);

    const synth = await claimQueued('RESEARCH_SYNTHESIZE');
    const value = await call('brain_get_assignment', { work_item_id: synth.workItemId });
    const assignment = value['assignment'] as Record<string, unknown>;
    const ledger = assignment['claimsToCite'] as Record<string, unknown>[] | null;

    // The ledger is there, and it is the accepted claims — not every claim
    // submitted, because a report may only cite what the gate accepted.
    expect(Array.isArray(ledger)).toBe(true);
    expect(ledger!.length).toBeGreaterThan(0);
    expect(ledger!.length).toBe((await acceptedClaims(orchestration.id)).length);

    // Each entry carries what a citation needs: the id to cite it by, the
    // sentence, where it came from, and which fragment established it.
    for (const entry of ledger!) {
      expect(typeof entry['claimId']).toBe('string');
      expect(typeof entry['claim']).toBe('string');
      expect(entry['sourceUrl']).toBeTruthy();
      expect(entry['fragmentKey']).toBeTruthy();
    }

    // And the report goes in, cited only from what the assignment handed over.
    const citedIds = ledger!.map((entry) => entry['claimId'] as string);
    await call('brain_submit_synthesis', {
      ...proof(synth),
      report: `The answered question is settled [${citedIds.join('] [')}].`,
      cited_claim_ids: citedIds,
    });
    await call('brain_complete_work', { ...proof(synth), summary: 'filed' });

    expect((await getOrchestration(orchestration.id))?.documentId).not.toBeNull();
  });

  /** A synthesis ledger is for a synthesis. Nothing else is handed one. */
  it('carries no ledger on any other kind of work', async () => {
    const orchestration = await makeOrchestration();
    const fragment = await makeFragment(orchestration);
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);

    const value = await call('brain_get_assignment', { work_item_id: research.workItemId });
    expect((value['assignment'] as Record<string, unknown>)['claimsToCite']).toBeNull();
  });

  it('creates no second of anything, however often it is advanced or restarted', async () => {
    const { orchestration, answeredClaimId } = await strandedPacket(true);

    // Advancing repeatedly at every stage, and a boot sweep between each — the
    // two paths that both call the runner, which is where a duplicate would
    // come from if `alreadyCreated` were ever wrong.
    const churn = async (): Promise<void> => {
      await resumePulledPackets();
    };

    await churn();
    const synth = await claimQueued('RESEARCH_SYNTHESIZE');
    await call('brain_submit_synthesis', {
      ...proof(synth),
      report: `Section 10131 [${answeredClaimId}].`,
      cited_claim_ids: [answeredClaimId],
    });
    await call('brain_complete_work', { ...proof(synth), summary: 'filed' });
    await churn();

    // Each role on its own surface: Brain refuses the claim otherwise, so this
    // is the only shape the three roles can run in.
    const fleet = await auditFleet();
    for (const [field, body, surface] of [
      ['primary', PRIMARY, fleet.primary],
      ['adversarial', ADVERSARIAL, fleet.adversarial],
      ['judge', JUDGE, fleet.judge],
    ] as [string, Record<string, unknown>, { workerId: string; credentialId: string }][]) {
      await as(surface, async () => {
        const claimed = await claimQueued('RESEARCH_AUDIT');
        await call('brain_submit_audit', { ...proof(claimed), [field]: body });
        await call('brain_complete_work', { ...proof(claimed), summary: `${field} in` });
      });
      await churn();
    }

    const items = await itemsByType(orchestration.id);
    const count = (type: string): number => (items.get(type) ?? []).length;
    // One research item and one verification per fragment *attempt* that got
    // that far, one synthesis, three audits — one per role, never a fourth.
    //
    // Three rather than two of each: `answered`, the trigger's first attempt,
    // and the trigger's repair. A repair is a new attempt of the question with
    // its own fragment row, its own claims and its own verdict — §5 — so its
    // work items are not duplicates of the first attempt's. The duplicate this
    // test is actually about is a second item for the *same* target, and the
    // per-attempt breakdown below is what rules that out.
    expect(count('RESEARCH_SYNTHESIZE')).toBe(1);
    expect(count('RESEARCH_AUDIT')).toBe(3);
    expect(count('RESEARCH_FRAGMENT')).toBe(3);
    expect(count('RESEARCH_VERIFY')).toBe(3);
    for (const type of ['RESEARCH_FRAGMENT', 'RESEARCH_VERIFY']) {
      const perTarget = new Map<string, number>();
      for (const item of items.get(type) ?? []) {
        perTarget.set(item.fragmentId ?? '', (perTarget.get(item.fragmentId ?? '') ?? 0) + 1);
      }
      for (const [, seen] of perTarget) expect(seen).toBe(1);
    }

    // One document, one audit, one accepted claim ledger.
    expect(await listAuditsByProject(project.id)).toHaveLength(1);
    expect(await acceptedClaims(orchestration.id)).toHaveLength(1);
    const after = await getOrchestration(orchestration.id);
    expect(after?.status).toBe('COMPLETE');

    // And a boot sweep against a finished packet queues nothing at all.
    await resumePulledPackets();
    const settled = await itemsByType(orchestration.id);
    expect((settled.get('RESEARCH_SYNTHESIZE') ?? []).length).toBe(1);
    expect((settled.get('RESEARCH_AUDIT') ?? []).length).toBe(3);

    /**
     * One gap event per narrowing, and none per advance.
     *
     * The packet narrows in two waves — the faulted fragment first, then the
     * dependents once they are terminal — so two events is the honest record
     * and one would be a lie about when the second decision was taken. What
     * must never happen is an event on a pass that closed nothing:
     * `project_events` is append-only, so that noise would be permanent and
     * would grow on every boot.
     */
    const gapEvents = async (): Promise<Record<string, unknown>[]> =>
      (await listEvents(project.id, 500))
        .filter(
          (event) =>
            event.eventType === 'RESEARCH_COVERAGE_GAP' &&
            event.payload['orchestrationId'] === orchestration.id,
        )
        .map((event) => event.payload);

    const events = await gapEvents();
    expect(events.length).toBeGreaterThan(0);
    for (const payload of events) expect(payload['requirementsClosed']).toBeGreaterThan(0);
    // Three requirements narrowed in total, each exactly once.
    const closedTotal = events.reduce(
      (total, payload) => total + (payload['requirementsClosed'] as number),
      0,
    );
    expect(closedTotal).toBe(3);

    // And advancing again adds none.
    await churn();
    expect(await gapEvents()).toHaveLength(events.length);
  });

  /**
   * One pass, one fault, and a healthy fragment beside it.
   *
   * The re-derive that resolves a stranded dependent runs in the middle of a
   * pass that may have already minted work — and the status update that says
   * "this packet is running again" used to live on the path the re-derive
   * skips. So a packet could come out of an advance holding a claimable item
   * and still reading NEEDS_HUMAN, which is the stale-reason problem the
   * runner has been bitten by twice.
   */
  it('reports itself researching when one pass both faults a fragment and mints work', async () => {
    const orchestration = await makeOrchestration();
    const faulting = await makeFragment(orchestration, {
      fragmentKey: 'faulting',
      fragmentIndex: 0,
    });
    await makeFragment(orchestration, { fragmentKey: 'healthy', fragmentIndex: 1 });

    // The packet has already been stopped for a person over something else.
    await updateOrchestration(orchestration.id, {
      status: 'NEEDS_HUMAN',
      failureReason: 'An earlier fragment exhausted its evidence paths.',
    });

    // A research item that completed without ever recording a claim: the fault
    // this pass will find, on `faulting` only.
    const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', faulting);
    await getDb().run(
      `UPDATE work_items SET state = 'SUCCEEDED', lease_id = NULL, worker_id = NULL,
        lease_expires_at = NULL WHERE id = ?`,
      [research.workItemId],
    );

    const result = await advancePacket(orchestration.id);

    // The healthy fragment got its work, in the same call that faulted the
    // other one, and the result says so.
    expect(result.enqueued.map((entry) => entry.fragmentKey)).toEqual(['healthy']);
    const after = await getOrchestration(orchestration.id);
    expect(after?.status).toBe('RESEARCHING');
    expect(after?.failureReason).toBeNull();
    expect((await getFragment(faulting.id))?.status).toBe('BLOCKED');
  });

  /**
   * The same stranding, on a packet nobody authorized.
   *
   * The dependents still become terminal, because a fragment that can never
   * start is a fact rather than a decision about scope. What does not happen is
   * the narrowing: no requirement is written off, no synthesis is minted, and
   * the packet stops for a person and stays stopped however often it is
   * advanced or rebooted.
   */
  it('leaves the unauthorized twin at NEEDS_HUMAN with nothing narrowed', async () => {
    const { orchestration, dependents } = await strandedPacket(false);

    for (let i = 0; i < 3; i += 1) await advancePacket(orchestration.id);
    await resumePulledPackets();

    const live = await currentFragments(orchestration.id);
    const byKey = new Map(live.map((fragment) => [fragment.fragmentKey, fragment]));
    for (const dependent of dependents) {
      expect(byKey.get(dependent.fragmentKey)?.status).toBe('BLOCKED');
      expect(byKey.get(dependent.fragmentKey)?.blockedReason).toContain('trigger');
    }

    /*
     * Nothing narrowed — which is a claim about `NOT_REQUIRED`, not about
     * `MISSING`. Asserting that every row stayed `MISSING` additionally pinned
     * the coverage defect: the one requirement whose fragment was accepted is
     * answered, and reading it as missing is the person-facing contradiction
     * this test was quietly protecting.
     */
    const coverage = await listCoverage(orchestration.id);
    expect(coverage.every((entry) => entry.status !== 'NOT_REQUIRED')).toBe(true);
    expect(coverage.every((entry) => (entry.userOverride ?? '') === '')).toBe(true);

    // Nothing minted, and the packet says why it stopped.
    const items = await itemsByType(orchestration.id);
    expect(items.get('RESEARCH_SYNTHESIZE') ?? []).toHaveLength(0);
    const stopped = await getOrchestration(orchestration.id);
    expect(stopped?.status).toBe('NEEDS_HUMAN');
    expect(stopped?.failureReason).toContain('mandatory');
    expect(stopped?.documentId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// RES-1: why research fails its gate, as a reading
// ---------------------------------------------------------------------------

describe('the gate-failure distribution', () => {
  /**
   * The measurement RES-1 asked for, driven through the real tools so the rows
   * it counts are the rows the gate actually writes. Three populations kept
   * apart: fragments by outcome and first cause, claims (including supported
   * claims inside a fragment that still blocked), and packets.
   */
  it('counts blocked fragments by first cause and keeps supported claims separate', async () => {
    const orchestration = await makeOrchestration();
    const passing = await makeFragment(orchestration);
    const failing = await makeFragment(orchestration, {
      fragmentKey: 'licence-texas',
      fragmentIndex: 1,
      requiredEvidence: [
        { id: 'statute', description: 'statute', necessity: 'REQUIRED' },
        { id: 'regulator', description: 'regulator guidance', necessity: 'REQUIRED' },
      ],
    });

    for (const fragment of [passing, failing]) {
      const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
      await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
      const [stored] = await listClaimsForFragment(fragment.id);
      await call('brain_complete_work', { ...proof(research), summary: 'claims in' });
      const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
      await call('brain_submit_verification', {
        ...proof(verify),
        verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
        sufficiency: 'SUFFICIENT',
      });
      await call('brain_complete_work', { ...proof(verify), summary: 'gated' });
    }
    expect((await getFragment(passing.id))?.status).toBe('ACCEPTED');
    expect((await getFragment(failing.id))?.status).toBe('BLOCKED');

    const { gateFailureDistribution } = await import('../server/repos/research.ts');
    // Pinned past now: a default `until` read in the gate's own millisecond
    // excludes what the gate just wrote (`completed_at < until`).
    const reading = await gateFailureDistribution({
      projectId: project.id,
      since: new Date(Date.now() - 3_600_000).toISOString(),
      until: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(reading.fragments).toEqual({ judged: 2, accepted: 1, blocked: 1 });
    expect(reading.blockedByCause).toEqual({ REQUIRED_LANE_EMPTY: 1 });
    // The blocked fragment's claim was supported, and it is counted as such —
    // a claim being supported and a fragment answering its question are two
    // different facts.
    expect(reading.claims.accepted).toBe(2);
    expect(reading.claims.acceptedInBlocked).toBe(1);
    expect(reading.packets.total).toBe(1);
    expect(reading.examples['REQUIRED_LANE_EMPTY']![0]!.fragmentId).toBe(failing.id);

    // A window that ends before the gate ran is a different, empty population.
    const earlier = await gateFailureDistribution({
      projectId: project.id,
      since: new Date(Date.now() - 7_200_000).toISOString(),
      until: new Date(Date.now() - 3_600_000).toISOString(),
    });
    expect(earlier.fragments.judged).toBe(0);
  });

  it('names a cause it cannot read as unclassified rather than guessing', async () => {
    const { classifyBlock } = await import('../server/services/research/gate.ts');
    // Nothing the gate judged: said as that, not as a gate cause Brain cannot read.
    expect(classifyBlock({ blockedReason: 'something new', verdictDetail: null })).toBe('NO_GATE_VERDICT');
    expect(
      classifyBlock({ blockedReason: 'getaddrinfo ENOTFOUND www.stlouis-mo.gov', verdictDetail: null }),
    ).toBe('SOURCE_ACCESS');
    expect(
      classifyBlock({ blockedReason: 'proxy answered CONNECT 403 for www.nj.gov', verdictDetail: null }),
    ).toBe('SOURCE_ACCESS');
    // The gate judged it and no rule fits: still unclassified rather than guessed.
    expect(
      classifyBlock({
        blockedReason: 'x',
        verdictDetail: { claims: [{}], unresolvedRetrieval: [], acceptedClaims: 1, rejectedClaims: 0, coverage: [], reasons: [] },
      }),
    ).toBe('UNCLASSIFIED');
    expect(
      classifyBlock({
        blockedReason: 'A verification work item for this fragment finished without recording anything.',
        verdictDetail: null,
      }),
    ).toBe('WORK_FAULTED');
    expect(
      classifyBlock({
        blockedReason: 'x',
        verdictDetail: { claims: [], unresolvedRetrieval: [{}], acceptedClaims: 0, rejectedClaims: 0 },
      }),
    ).toBe('SOURCES_UNREADABLE');
  });
});

/**
 * Production, request `req_F11L81JQNiBz`: Supabase Storage answered a synthesis
 * upload `429 too_many_connections` / `SlowDown`. The store refused before it
 * took anything, but Brain classified every write refusal as an unknown outcome,
 * so the worker was told "could not be completed" — which reads as a fault —
 * and the filing waited on the tick's one-per-packet recovery instead of the
 * worker simply sending the same call again.
 *
 * This drives the real submission tool through `callTool` against a real
 * `SupabaseStorageProvider` whose bucket answers the first upload with that
 * 429, and then lets the worker retry exactly as the answer tells it to.
 */
describe('a synthesis upload the store refused for now', () => {
  function bucket(refuseUploads: number) {
    const objects = new Map<string, Buffer>();
    let refusals = refuseUploads;
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      const method = (init?.method ?? 'GET').toUpperCase();
      const list = /\/storage\/v1\/object\/list\/([^/?]+)$/.exec(href);
      if (list) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { prefix?: string };
        const scope = (parsed.prefix ?? '').replace(/^\/+|\/+$/g, '');
        const seen = new Map<string, { name: string; id: string | null; size: number }>();
        for (const [key, value] of objects) {
          if (scope && !key.startsWith(`${scope}/`)) continue;
          const rest = scope ? key.slice(scope.length + 1) : key;
          const slash = rest.indexOf('/');
          const name = slash === -1 ? rest : rest.slice(0, slash);
          seen.set(name, { name, id: slash === -1 ? key : null, size: value.byteLength });
        }
        return new Response(
          JSON.stringify([...seen.values()].map((e) => ({ name: e.name, id: e.id, metadata: { size: e.size } }))),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const object = /\/storage\/v1\/object\/([^/]+)\/(.+)$/.exec(href);
      if (!object) return new Response('unhandled', { status: 500 });
      const key = object[2]!.split('/').map((s) => decodeURIComponent(s)).join('/');
      if (method === 'POST' || method === 'PUT') {
        if (refusals > 0) {
          refusals -= 1;
          return new Response(
            JSON.stringify({ statusCode: '429', error: 'too_many_connections', message: 'SlowDown' }),
            { status: 429 },
          );
        }
        if (objects.has(key)) return new Response('duplicate', { status: 409 });
        objects.set(key, Buffer.from(init!.body as Uint8Array));
        return new Response('{}', { status: 200 });
      }
      if (method === 'DELETE') {
        objects.delete(key);
        return new Response('{}', { status: 200 });
      }
      const found = objects.get(key);
      if (!found) return new Response('not found', { status: 404 });
      return new Response(new Uint8Array(found), { status: 200 });
    }) as unknown as typeof fetch;
    return { fetchImpl, objects };
  }

  it('answers retryable, files nothing, and the same call files and reads back once the store takes it', async () => {
    const { resetStorage, initStorage } = await import('../server/services/storage/index.ts');
    const { callTool } = await import('../server/mcp/execute.ts');
    const store = bucket(1);
    resetStorage();
    await initStorage({
      config: {
        provider: 'supabase',
        supabaseUrl: 'https://example.supabase.co',
        serviceRoleKey: 'service-role',
        bucket: 'brain',
      },
      fetchImpl: store.fetchImpl,
      verify: false,
    });
    try {
      const orchestration = await makeOrchestration();
      const fragment = await makeFragment(orchestration);
      const research = await claimFor(orchestration, 'RESEARCH_FRAGMENT', fragment);
      await call('brain_submit_claims', { ...proof(research), claims: [SOURCED] });
      const [stored] = await listClaimsForFragment(fragment.id);
      await call('brain_complete_work', { ...proof(research), summary: 'claims in' });
      const verify = await claimFor(orchestration, 'RESEARCH_VERIFY', fragment);
      await call('brain_submit_verification', {
        ...proof(verify),
        verdicts: [{ claim_id: stored!.id, supports_claim: true, ...MATCHES, note: 'Reads directly.' }],
        sufficiency: 'SUFFICIENT',
      });
      await call('brain_complete_work', { ...proof(verify), summary: 'verified' });

      const synth = await claimFor(orchestration, 'RESEARCH_SYNTHESIZE', null);
      const args = {
        ...proof(synth),
        report: `California defines a real estate broker at section 10131 [${stored!.id}].`,
        cited_claim_ids: [stored!.id],
      };
      const send = async () =>
        callTool({
          toolName: 'brain_submit_synthesis',
          args,
          principal: await principalFor(FULL),
          requestId: `req_${Math.random().toString(36).slice(2)}`,
          clientName: null,
          protocolVersion: '2025-11-25',
          userAgent: null,
          remoteAddr: null,
        });

      const refused = (await send()).result as unknown as {
        isError: boolean;
        structuredContent: { error: Record<string, unknown> };
      };
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent.error['kind']).toBe('RATE_OR_CAPACITY_RETRYABLE');
      expect(refused.structuredContent.error['retryable']).toBe(true);
      // Nothing landed and nothing committed: the packet holds no document.
      expect(store.objects.size).toBe(0);
      expect((await getOrchestration(orchestration.id))!.documentId).toBeNull();

      const filed = (await send()).result as unknown as {
        isError: boolean;
        structuredContent: Record<string, unknown>;
      };
      expect(filed.isError).toBe(false);
      expect(filed.structuredContent['filed']).toBe(true);
      const documentId = String(filed.structuredContent['documentId']);
      const document = await getDocument(documentId);
      expect(document).toBeTruthy();
      // Read back through the store it was written to, not from memory.
      expect(store.objects.size).toBe(1);
      const bytes = await readObject(document!.storageKey!);
      expect(bytes.toString('utf8')).toContain('section 10131');
      expect((await getOrchestration(orchestration.id))!.documentId).toBe(documentId);
    } finally {
      resetStorage();
    }
  });

  it('keeps an upload refused with a 5xx unclassified, because it may have landed', async () => {
    const { SupabaseStorageProvider, isStoreCapacityRefusal } = await import(
      '../server/services/storage/index.ts'
    );
    for (const [status, retryable] of [[429, true], [500, false], [503, false], [544, false], [403, false]] as const) {
      const store = new SupabaseStorageProvider({
        url: 'https://example.supabase.co',
        serviceRoleKey: 'k',
        bucket: 'brain',
        fetchImpl: (async () => new Response('no', { status })) as unknown as typeof fetch,
      });
      const error = await store.put({ key: 'projects/p/documents/d/a.md', body: Buffer.from('x') }).catch((e) => e);
      expect(isStoreCapacityRefusal(error), `HTTP ${status}`).toBe(retryable);
    }
  });
});
