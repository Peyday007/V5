#!/bin/bash
# "Verify automatic correction and durable continuation." — read from the forge only (branch engineering-trial-records),
# never from this session's ledger. Every record named below is readable by anyone with
#   gh api "repos/Peyday007/V5/contents/<path>?ref=engineering-trial-records" -H "Accept: application/vnd.github.raw"
# Then runs the correction and continuation tests at production's code, so the probe shows the mechanism as well as
# its records. Asserts, on assignment 0f65e2ad (the owner's messages of 2026-12-04):
#   correction   — the origin session claimed again after a verdict that did not accept its claim (at least once);
#   continuation — at least two sessions other than the origin held the continuation lease, each lease taken after a
#                  not-accepted verdict, and a lease holder then recorded a claim naming the assignment it continues.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"; git fetch -q origin engineering-trial-records
ORIGIN=${1:-0f65e2ad-642b-5d09-9637-e5715040e1f1}
R=origin/engineering-trial-records
python3 - "$R" "$ORIGIN" <<'PY'
import json, subprocess, sys
ref, origin = sys.argv[1], sys.argv[2]
show = lambda p: subprocess.run(['git', 'show', f'{ref}:{p}'], capture_output=True, text=True)
names = subprocess.run(['git', 'ls-tree', '--name-only', ref, 'claims/'], capture_output=True, text=True, check=True).stdout.split()
claims = []
for d in names:
    c = show(f'{d}/claim.json')
    if c.returncode: continue
    c = json.loads(c.stdout)
    if c['sessionId'] != origin and (c.get('continuation') or {}).get('origin') != origin: continue
    v = show(f'{d}/verdict.json')
    v = json.loads(v.stdout) if not v.returncode else None
    claims.append(dict(path=d, session=c['sessionId'], at=c['claimedAt'], word=c['word'],
                       cont=(c.get('continuation') or {}).get('claimId'), verdict=v and v['word'], judged=v and v['at'],
                       judge=v and v.get('judgeSession')))
claims.sort(key=lambda c: c['at'])
leases = json.loads(show(f'continuations/{origin}.json').stdout)['leases']
print(f'claims on assignment {origin} (path on engineering-trial-records: claims/<id>/{{claim,verdict}}.json):')
for c in claims:
    print(f"  {c['at']} {c['session'][:8]} {c['word']:<7} -> {c['verdict'] or 'unjudged'} {c['judged'] or ''} judge={(c['judge'] or '-')[:8]} {c['path'][7:]}")
print(f'leases (continuations/{origin}.json):')
for l in leases: print(f"  {l['at']} {l['session'][:8]} until {l['until']}")
fail = []
accepted = ('ACCEPT', 'BLOCKED_LEGITIMATE')
own = [c for c in claims if c['session'] == origin]
corrected = [b for a, b in zip(own, own[1:]) if a['verdict'] and a['verdict'] not in accepted and a['judged'] <= b['at']]
print(f'correction: {len(corrected)} re-claim(s) by the origin session after a not-accepted verdict on its previous claim')
if len(corrected) < 1: fail.append('no correction after a not-accepted verdict')
if any(c['verdict'] and not c['judge'] for c in claims): fail.append('a verdict names no judge session')
if any(c['judge'] in {origin, *[l['session'] for l in leases]} for c in claims): fail.append('a party to the assignment judged it')
holders = []
for l in leases:
    if l['session'] == origin: fail.append('the origin session holds a lease'); continue
    before = [c for c in claims if c['judged'] and c['judged'] <= l['at']]
    if not before or before[-1]['verdict'] in accepted:
        fail.append(f"lease {l['session'][:8]} at {l['at']} not preceded by a not-accepted verdict"); continue
    holders.append(l['session'])
print(f'continuation: {len(set(holders))} distinct non-origin session(s) took the lease, each after a not-accepted verdict')
if len(set(holders)) < 2: fail.append('fewer than two continuing sessions')
named = [c for c in claims if c['session'] in holders and c['cont']]
print(f'continuing claims naming the assignment: {len(named)}')
if not named: fail.append('no continuing session recorded a claim naming the assignment')
if fail: print('FAIL: ' + '; '.join(fail)); sys.exit(1)
print('automatic correction and durable continuation: shown on the forge')
PY
# The records show it happened; the mechanism that does it is checked too, at production's code: the correction loop
# (a not-accepted verdict reopens the claiming session's ledger as RETURNED FOR CORRECTION) and the continuation lease.
git fetch -q origin production
D=$(mktemp -d); git worktree add -q --detach "$D" origin/production; ln -s "$PWD/node_modules" "$D/node_modules"
set +e
(cd "$D" && npx vitest run tests/finishJob.test.ts tests/engineeringTrial.test.ts -t "continuation|correction|rejection on engineering-trial-records" 2>&1 | grep -E "Tests +[0-9]+ passed" | grep -vq failed) && echo "mechanism tests at production's code: passed"; RC=$?
git worktree remove --force "$D"; exit $RC
