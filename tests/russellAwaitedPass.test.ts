import { expect, it } from 'vitest';
import { processReadings } from '../server/services/infra/incidents.ts';
import { observeRussellTick, russellTickReading } from '../server/services/planning/planningMeter.ts';
import { runPass } from '../server/services/russell/loop.ts';

function signal() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  return { waiting, release };
}

it('carries the claimed tick’s awaited pass without letting late nested work clobber its successor', async () => {
  const report = { passFailures: [] };
  const finish = observeRussellTick(report, 41);
  const nestedEntered = signal();
  const releaseNested = signal();
  const nestedDone = signal();
  const releaseNext = signal();
  try {
    const outer = runPass(report, 'outer', async () => {
      await runPass(report, 'nested', async () => {
        nestedEntered.release();
        await releaseNested.waiting;
        await runPass(report, 'late-nested', async () => {
          expect(russellTickReading()).toMatchObject({ generation: 41, awaiting: { pass: 'next' } });
        });
      });
      nestedDone.release();
    }, 30);
    await nestedEntered.waiting;
    const heartbeat = JSON.parse(JSON.stringify(processReadings())) as { goalPlanning: unknown };
    expect(heartbeat.goalPlanning).toMatchObject({
      russell: {
        generation: 41,
        awaiting: { pass: 'nested', startedAt: expect.any(String), elapsedMs: expect.any(Number) },
      },
    });
    expect(await outer).toBe(false);
    expect(russellTickReading()).toEqual({ generation: 41, awaiting: null });

    const next = runPass(report, 'next', () => releaseNext.waiting);
    releaseNested.release();
    await nestedDone.waiting;
    expect(report.passFailures).toHaveLength(1);
    expect(russellTickReading()).toMatchObject({ generation: 41, awaiting: { pass: 'next' } });

    // Detached planner work uses a different report and cannot claim the label.
    await runPass({ passFailures: [] }, 'detached', async () => {
      expect(russellTickReading()).toMatchObject({ generation: 41, awaiting: { pass: 'next' } });
    });
    releaseNext.release();
    expect(await next).toBe(true);
  } finally {
    releaseNested.release();
    releaseNext.release();
    finish();
  }
  expect(russellTickReading()).toBeNull();
});
