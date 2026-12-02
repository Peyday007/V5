/**
 * Admin `routines trace` (research-system release 04, F-10) on production refused its own query: the dispatcher's
 * predicates name `state` unqualified, and beside bin_dispatch (which has its own `state`) the column is ambiguous.
 * The trace must run over a database that holds dispatchable bins, on both backends.
 */
import { describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { traceExecutableBins } from '../server/services/engineering/watchdog.ts';

describe('routines trace reads the dispatcher predicate without an ambiguous column', () => {
  it('runs and returns its groups', async () => {
    await freshProject();
    const t = await traceExecutableBins();
    expect(t.total).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(t.byDispatch)).toBe(true);
    expect(t.pinned).toBeGreaterThanOrEqual(0);
  });
});
