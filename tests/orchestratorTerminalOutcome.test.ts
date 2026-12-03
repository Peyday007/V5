/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:87dfb2f3321c90fe (dfx_8c3fa35c037a) — an
 * investigation that did not reproduce inside `orchestrator.ts`.
 *
 * The recorded failure: discovery rounds closing ABANDONED without a readable
 * report. A round closes ABANDONED when its mission parks at NEEDS_HUMAN
 * (`closeEndedRounds` in server/services/cash/discovery.ts). The mission's
 * packet is started by `startPacket` with provider `WORKER`, and a WORKER
 * packet's terminal state is written by the packet runner and the judge round
 * (`packetRunner.ts`, `judgeRound.ts`), not by `synthesizeAndAudit` in
 * `orchestrator.ts`. `runOrchestration` is reached only through the in-process
 * queue, and that queue is fed only by the browser research route.
 *
 * So no change to `orchestrator.ts` or `outcome.ts` can be what removes the
 * recorded failure, and none is made. This test pins the routing that finding
 * rests on: if a mission path ever starts going through `runOrchestration`,
 * the finding is stale and this fails, naming why.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (name.endsWith('.ts') || name.endsWith('.tsx')) out.push(path);
  }
  return out;
}

function callers(pattern: RegExp, except: string): string[] {
  return sources(join(ROOT, 'server'))
    .map((path) => relative(ROOT, path).replaceAll('\\', '/'))
    .filter((path) => path !== except)
    .filter((path) => pattern.test(readFileSync(join(ROOT, path), 'utf8')))
    .sort();
}

describe('where a discovery round’s research gets its terminal state', () => {
  it('reaches runOrchestration only through the in-process queue', () => {
    expect(callers(/\brunOrchestration\(/, 'server/services/research/orchestrator.ts')).toEqual([
      'server/services/research/queue.ts',
    ]);
  });

  it('feeds that queue only from the browser research route, never from a mission launcher', () => {
    expect(callers(/\benqueueResearch\(/, 'server/services/research/queue.ts')).toEqual([
      'server/routes/research.ts',
    ]);
  });

  it('starts a mission packet as a WORKER packet, which the packet runner settles', () => {
    const start = readFileSync(join(ROOT, 'server/services/research/startPacket.ts'), 'utf8');
    expect(start).toMatch(/provider: 'WORKER'/);
    const launch = readFileSync(join(ROOT, 'server/services/russell/launch.ts'), 'utf8');
    expect(launch).toMatch(/\bstartPacket\(/);
    expect(launch).not.toMatch(/\brunOrchestration\(|\benqueueResearch\(/);
  });
});
