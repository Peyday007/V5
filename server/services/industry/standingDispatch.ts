import type { IndustryRound, RussellCandidate } from '../../domain/types.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../../domain/systemCommercialScope.ts';
import { industryRoundForCandidate } from '../../repos/industry.ts';
import { authorityNow, getReservation } from '../../repos/russellAuthority.ts';
import { getCandidate } from '../../repos/russellCandidates.ts';
import { getMission } from '../../repos/russellMissions.ts';
import { getActiveSystemCommercialDiscoveryGrant } from './systemCommercialAuthority.ts';

export const SYSTEM_COMMERCIAL_AUTHORITY_REFUSAL = 'live system authority for standing commercial discovery';

/** The standing kernel records this candidate and round together when it opens work. */
export function systemCommercialRoundEnvelope(candidate: RussellCandidate, round: IndustryRound | null) {
  if (!round || round.candidateId !== candidate.id || round.projectId !== candidate.projectId ||
      round.state !== 'OPEN' || round.cashModeId !== null || candidate.visibility !== 'SHARED' ||
      candidate.state === 'MERGED' || candidate.conversationId !== null || candidate.sourceMessageId !== null ||
      candidate.followOnOfMissionId !== null || candidate.overrideUserId !== null) return null;

  if (round.purpose === 'SCAN') return 'RUSSELL_CASH_DISCOVERY_V1';
  if (round.purpose === 'BOOTSTRAP' || round.purpose === 'MAP') return 'RUSSELL_INDUSTRY_MAP_V1';
  return null;
}

/** A newly created worker packet must bind to its prepared standing mission. */
export async function admitsSystemCommercialPacket(input: {
  projectId: string;
  layerId: string;
  missionId?: string;
  envelopeId?: string;
  authorizedBy?: string;
  assignment: string;
  title: string;
}): Promise<boolean> {
  if (input.projectId !== SYSTEM_COMMERCIAL_PROJECT_ID || !input.missionId || !input.envelopeId || !input.authorizedBy) return false;
  const mission = await getMission(input.missionId);
  if (!mission?.candidateId || !mission.reservationId || mission.projectId !== input.projectId || mission.layerId !== input.layerId ||
      mission.orchestrationId !== null || mission.conversationId !== null || mission.probeId !== null || mission.visibility !== 'SHARED' ||
      (mission.state !== 'PLANNED' && mission.state !== 'LAUNCHING')) return false;

  const grant = await getActiveSystemCommercialDiscoveryGrant(input.projectId);
  if (!grant || mission.goalId !== grant.id || grant.createdByUserId !== input.authorizedBy) return false;
  const reservation = await getReservation(mission.reservationId);
  if (!reservation || reservation.goalId !== grant.id || reservation.kind !== 'MISSION' || reservation.state !== 'HELD' ||
      reservation.idempotencyKey !== mission.idempotencyKey || reservation.expiresAt <= authorityNow()) return false;

  const candidate = await getCandidate(mission.candidateId);
  if (!candidate || candidate.projectId !== mission.projectId || candidate.state !== 'QUEUED') return false;
  const round = await industryRoundForCandidate(candidate.id);
  if (systemCommercialRoundEnvelope(candidate, round) !== input.envelopeId) return false;
  const spec = candidate.judgment['missionSpec'];
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
  const recorded = spec as Record<string, unknown>;
  return recorded['projectId'] === input.projectId && recorded['layerId'] === input.layerId &&
    recorded['envelopeId'] === input.envelopeId && recorded['authorizedBy'] === input.authorizedBy &&
    recorded['title'] === input.title && recorded['assignment'] === input.assignment &&
    recorded['objective'] === mission.objective && recorded['whyNow'] === mission.whyNow;
}
