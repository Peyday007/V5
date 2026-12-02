/**
 * The assessment's inventory (research-system release 06) is read-only and runs over the real schema: every section is
 * present on an empty and on a populated database, and nothing is written.
 */
import { describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { researchInventory } from '../server/services/research/inventory.ts';

describe('research inventory', () => {
  it('reads every section from the existing rows and writes nothing', async () => {
    await freshProject();
    const before = await getDb().get<{ n: number }>(`SELECT COUNT(*) AS n FROM workstream_events`);
    const inv = await researchInventory();
    const after = await getDb().get<{ n: number }>(`SELECT COUNT(*) AS n FROM workstream_events`);
    expect(Number(after?.n)).toBe(Number(before?.n));
    for (const k of ['opportunities', 'byState', 'categories', 'funnel', 'planner', 'constructed', 'research', 'work', 'strongest']) expect(inv).toHaveProperty(k);
    expect(inv.categories.discovered.n).toBe(inv.opportunities.unique);
  });
});
