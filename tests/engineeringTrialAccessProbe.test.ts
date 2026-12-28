import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { probeAccess } from '../scripts/engineering-trial-access-probe.ts';
import { gitStore } from '../scripts/engineering-trial.ts';

it('proves cross-checkout synthetic access without writing any trial claim or lease', () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'trial-private-access-'));
  const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  try {
    const bare = path.join(temp, 'fixture.git');
    git(temp, 'init', '--bare', bare);
    const roles = ['carrier', 'continuation', 'judge', 'adjudicator'] as const;
    const checkouts = Object.fromEntries(roles.map((role) => {
      const checkout = path.join(temp, role);
      git(temp, 'clone', bare, checkout);
      git(checkout, 'config', 'user.name', 'Synthetic fixture');
      git(checkout, 'config', 'user.email', 'synthetic@invalid.example');
      return [role, checkout];
    }));
    const nonce = '4ef69ad0-51e7-43b1-9c91-dbd6eb62d883';
    const actorStore = (role: typeof roles[number]) => gitStore(checkouts[role]!);
    expect(() => probeAccess(actorStore('judge'), 'judge', nonce, 'judge-session')).toThrow(/missing carrier/);
    probeAccess(actorStore('carrier'), 'carrier', nonce, 'carrier-session');
    expect(() => probeAccess(actorStore('continuation'), 'continuation', nonce, 'carrier-session')).toThrow(/distinct runtime session/);
    expect(() => probeAccess(actorStore('carrier'), 'carrier', nonce, 'new-carrier-session')).toThrow(/already recorded/);
    for (const role of roles) probeAccess(actorStore(role), role, nonce, `${role}-session`);
    expect(() => probeAccess(actorStore('judge'), 'verify', nonce, 'judge-session')).toThrow(/original carrier/);
    const reader = actorStore('carrier');
    probeAccess(reader, 'verify', nonce, 'carrier-session');
    expect(reader.list('claims')).toEqual([]);
    expect(reader.list('continuations')).toEqual([]);
    expect(reader.list(`synthetic-access-probes/${nonce}`)).toEqual(roles.map((role) => `${role}.json`).sort());
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
});
