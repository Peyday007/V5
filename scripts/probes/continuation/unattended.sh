#!/usr/bin/env bash
# Unattended continuation, read from the forge: fresh scheduled sessions leased unfinished assignments, did work that
# reached production, and their claims were judged by a separate carrier session.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
git fetch -q origin engineering-trial-records production
R=origin/engineering-trial-records
O=63517c4b-9a53-5f8f-81b9-796124d16858
# 1. leases on 63517c4b by sessions other than its origin (af87acc1 at 03:15Z among them)
git show $R:continuations/$O.json | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8"));const s=new Set(d.leases.map(l=>l.session).filter(x=>x!==d.origin));if(s.size<2||!s.has("af87acc1-153d-5773-b76a-6b35dd8cbf07"))process.exit(1);console.log("leases by",[...s].join(","))'
# 2. the work af87acc1 did under its lease reached production: #1628 merged, carrying the assignment-aware collector
test "$(gh api repos/Peyday007/V5/pulls/1628 --jq .merged)" = true
git show origin/production:server/domain/engineeringCycle.ts | grep -q 'const assignmentOf = (c: TrialRecordSummary) => c.assignment ?? c.sessionId;'
# ...and a Deploy containing that merge succeeded
dep=""
for s in $(gh api "repos/Peyday007/V5/actions/workflows/deploy.yml/runs?branch=production&status=success&per_page=20" --jq '.workflow_runs[].head_sha'); do
  if git merge-base --is-ancestor 2fd4315843358daea0f6b9335dc528c1ef2110d3 "$s" 2>/dev/null; then dep=$s; break; fi
done
test -n "$dep"; echo "deployed in $dep"
# 3. on 0f65e2ad two successive fresh sessions continued; their claims were judged by a different, carrier session
for c in dfa88e2d-f4cf-5cf6-a723-ebf7ca8a7716-b07042a85dfd 95b70ec7-9271-554f-b83e-a557f6de0909-53e7cf2e90e1; do
  cs=$(git show $R:claims/$c/claim.json | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0,"utf8")).sessionId)')
  js=$(git show $R:claims/$c/verdict.json | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0,"utf8")).judgeSession)')
  test -n "$js" && test "$js" != "$cs" && test "$js" != 0f65e2ad-642b-5d09-9637-e5715040e1f1
  git show $R:continuations/0f65e2ad-642b-5d09-9637-e5715040e1f1.json | grep -q "$cs"
  echo "$c judged by $js"
done
