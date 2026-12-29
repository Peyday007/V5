import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { dirStore, registeredPilotCheckpoint } from '../scripts/engineering-trial.ts';

const head = 'a'.repeat(40);
const at = '2026-12-29T16:55:00.000Z';

function forgeAtHead(options: { stale?: boolean; modified?: boolean } = {}) {
  let reads = 0;
  return ([command]: string[]) => {
    const file = command!.match(/contents\/(.+)\?ref=/)?.[1];
    const json = file ? {
      type: 'file', encoding: 'base64',
      content: options.modified ? Buffer.from('changed').toString('base64') : fs.readFileSync(file).toString('base64'),
    } : { object: { sha: ++reads > 1 && options.stale ? 'b'.repeat(40) : head } };
    return { ok: true, json, out: '' };
  };
}

it('admits the fixed private pilot once and binds it to an actual origin and verified source', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'registered-intake-'));
  try {
    const store = dirStore(temp);
    expect(registeredPilotCheckpoint(store, process.cwd(), 'first', at, forgeAtHead({ stale: true }))).toBe(false);
    expect(registeredPilotCheckpoint(store, process.cwd(), 'first', at, forgeAtHead({ modified: true }))).toBe(false);
    expect(store.list('continuations')).toEqual([]);
    expect(registeredPilotCheckpoint(store, process.cwd(), 'first', at, forgeAtHead())).toBe(true);
    expect(registeredPilotCheckpoint(store, process.cwd(), 'second', at, forgeAtHead())).toBe(false);
    expect(store.list('continuations')).toEqual(['first.json']);
    const admitted = JSON.parse(store.get('continuations/first.json')!);
    expect(admitted.leases[0].session).toBe('first');
    expect(admitted.checkpoint.sourceRecord).toMatchObject({
      kind: 'registered-owner-intent', actor: 'owner', version: 1, pilot: 2024, canonicalHead: head,
    });
    expect(admitted.checkpoint.requirements).toHaveLength(1);
    expect(admitted.checkpoint.requirements[0].id).toBe('2024-INT-COORDINATOR-v1-section-8');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
