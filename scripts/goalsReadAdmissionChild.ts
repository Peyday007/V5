/** DB-only process for a guarded full Goals read. Never starts a read itself. */
import { databaseConfig } from '../server/config.ts';
import { closeDatabase, initDatabase } from '../server/db/database.ts';
import { admitGoalsRead, settleClosedGoalsRead, type GoalsReadClaim, type GoalsReadIdentity } from '../server/repos/goalsReadAdmission.ts';

async function main(): Promise<void> {
  const mode = process.env.GOALS_ADMISSION_MODE;
  const request: unknown = JSON.parse(process.env.GOALS_ADMISSION_REQUEST ?? 'null');
  if (databaseConfig().provider !== 'postgres') throw new Error('Admission requires shared Postgres.');
  await initDatabase();
  let result: GoalsReadClaim | boolean | null;
  try {
    if (mode === 'admit') result = await admitGoalsRead(request as GoalsReadIdentity);
    else if (mode === 'settle') result = await settleClosedGoalsRead(request as GoalsReadClaim);
    else throw new Error('Invalid admission operation.');
  } finally {
    await closeDatabase();
  }
  console.log(`GOALS_ADMISSION_RESULT ${JSON.stringify(result)}`);
}

void main().catch(() => { process.exitCode = 1; });
