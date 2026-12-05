#!/bin/bash
# Automatic correction and durable continuation, on the real records: a REJECT came back as RETURNED FOR CORRECTION and a fresh session holds the lease.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"; git fetch -q origin engineering-trial-records production
git show origin/engineering-trial-records:claims/dfa88e2d-f4cf-5cf6-a723-ebf7ca8a7716-b07042a85dfd/verdict.json | grep -q '"word": "REJECT"'
L=$(git show origin/engineering-trial-records:continuations/0f65e2ad-642b-5d09-9637-e5715040e1f1.json | python3 -c 'import json,sys;l=json.load(sys.stdin)["leases"];print(len(l),l[-1]["session"],l[-1]["until"])')
echo "leases on 0f65e2ad: $L"; [ "${L%% *}" -ge 2 ]
npm run -s finish -- status 2>/dev/null | grep -q "RETURNED FOR CORRECTION" && echo "this ledger reopened with the judge's findings"
D=$(mktemp -d); git worktree add -q --detach "$D" origin/production; ln -s "$PWD/node_modules" "$D/node_modules"
(cd "$D" && npx vitest run tests/finishJob.test.ts tests/engineeringTrial.test.ts -t "continuation|correction|rejection on engineering-trial-records" 2>&1 | grep -E "Tests +[0-9]+ passed"); RC=$?
git worktree remove --force "$D"; exit $RC
