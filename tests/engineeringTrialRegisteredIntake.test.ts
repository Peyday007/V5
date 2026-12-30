import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { admitClaim, claimFrom, dirStore, main, registeredPilotCheckpoint, takeLease, unfinished, writeCheckpoint } from '../scripts/engineering-trial.ts';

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

it('captures the registered continuation with the finish hook fingerprint and cannot rewrite its receipt', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'registered-finish-'));
  try {
    vi.stubEnv('ENGINEERING_TRIAL_STORE', temp);
    vi.stubEnv('ENGINEERING_TRIAL_OFFLINE', '1');
    vi.stubEnv('ENGINEERING_TRIAL_CHECKPOINTS', '1');
    vi.stubEnv('ENGINEERING_TRIAL_PRIVATE_REPO', undefined);
    vi.stubEnv('ENGINEERING_TRIAL_PRIVATE_REPO_ID', undefined);
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', undefined);
    vi.stubEnv('CODEX_THREAD_ID', 'worker');
    const store = dirStore(temp);
    expect(registeredPilotCheckpoint(store, process.cwd(), 'first', at, forgeAtHead())).toBe(true);
    const time = '2026-12-29T23:00:00.000Z';
    const lease = takeLease(store, 'first', 'worker', Date.parse(time), time, undefined, 'first-checkpoint')!;
    const { owner, requirements, id: claimId } = lease.checkpoint!;
    const rows = [{ id: requirements[0]!.id, status: 'done', detail: 'fixture' }];
    const input = { sessionId: 'worker', owner, requirements, git, continuation: { origin: 'first', claimId },
      lastCheck: { word: 'DONE', rows } };
    const file = path.join(temp, 'ledger.json');
    const capture = (payload: unknown, returned?: string, timeAt = '2026-12-29T23:01:00.000Z') => {
      fs.writeFileSync(file, JSON.stringify(payload));
      // Same 16-character fingerprint as captureClaim in finish-job.mjs.
      const fp = createHash('sha256').update(JSON.stringify(['DONE', rows.map(r => [r.id, r.status]),
        ...(returned ? [returned] : [])])).digest('hex').slice(0, 16);
      return main(['capture', '--ledger', file, '--fp', fp], temp, () => timeAt);
    };
    expect(capture(input, 'forged').code).toBe(1);
    expect(capture({ ...input, sessionId: 'first' }).code).toBe(1);
    expect(capture({ ...input, continuation: { origin: 'first', claimId: 'other' } }).code).toBe(1);
    expect(capture({ ...input, owner: [{ ...owner[0], text: 'changed' }] }).code).toBe(1);
    expect(capture(input, undefined, '2026-12-30T05:00:00.000Z').code).toBe(1);
    expect(capture({ ...input, requirements: [{ ...requirements[0], id: 'wrong' }] }).code).toBe(1);
    expect(store.list('claims')).toEqual([]);
    expect(capture(input).code).toBe(0);
    const [id] = store.list('claims');
    const key = 'claims/' + id + '/claim.json';
    const saved = store.get(key)!;
    expect(JSON.parse(saved)).toMatchObject({ sessionId: 'worker', continuation: input.continuation,
      sourceRecord: lease.checkpoint!.sourceRecord, owner, requirements });
    const receipt = store.get('continuations/first.json');
    const readings = 'claims/' + id + '/readings.json';
    store.put(readings, '[{"id":"T1"}]', 'earlier observation');
    const later = '2026-12-29T23:04:00.000Z';
    expect(capture(input, undefined, later).code).toBe(0);
    expect(capture({ ...input, git: { ...git, head: 'b'.repeat(40) } }).code).toBe(1);
    const corrected = { ...input, trial: { returned: { claimId: id } } };
    expect(capture(corrected, id, later).code).toBe(1);
    expect(store.get('continuations/first.json')).toBe(receipt);
    expect(store.list('claims')).toEqual([id]);
    const verdictKey = 'claims/' + id + '/verdict.json';
    const returned = { claimId: id, word: 'REJECT', judgeSession: 'judge', at: '2026-12-29T23:02:00.000Z' };
    for (const invalid of [{ judgeSession: 'worker' }, { judgeSession: 'first' }, { word: 'ACCEPT' },
      { at: undefined }, { at: time }, { at: '2026-12-29T23:05:00.000Z' }]) {
      store.put(verdictKey, JSON.stringify({ ...returned, ...invalid }), 'invalid return fixture');
      expect(capture(corrected, id, later).code).toBe(1);
    }
    store.put(verdictKey, JSON.stringify(returned), 'independent return fixture');
    expect(capture(corrected, id, later).code).toBe(0);
    expect(store.list('claims')).toHaveLength(2);
    expect(capture(input).code).toBe(1);
    const second = store.list('claims').find(c => c !== id)!;
    store.put('claims/' + second + '/verdict.json', JSON.stringify({ ...returned, claimId: second,
      at: '2026-12-29T23:05:00.000Z', word: 'INSUFFICIENT_EVIDENCE' }), 'second return');
    const takeover = '2026-12-30T01:06:00.000Z';
    const u = unfinished(store, Date.parse(takeover))[0]!;
    expect(u.claimId).toBe(second);
    expect(takeLease(store, u.origin, 'next', Date.parse(takeover), takeover, u.leaseEndedBy, undefined, u.recordVersion)?.origin).toBe('first');
    vi.stubEnv('CODEX_THREAD_ID', 'next');
    const fresh = { ...input, sessionId: 'next', trial: { returned: { claimId: second } } };
    expect(capture(fresh, second, takeover).code).toBe(1);
    const resumed = { ...fresh, continuation: { origin: 'first', claimId: second } };
    expect(capture(resumed, second, takeover).code).toBe(0);
    expect(capture(resumed, second, takeover).code).toBe(0);
    expect(store.list('claims')).toHaveLength(3);
    expect(store.get(key)).toBe(saved);
    expect(store.get(readings)).toBe('[{"id":"T1"}]');
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
