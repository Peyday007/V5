import { getDb } from '../../db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID, SYSTEM_COMMERCIAL_PROJECT_SLUG } from '../../domain/systemCommercialScope.ts';
import type { Project, RussellGoal } from '../../domain/types.ts';
import { getCashMode } from '../../repos/cashMode.ts';
import { recordEvent } from '../../repos/events.ts';
import { provisionSystemCommercialFilingLayer } from '../../repos/layers.ts';
import { createProject, getProject, getProjectBySlug } from '../../repos/projects.ts';
import { ALWAYS_PROHIBITED, authorityNow, createGoal, getGoal, mapGoal } from '../../repos/russellAuthority.ts';
import { parseJson } from '../../repos/util.ts';
import { systemCommercialDiscoveryEnabled } from './systemCommercialControl.ts';

const PROJECT_NAME = 'GB2 Standing Commercial Research';
const GRANT_NAME = 'Standing commercial discovery';
const GRANT_ID = 'rgl_system_commercial_discovery';
const ACTOR_ID = 'usr_system_commercial_discovery';
const POLICY = 'GB2_STANDING_RESEARCH_V1';
const OWNER_DECISION = 'I explicitly authorize continuous, economy-wide commercial discovery using existing authorized computing and research resources.';
const RELEASE_ACKNOWLEDGEMENT = 'https://github.com/Peyday007/V5/issues/1781#issuecomment-7564793570';

export async function isSystemCommercialDiscoveryProject(projectId: string): Promise<boolean> {
  // The reservation survives a stop, project edits, or an invalidated grant.
  return projectId === SYSTEM_COMMERCIAL_PROJECT_ID;
}

function isDedicatedProject(project: Project | null): boolean {
  return project?.id === SYSTEM_COMMERCIAL_PROJECT_ID &&
    project.slug === SYSTEM_COMMERCIAL_PROJECT_SLUG && project.purpose === 'PROJECT' &&
    project.status === 'ACTIVE' && project.northStar === null;
}

const DISABLED_ATTRIBUTION_SQL =
  `SELECT u.id FROM users u WHERE u.id = ? AND u.kind = 'SYSTEM' AND u.disabled_at IS NOT NULL
     AND u.is_brain_admin = 0 AND u.email IS NULL AND u.password_verifier IS NULL AND u.pin_verifier IS NULL
     AND u.created_by_type = 'SYSTEM' AND u.created_by_id = ?
     AND NOT EXISTS (SELECT 1 FROM user_passkeys p WHERE p.user_id = u.id)
     AND NOT EXISTS (SELECT 1 FROM project_memberships m WHERE m.principal_type = 'HUMAN' AND m.principal_id = u.id AND m.revoked_at IS NULL)`;

async function hasDisabledAttribution(): Promise<boolean> {
  return (await getDb().get<{ id: string }>(DISABLED_ATTRIBUTION_SQL, [ACTOR_ID, POLICY])) != null;
}

function hasExactGrantTerms(goal: RussellGoal | null): goal is RussellGoal {
  return goal !== null && goal.id === GRANT_ID && goal.projectId === SYSTEM_COMMERCIAL_PROJECT_ID &&
    goal.name === GRANT_NAME && goal.ownerUserId === ACTOR_ID && goal.createdByUserId === ACTOR_ID &&
    goal.purpose === 'STANDING' && goal.policyVersion === 1 && goal.state === 'ACTIVE' &&
    goal.startsAt <= authorityNow() && goal.expiresAt === null && goal.revokedAt === null &&
    goal.allowedWork.length === 1 && goal.allowedWork[0] === 'RESEARCH' &&
    ALWAYS_PROHIBITED.every((action) => goal.prohibitions.includes(action)) &&
    goal.workPolicy === 'UNCAPPED' && goal.maxConcurrent === 1 && goal.maxExternalSpend === 0 &&
    goal.maxMissions === 0 && goal.maxFragments === 0 && goal.maxProbes === 0;
}

