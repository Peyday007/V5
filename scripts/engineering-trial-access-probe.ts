/**
 * Verify private-store access before admitting a real assignment. Generate one UUID v4.
 * In order, run carrier, continuation, judge, and adjudicator phases using the
 * intended authenticated runner for each role and the same repository ID and UUID.
 * The original carrier runs verify after seeing each actor's successful write.
 * Match those pushes to the expected forge identities through the private repository
 * audit trail. Session hashes check distinct sessions, not credential ownership.
 * These fixed synthetic markers are outside every claim and continuation namespace.
 */
import { createHash } from 'node:crypto';
import { storeFor, type Store } from './engineering-trial.ts';
import { verifyPrivateTrialDestination } from './engineering-trial-destination.mjs';

const roles = ['carrier', 'continuation', 'judge', 'adjudicator'] as const;
type Role = typeof roles[number];
type Phase = Role | 'verify';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function probeAccess(store: Store, phase: Phase, nonce: string, session: string): void {
  if (!uuid.test(nonce)) throw new Error('a fresh random UUID v4 is required');
  if (!session) throw new Error('a runtime session identity is required');

  const sessionHash = createHash('sha256').update(session).digest('hex');
  const marker = (role: Role) => `synthetic-access-probes/${nonce}/${role}.json`;
  const observed = (raw: string | null, role: Role) => {
    if (raw === null) throw new Error(`missing ${role} access marker`);
    const record = JSON.parse(raw);
    if (record?.role !== role || !/^[0-9a-f]{64}$/.test(record?.sessionHash ?? '')) {
      throw new Error(`invalid ${role} access marker`);
    }
    return String(record.sessionHash);
  };

  if (phase === 'verify') {
    const identities = roles.map((role) => observed(store.get(marker(role)), role));
    if (new Set(identities).size !== roles.length || identities[0] !== sessionHash) {
      throw new Error('all actors must be distinct and the original carrier must verify the receipt');
    }
    return;
  }

  const index = roles.indexOf(phase);
  if (index < 0) throw new Error('unknown access probe phase');
  store.transaction(`engineering trial: synthetic ${phase} access probe ${nonce}`, (get) => {
    const previous = roles.slice(0, index).map((role) => observed(get(marker(role)), role));
    if (previous.includes(sessionHash) || new Set(previous).size !== previous.length) {
      throw new Error('each access probe phase requires a distinct runtime session');
    }
    const path = marker(phase);
    const existing = get(path);
    if (existing !== null) {
      if (observed(existing, phase) !== sessionHash) throw new Error('access probe phase already recorded');
      return null;
    }
    return { [path]: `${JSON.stringify({ role: phase, sessionHash })}\n` };
  });
  // Verify the resulting marker, including an idempotent retry.
  if (observed(store.get(marker(phase)), phase) !== sessionHash) throw new Error('could not confirm the access marker');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const [phase, nonce, ...extra] = process.argv.slice(2);
    if (!phase || !nonce || extra.length || (phase !== 'verify' && !roles.includes(phase as Role))) {
      throw new Error('usage: tsx scripts/engineering-trial-access-probe.ts carrier|continuation|judge|adjudicator|verify UUID');
    }
    const session = process.env['CLAUDE_CODE_SESSION_ID'] ?? process.env['CODEX_THREAD_ID'] ?? '';
    const root = process.cwd();
    const destination = verifyPrivateTrialDestination(root);
    if (!destination) throw new Error('no verified private trial destination configured');
    probeAccess(storeFor(root, true, destination), phase as Phase, nonce, session);
    console.log(JSON.stringify({
      kind: 'SYNTHETIC_PRIVATE_TRIAL_ACCESS',
      repository: destination.repo,
      repositoryId: destination.id,
      phase,
      probe: nonce,
    }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'private access probe failed');
    process.exitCode = 1;
  }
}
