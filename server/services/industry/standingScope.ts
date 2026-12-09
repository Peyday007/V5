import { listEventsByEntity } from '../../repos/events.ts';
import { getCashMode } from '../../repos/cashMode.ts';
import { countLiveNodes } from '../../repos/industry.ts';
import { listWorkstreams } from '../../repos/register.ts';
import type { CashMode } from '../../domain/types.ts';
import { isSystemCommercialDiscoveryGrant, isSystemCommercialDiscoveryProject } from './systemCommercialAuthority.ts';

/** The explicit opt-in on the existing project Authority grant form. */
export const STANDING_COMMERCIAL_DISCOVERY = 'Standing commercial discovery';

type GrantRef = { id: string; name: string };

export async function standingCommercialScope(
  projectId: string,
  history: readonly GrantRef[],
  current: GrantRef | null,
): Promise<{ authorized: boolean; required: boolean }> {
  if (await isSystemCommercialDiscoveryProject(projectId)) {
    return {
      authorized: current !== null && await isSystemCommercialDiscoveryGrant(projectId, current.id),
      required: true,
    };
  }
  // The form writes the opt-in only after checking the human's project admin
  // entitlement. A historic or programmatically named grant cannot opt in.
  let required = false;
  let authorized = false;
  for (const grant of history) {
    if (grant.name !== STANDING_COMMERCIAL_DISCOVERY) continue;
    const events = await listEventsByEntity('RUSSELL_GOAL', grant.id);
    const optIn = events.find((event) =>
      event.projectId === projectId &&
      event.eventType === 'RUSSELL_AUTHORITY_GRANTED' &&
      event.payload['surface'] === 'RUSSELL' &&
      event.payload['name'] === STANDING_COMMERCIAL_DISCOVERY &&
      typeof event.payload['grantedByUserId'] === 'string' &&
      event.payload['standingCommercialDiscovery'] === true,
    );
    if (!optIn) continue;
    if (optIn.payload['neutralCommercialProject'] === true) required = true;
    if (current?.id === grant.id) authorized = true;
    if (required && authorized) break;
  }
  return { authorized, required };
}

/** An existing economic context where the original standing grant remains sufficient. */
export async function hasEconomicContext(
  projectId: string,
  knownMode?: CashMode | null,
  knownNodes?: number,
): Promise<boolean> {
  if (knownMode === undefined ? await getCashMode(projectId) : knownMode) return true;
  if ((knownNodes ?? await countLiveNodes(projectId)) > 0) return true;
  const goals = await listWorkstreams({ projectIds: [projectId] });
  return goals.some((goal) =>
    goal.projectId === projectId && !goal.archivedAt && !goal.cancelledAt && !goal.pausedAt && goal.target !== null,
  );
}
