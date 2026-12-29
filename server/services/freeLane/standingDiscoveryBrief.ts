type EvidenceLane = { id: string; description: string; necessity?: unknown };

const PACKET_LIMIT = 4000;
const OMITTED = '\n[additional context omitted due to limit]\n';

/** The standing worker must distinguish gate-required from conditional evidence.
 * Retain the original lane id/description; no new lane or qualification rule. */
export function standingDiscoveryBrief(question: string, packetText: string, requiredEvidence: readonly EvidenceLane[]) {
  const lanes = requiredEvidence.map(({ id, description, necessity }) => ({
    id, description,
    ...(necessity === 'REQUIRED' || necessity === 'CONDITIONAL' ? { necessity } : {}),
  }));
  const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();
  let packet = packetText.trim();
  if (normalize(packet) === normalize(question)) packet = '';
  else if (question.trim() && packet.includes(question)) {
    // Strip only the exact duplicate question, never discard the rest of the
    // packet just because it contains the first 400 question characters.
    packet = packet.replace(question, '').trim();
  }
  if (packet.length > PACKET_LIMIT) {
    const tail = 1500;
    packet = packet.slice(0, PACKET_LIMIT - tail - OMITTED.length) + OMITTED + packet.slice(-tail);
  }
  return { lanes, packet: packet || null };
}

/** Applies only when the existing contract explicitly declares a required lane.
 * Keep conditional findings, but never imply they satisfy the required lane. */
export function standingLaneInstruction(lanes: readonly EvidenceLane[]): string {
  const required = lanes.filter((lane) => lane.necessity === 'REQUIRED').map((lane) => lane.id);
  if (required.length === 0) return '';
  return `REQUIRED evidence lanes: ${required.join(', ')}. Address these lanes' stated facts first, including any prior gaps in the brief. ` +
    'Keep conditional findings separate; relevant economics, closed or absent demand, or other optional evidence must not be substituted for an unmet required lane. ' +
    'Never invent a source or relabel evidence to fill a gap. Preserve supported conditional findings and leave an unestablished required fact unresolved. ';
}
