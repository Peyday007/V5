import { expect, it } from 'vitest';
import { inventoryLines } from '../scripts/goalsCli.ts';
import { getDb } from '../server/db/database.ts';
import { recordCashEvent } from '../server/repos/cashMode.ts';
import { createOpportunity } from '../server/repos/cashPortfolio.ts';
import { createUser } from '../server/repos/identity.ts';
import { freshProject } from './helpers.ts';

it('attributes an opening to its filing event and leaves undetermined authors unrecorded', async () => {
  const { project } = await freshProject();
  const owner = await createUser({ email: 'inventory-owner@example.test', displayName: 'Owner', password: 'an inventory password' });
  const projectId = project.id;
  const opening = (title: string) => createOpportunity({
    projectId, title, cashModeId: null, ownerUserId: owner.id, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
  });
  const filed = await opening('Manually filed commercial finding');
  const edited = await opening('Finding with no recorded filing actor');
  const tied = await opening('Finding with receipts in the same millisecond');
  const filing = await recordCashEvent({
    projectId, opportunityId: filed.id, kind: 'CASH_OPPORTUNITY_CAPTURED', actorRef: `person:${owner.id}`, summary: 'Owner filed the finding.',
  });
  // Keep the filing behind a complete page of later updates.
  const updateTime = new Date().toISOString();
  const earlier = new Date(Date.parse(updateTime) - 1_000).toISOString();
  await getDb().run('UPDATE cash_events SET created_at = ? WHERE id = ?', [earlier, filing.id]);
  await getDb().run(
    `WITH RECURSIVE sequence(n) AS (
       SELECT 1 UNION ALL SELECT n + 1 FROM sequence WHERE n < 500
     )
     INSERT INTO cash_events (id, project_id, opportunity_id, kind, actor_ref, summary, detail, created_at)
     SELECT 'cse_fixture_' || CAST(n AS TEXT), ?, ?, 'CASH_OPPORTUNITY_READY', 'BRAIN', 'Later update', '{}', ?
       FROM sequence`,
    [projectId, filed.id, updateTime],
  );
  await recordCashEvent({
    projectId, opportunityId: edited.id, kind: 'CASH_OPPORTUNITY_DECLINED', actorRef: `person:${owner.id}`, summary: 'Later review.',
  });
  await getDb().run(
    `INSERT INTO cash_events (id, project_id, opportunity_id, kind, actor_ref, summary, detail, created_at)
     VALUES ('cse_z_first', ?, ?, 'CASH_OPPORTUNITY_CAPTURED', ?, 'First receipt', '{}', ?),
            ('cse_a_second', ?, ?, 'CASH_OPPORTUNITY_HARVESTED', 'BRAIN', 'Second receipt', '{}', ?)`,
    [projectId, tied.id, `person:${owner.id}`, updateTime, projectId, tied.id, updateTime],
  );

  const x10 = (await inventoryLines()).find((line) => line.startsWith('X10 '));
  expect(x10).toBe('X10 actors: 2 opening(s) created by a non-BRAIN actor, 0 by BRAIN, 1 with no recorded filing actor');
});
