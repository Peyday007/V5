/** DB-only entry point for the protected legacy Goals replacement operation. */
import { pathToFileURL } from 'node:url';
import { databaseConfig } from '../server/config.ts';
import { closeDatabase, initDatabase } from '../server/db/database.ts';
import { settleLegacyGoalsRead, type VerifiedLegacyGoalsReplacement } from '../server/repos/goalsReadAdmission.ts';

export function parseReplacementReceipt(encoded: string, servingRevision: string): VerifiedLegacyGoalsReplacement {
  if (!encoded || encoded.length > 4096 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error('Invalid encoded replacement receipt.');
  }
  const value = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as Record<string, unknown>;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !/^[a-f0-9]{40}$/.test(servingRevision) || value.deployed_revision !== servingRevision ||
      !Number.isSafeInteger(value.legacy_run) || !Number.isSafeInteger(value.deploy_run) ||
      !Number.isSafeInteger(value.legacy_attempt) || !Number.isSafeInteger(value.deploy_attempt) ||
      typeof value.legacy_revision !== 'string' || typeof value.machine !== 'string' ||
      typeof value.launch_at !== 'string' || typeof value.replacement_at !== 'string') {
    throw new Error('Replacement receipt does not describe the serving revision.');
  }
  return {
    legacyRun: String(value.legacy_run),
    legacyAttempt: Number(value.legacy_attempt),
    legacyRevision: value.legacy_revision,
    machine: value.machine,
    launchedAt: value.launch_at,
    replacedAt: value.replacement_at,
    deployRun: String(value.deploy_run),
    deployAttempt: Number(value.deploy_attempt),
    deployedRevision: servingRevision,
  };
}

async function main(): Promise<void> {
  const receipt = parseReplacementReceipt(process.argv[2] ?? '', process.env.BRAIN_REVISION ?? '');
  if (databaseConfig().provider !== 'postgres') throw new Error('Legacy settlement requires shared Postgres.');
  await initDatabase();
  try {
    if (!await settleLegacyGoalsRead(receipt)) throw new Error('Legacy settlement was not applied.');
    console.log('GOALS LEGACY REPLACEMENT: SETTLED');
  } finally {
    await closeDatabase();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch(() => {
    console.error('GOALS LEGACY REPLACEMENT: UNPROVEN');
    process.exitCode = 1;
  });
}
