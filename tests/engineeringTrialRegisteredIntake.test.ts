import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { admitClaim, claimFrom, dirStore, registeredPilotCheckpoint, writeCheckpoint } from '../scripts/engineering-trial.ts';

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

const git = { repo: 'o/r', branch: 'work', head, canonical: 'production', canonicalHead: head };
const owner = [{ at, text: 'Fixture owner request' }];
const ledger = {
  sessionId: 'fixture',
  lastCheck: { word: 'DONE', rows: [] },
  requirements: [{ id: 'R1', text: 'Fixture requirement', source: 'owner fixture' }],
};
const sourceRecord = { kind: 'registered-owner-intent', pilot: 2024 };

it('preserves registered checkpoint authority across claim and checkpoint writes', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'registered-claim-'));
  try {
    const store = dirStore(temp);
    expect(writeCheckpoint(store, ledger, owner, git, at)).toBe(true);
    const key = 'continuations/fixture.json';
    const record = JSON.parse(store.get(key)!);
    record.checkpoint.sourceRecord = sourceRecord;
    store.put(key, JSON.stringify(record), 'registered fixture');

    const changed = {
      ...ledger, requirements: [{ ...ledger.requirements[0]!, text: 'Substituted requirement' }],
    };
    const claim = claimFrom(ledger, owner, git, at);
    expect(admitClaim(store, claimFrom(changed, owner, git, at), [], null, () => at, true)).toBeNull();
    expect(admitClaim(store, claim, [], 'prior-claim', () => at, true)).toBeNull();
    expect(writeCheckpoint(store, changed, owner, git, at)).toBe(false);
    expect(JSON.parse(store.get(key)!)).toEqual(record);
    expect(store.list('claims')).toEqual([]);
    expect(admitClaim(store, claim, [], null, () => at, true)).toMatchObject({ sourceRecord });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

it('continues to update and admit native checkpoints without registered provenance', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'native-claim-'));
  try {
    const store = dirStore(temp);
    expect(writeCheckpoint(store, ledger, owner, git, at)).toBe(true);
    const revised = {
      ...ledger, requirements: [{ ...ledger.requirements[0]!, text: 'Revised native requirement' }],
    };
    expect(writeCheckpoint(store, revised, owner, git, at)).toBe(true);
    const claim = claimFrom(revised, owner, git, at);
    const admitted = admitClaim(store, claim, [], 'prior-claim', () => at, true);
    expect(admitted).toEqual({ ...claim, id: 'prior-claim' });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
