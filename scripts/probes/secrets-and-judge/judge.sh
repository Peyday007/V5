#!/bin/bash
# The judge account approves valid work (approved PRs merged) and rejects deficient work (changes requested), on real PRs.
set -euo pipefail
A=0; for p in 1606 1634 1637 1640; do
  s=$(gh api repos/Peyday007/V5/pulls/$p/reviews --jq '[.[]|select(.user.login=="tonycapecod" and .state=="APPROVED")]|length')
  m=$(gh api repos/Peyday007/V5/pulls/$p --jq .merged)
  [ "$s" -ge 1 ] && [ "$m" = true ] && A=$((A+1)); done
echo "judge-approved and merged: $A/4"; [ $A -eq 4 ]
C=$(gh api repos/Peyday007/V5/pulls/1607/reviews --jq '[.[]|select(.user.login=="tonycapecod")|.state]|join(",")')
echo "#1607 judge reviews: $C"; echo "$C" | grep -q CHANGES_REQUESTED
C2=$(gh api repos/Peyday007/V5/pulls/1642/reviews --jq '[.[]|select(.user.login=="tonycapecod")|.state]|join(",")')
echo "#1642 judge reviews: $C2"; echo "$C2" | grep -q CHANGES_REQUESTED
R=$(gh api "repos/Peyday007/V5/actions/workflows/merge-judge.yml/runs?per_page=30" --jq '[.workflow_runs[]|select(.conclusion=="success")]|length')
echo "successful merge-judge runs (last 30): $R"; [ "$R" -ge 1 ]
