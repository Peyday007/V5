#!/bin/bash
# The owner-ask gate is on production's finish-job checker and its tests pass at production's code.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"; git fetch -q origin production
F=$(git show origin/production:.claude/hooks/finish-job.mjs)
for k in 'export function ownerRequestGate' 'VALIDATED' 'EXHAUSTED' 'NECESSARY' 'CONSOLIDATED' 'RETURNED FOR CORRECTION'; do grep -q "$k" <<< "$F" || { echo "missing on production: $k"; exit 1; }; done
echo "production finish-job.mjs: ownerRequestGate with VALIDATED/EXHAUSTED/NECESSARY/CONSOLIDATED, RETURNED FOR CORRECTION"
D=$(mktemp -d); git worktree add -q --detach "$D" origin/production; ln -s "$PWD/node_modules" "$D/node_modules"
(cd "$D" && npx vitest run tests/finishJob.test.ts -t "the owner is asked only when the forge shows it is necessary" 2>&1 | grep -E "Tests +[0-9]+ passed" ) ; RC=$?
git worktree remove --force "$D"; exit $RC
