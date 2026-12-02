/**
 * The engineering survey's read of Brain's own rows, inside the deployed container (read-only).
 *
 *   node --import tsx scripts/engineering-survey.ts
 *
 * The survey (`bench/engineering/survey.ts`, on a GitHub runner) asks each existing system
 * what it is supposed to accomplish and what stops it. Part of the answer is in rows only the
 * deployed Brain can read: the deficiencies its detectors raise, the capacity pools, the open
 * findings inventory and the engineering it commissioned. This prints them, bounded, as
 * `SURVEY-EVIDENCE <json>`. It changes nothing.
 */

export {};

async function bounded<T>(label: string, run: () => Promise<T>, ms = 150_000): Promise<T | { unreadable: string }> {
  try {
    return await Promise.race([run(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label}: no answer within ${ms} ms`)), ms))]);
  } catch (error) {
    return { unreadable: String((error as Error)?.message ?? error).slice(0, 300) };
  }
}

async function main(): Promise<void> {
  const { initDatabase, closeDatabase } = await import('../server/db/database.ts');
  await initDatabase();
  const director = await import('../server/services/operator/director.ts');
  const capacity = await bounded('capacity', async () => {
    const { utilizationWithin } = await import('../server/services/engineering/watchdog.ts');
    const reading = (await utilizationWithin()) as { pools?: unknown };
    return reading.pools ?? reading;
  });
  const inventory = await bounded('inventory', async () => {
    const { listInventory } = await import('../server/services/operator/inventory.ts');
    return (await listInventory())
      .filter((i) => !['VERIFIED_FIXED', 'NOT_A_DEFECT'].includes(i.status))
      .slice(0, 60)
      .map((i) => ({ id: i.id, status: i.status, severity: i.severity, capability: i.capability, symptom: i.symptom.slice(0, 400), owner: i.owner, linked: i.linkedCandidates.length }));
  });
  const engineering = await bounded('engineering', async () =>
    (await director.engineeringOutcomes({ includeClosed: true, limit: 30 })).map((o) => ({
      candidateId: o.candidateId,
      title: o.title,
      status: o.status,
      next: o.next,
      factory: o.factory ? { status: o.factory.status, detail: (o.factory as { detail?: string }).detail?.slice(0, 300) ?? null, prUrl: o.factory.prUrl, deployed: o.factory.deployed, verified: o.factory.verified } : null,
      decision: o.decision,
    })),
  );
  // The engineering this survey commissioned earlier, by candidate id (fast: no scan), for its follow-up.
  const ids = (process.argv[process.argv.indexOf('--candidates') + 1] ?? '').split(',').filter((x) => /^imp_[A-Za-z0-9]+$/.test(x));
  const followUp = process.argv.includes('--candidates') && ids.length
    ? await bounded('followUp', async () =>
        (await director.engineeringOutcomes({ includeClosed: true, candidateIds: ids })).map((o) => ({
          candidateId: o.candidateId,
          title: o.title,
          status: o.status,
          next: o.next,
          sentence: o.sentence,
          factory: o.factory ? { status: o.factory.status, detail: (o.factory as { detail?: string }).detail?.slice(0, 400) ?? null, prUrl: o.factory.prUrl, deployed: o.factory.deployed, verified: o.factory.verified } : null,
          decision: o.decision,
          decisionReason: o.decisionReason,
        })),
      )
    : [];
  // Why Factory work waits for a person: every parked Factory bin with its terminal reason and last refusal, so a
  // follow-up names the cause instead of "blocked" (2026-12-02: three commissioned campaigns sat behind such bins).
  const parked = await bounded('parked', async () => {
    const { listBins } = await import('../server/repos/bins.ts');
    return (await listBins({ states: ['NEEDS_HUMAN'], kindPrefix: 'FACTORY_', limit: 100 })).map((b) => ({
      id: b.id,
      kind: b.kind,
      title: b.title.slice(0, 160),
      attempts: `${b.attemptCount}/${b.maxAttempts}`,
      terminalReason: b.terminalReason?.slice(0, 500) ?? null,
      lastRefusal: b.lastRefusal?.slice(0, 300) ?? null,
      refusals: b.refusalCount,
      updatedAt: b.updatedAt,
    }));
  });
  // Last and longest: the detectors read much of the database, and a read that outlives its bound still holds a
  // connection, which starved every read after it (third survey run, pool of 1).
  const deficiencies = await bounded('deficiencies', async () =>
    (await director.readDeficiencies()).map((one) => ({
      id: director.readingId(one),
      intervention: one.intervention,
      deficiency: one.diagnosis.deficiency,
      title: one.diagnosis.title,
      observed: one.diagnosis.observed.slice(0, 700),
      evidence: one.diagnosis.evidence.slice(0, 500),
      cause: one.diagnosis.cause?.slice(0, 400) ?? null,
      ownerPaths: one.diagnosis.ownerPaths,
      blocksGoal: one.diagnosis.blocksGoal,
    })),
    400_000,
  );
  console.log(`SURVEY-EVIDENCE ${JSON.stringify({ at: new Date().toISOString(), revision: process.env['BRAIN_REVISION'] ?? null, deficiencies, capacity, inventory, engineering, followUp, parked })}`);
  await closeDatabase();
  process.exit(0);
}

main().catch((e) => {
  console.log(`SURVEY-REFUSED ${String((e as Error)?.message ?? e).slice(0, 300)}`);
  process.exit(1);
});
