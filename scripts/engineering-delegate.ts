/**
 * Delegation from the engineering watch to Factory (and through it to Claude
 * Code routine sessions), inside the deployed container.
 *
 *   echo <base64 json> | sh /app/scripts/engineering-delegate.sh
 *
 * The watch (`bench/engineering/watch.ts`, on a GitHub runner) found a failing
 * benchmark case, tried it with the server-side models and failed. It hands
 * the case over here with what its engineer established: the problem in the
 * benchmark's own words, the cause and the owner paths when its engineer
 * reported them, and the evidence (watch run, attempts). This calls the same
 * `commission` the operator's `brain_operator_commission` tool calls (§109),
 * under the owner's standing improvement order: Brain's rules decide whether
 * that is ENGINEERING (cause established, owner paths named, recurred) or
 * something else, and the same defect reaches the same campaign again. Nothing
 * here approves, merges or deploys.
 *
 * With `--status`, the handoff is instead a coordination.status/v1 event posted to the coordinator.
 *
 * Prints `DELEGATE-RESULT <json>` (the commission result) or `DELEGATE-REFUSED <reason>`.
 */
import { readFileSync } from 'node:fs';

interface Handoff {
  caseId: string;
  title: string;
  problem: string;
  evidence: string;
  cause: string | null;
  ownerPaths: string[];
  acceptance: string;
  attempts: number;
  runId: string;
}

export function diagnosisOf(h: Handoff) {
  return {
    goalId: null,
    deficiency: 'CAPABILITY_BELOW_TARGET',
    title: h.title.slice(0, 160),
    observed: h.problem,
    evidence: h.evidence,
    cause: h.cause && h.cause.trim().length >= 20 ? h.cause.trim() : null,
    ownerPaths: h.ownerPaths.slice(0, 8),
    recurrence: Math.max(2, h.attempts),
    // A survey assignment (asg-…) carries its own outcome; a watch case is a feasibility benchmark case.
    expectedBenefit: h.caseId.startsWith('asg-')
      ? `The intended outcome holds on production: ${h.acceptance}`.slice(0, 600)
      : `Feasibility benchmark case ${h.caseId} passes, so plans stop treating a hypothetical answer to a constraint as available.`,
    acceptance: h.acceptance,
    metric: null,
    blocksGoal: false,
    share: null,
    proposed: 'ENGINEERING',
    runId: `engineering-watch:${h.runId}`,
  };
}

async function main(): Promise<void> {
  const raw = readFileSync(0, 'utf8').trim();
  let h: Handoff;
  try {
    h = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as Handoff;
  } catch {
    console.log('DELEGATE-REFUSED the handoff is not base64 JSON');
    process.exit(1);
  }
  // Brain's services read the database: a terminal script boots it first, as factory.ts and operator.ts do.
  const { initDatabase, closeDatabase } = await import('../server/db/database.ts');
  await initDatabase();
  if (process.argv.includes('--status')) {
    // The watch's status into the coordinator's hourly owner report (§130), through the teams' versioned interface.
    const { postTeamStatus } = await import('../server/services/coordinator/coordinator.ts');
    const r = await postTeamStatus(h as unknown, 'engineering-watch');
    console.log(`DELEGATE-RESULT ${JSON.stringify('refused' in r ? { refused: r.refused } : { stored: r.stored, duplicate: r.duplicate })}`);
    await closeDatabase();
    process.exit(0);
  }
  const { commission } = await import('../server/services/operator/director.ts');
  const result = await commission(diagnosisOf(h));
  console.log(`DELEGATE-RESULT ${JSON.stringify(result)}`);
  await closeDatabase();
  process.exit(0);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.log(`DELEGATE-REFUSED ${(e as Error).message.slice(0, 300)}`);
    process.exit(1);
  });
}
