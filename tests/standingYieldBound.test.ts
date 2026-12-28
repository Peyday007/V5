import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { standingYield, type ReadChildren } from '../scripts/goals.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';

describe('standing yield bounded child (no database or provider)', () => {
  async function run(mode: string, ms = 1000, defer = false) {
    const dir = mkdtempSync(join(tmpdir(), 'standing-yield-bound-'));
    try {
      const script = join(dir, 'child.cjs');
      const marker = join(dir, 'marker');
      writeFileSync(script, [
        'const fs = require("node:fs");',
        'fs.writeFileSync(process.env.MARKER, JSON.stringify({args:process.argv.slice(2), child:process.env.BRAIN_STANDING_YIELD_CHILD, heap:process.execArgv[0]}));',
        'const mode=process.env.MODE;',
        'if (mode === "hang") setInterval(()=>{},100);',
        'else if (mode === "missing") { console.log("GB2_SCAN null"); }',
        'else { console.log("GB2_SCAN null"); console.log("GOALS: OK"); if (mode === "dup") console.log("GOALS: OK"); if (mode === "nonzero") process.exitCode=1; }',
      ].join('\n'));
      let out = ''; let sacrificed = false;
      const io: ReadChildren = {
        script, execArgv: [], env: { ...process.env, MODE: mode, MARKER: marker }, heapMb: 128,
        write: (text) => { out += text; },
        memoryGuard: { availableMb: () => defer ? 0 : 4096, headroomMb: 300, waitMs: 0,
          sacrifice: () => { sacrificed = true; } },
      };
      const ok = await standingYield(io, ms);
      return { ok, out, sacrificed, marker: existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')) : null };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('uses one capped child for the existing exact inventory read and returns clean stdout', async () => {
    const result = await run('ok');
    expect(result.ok).toBe(true);
    expect(result.marker).toEqual({ args: ['inventory', 'standing-yield', '--project', SYSTEM_COMMERCIAL_PROJECT_ID], child: '1', heap: '--max-old-space-size=128' });
    expect(result.sacrificed).toBe(true);
    expect(result.out).toBe('GB2_SCAN null\nGOALS: OK\n');
  });

  it.each(['missing', 'dup', 'nonzero'])('never emits a positive receipt for an unclean child (%s)', async (mode) => {
    const result = await run(mode);
    expect(result.ok).toBe(false);
    expect(result.out).not.toContain('GOALS: OK');
    expect(result.out).toContain('GOALS: FAILED');
  });

  it('defers before spawn when memory guard refuses', async () => {
    const result = await run('ok', 1000, true);
    expect(result.ok).toBe(false);
    expect(result.marker).toBeNull();
    expect(result.sacrificed).toBe(false);
    expect(result.out).toContain('deferred');
  });

  it('kills an unresponsive child at its read bound', async () => {
    const result = await run('hang', 200);
    expect(result.ok).toBe(false);
    expect(result.out).toContain('was stopped');
    expect(result.out).not.toContain('GOALS: OK');
  });
});