/** Read all authority prerequisites from one fresh database statement before each protected operation. */
export async function getActiveSystemCommercialDiscoveryGrant(projectId: string): Promise<RussellGoal | null> {
  if (!systemCommercialDiscoveryEnabled() || projectId !== SYSTEM_COMMERCIAL_PROJECT_ID) return null;
  const rows = await getDb().all<Parameters<typeof mapGoal>[0] & { owner_event_payload: string }>(
    `SELECT g.*, e.payload AS owner_event_payload
       FROM russell_goals g
       JOIN projects p ON p.id = g.project_id
       JOIN project_events e ON e.entity_type = 'RUSSELL_GOAL' AND e.entity_id = g.id
        AND e.project_id = p.id AND e.event_type = 'RUSSELL_AUTHORITY_GRANTED'
      WHERE g.id = ? AND p.id = ? AND p.slug = ? AND p.purpose = 'PROJECT'
        AND p.status = 'ACTIVE' AND p.north_star IS NULL
        AND NOT EXISTS (SELECT 1 FROM cash_modes c WHERE c.project_id = p.id)
        AND EXISTS (${DISABLED_ATTRIBUTION_SQL})`,
    [GRANT_ID, projectId, SYSTEM_COMMERCIAL_PROJECT_SLUG, ACTOR_ID, POLICY],
  );
  if (rows.length === 0) return null;
  const grant = mapGoal(rows[0]!);
  if (!hasExactGrantTerms(grant) || !systemCommercialDiscoveryEnabled()) return null;
  const recorded = rows.some((row) => {
    const payload = parseJson<Record<string, unknown>>(row.owner_event_payload, {});
    return payload['surface'] === POLICY && payload['systemActorId'] === ACTOR_ID &&
      payload['ownerDecision'] === OWNER_DECISION && payload['releaseAcknowledgement'] === RELEASE_ACKNOWLEDGEMENT;
  });
  return recorded ? grant : null;
}

export async function isSystemCommercialDiscoveryGrant(projectId: string, grantId: string): Promise<boolean> {
  return grantId === GRANT_ID && (await getActiveSystemCommercialDiscoveryGrant(projectId)) !== null;
}

/** Apply the released owner decision to one dedicated project and existing research-only grant mechanism. */
export async function provisionSystemCommercialDiscoveryAuthority(): Promise<{
  projectId: string; grantId: string; created: boolean;
} | null> {
  if (!systemCommercialDiscoveryEnabled()) return null;
  const projectId = SYSTEM_COMMERCIAL_PROJECT_ID;
  const db = getDb();
  return db.transaction(async () => {
    // There is no row to lock on a fresh Brain. Serialize competing bootstraps
    // before this transaction can read the fixed project, user, or grant IDs.
    if (db.dialect === 'postgres') await db.run('SELECT pg_advisory_xact_lock(?, ?)', [1771, 1781]);
    if (!systemCommercialDiscoveryEnabled()) return null;

    const recorded = await getGoal(GRANT_ID);
    if (recorded) {
      // A durable stop or invalidated grant must never be repaired by minting
      // another. An ordinary restart can replay the original live decision.
      if (!(await getActiveSystemCommercialDiscoveryGrant(projectId))) return null;
      await provisionSystemCommercialFilingLayer(projectId);
      return { projectId, grantId: GRANT_ID, created: false };
    }

    const project = await getProject(projectId);
    const bySlug = await getProjectBySlug(SYSTEM_COMMERCIAL_PROJECT_SLUG);
    if ((project && !isDedicatedProject(project)) || (bySlug && bySlug.id !== projectId)) return null;
    if (project && await getCashMode(projectId)) return null;

    const at = authorityNow();
    await db.run(
      `INSERT INTO users (id, email, display_name, kind, password_algorithm, password_verifier,
                          password_updated_at, must_change_password, is_brain_admin, disabled_at,
                          created_by_type, created_by_id, created_at, updated_at)
       VALUES (?, NULL, ?, 'SYSTEM', NULL, NULL, NULL, 0, 0, ?, 'SYSTEM', ?, ?, ?)
       ON CONFLICT (id) DO NOTHING`,
      [ACTOR_ID, PROJECT_NAME, at, POLICY, at, at],
    );
    if (!(await hasDisabledAttribution())) return null;

    if (!project) await createProject({ name: PROJECT_NAME, slug: SYSTEM_COMMERCIAL_PROJECT_SLUG }, projectId);
    await provisionSystemCommercialFilingLayer(projectId);
    const grant = await createGoal({
      projectId, ownerUserId: ACTOR_ID, createdByUserId: ACTOR_ID, name: GRANT_NAME,
      allowedWork: ['RESEARCH'], maxMissions: 0, maxFragments: 0, maxConcurrent: 1, maxProbes: 0,
      workPolicy: 'UNCAPPED', expiresAt: null,
    }, GRANT_ID);
    await recordEvent({
      projectId, entityType: 'RUSSELL_GOAL', entityId: grant.id, eventType: 'RUSSELL_AUTHORITY_GRANTED',
      payload: {
        name: GRANT_NAME, surface: POLICY, systemActorId: ACTOR_ID, ownerDecision: OWNER_DECISION,
        releaseAcknowledgement: RELEASE_ACKNOWLEDGEMENT, allowedWork: ['RESEARCH'],
        maxConcurrent: 1, maxExternalSpend: 0, expiresAt: null,
      },
    });
    return { projectId, grantId: grant.id, created: true };
  });
}
