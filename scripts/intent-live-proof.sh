#!/bin/sh
# The production evidence for the instruction-fidelity control plane (§128): reads the log of an Admin workflow run that
# executed `intent show` or `intent demonstrate` against production, and fails unless that run succeeded and printed
# every expected line. Usage: sh scripts/intent-live-proof.sh <run id> <pattern> [<pattern> …]
set -eu
run="$1"; shift
repo="${GITHUB_REPOSITORY:-Peyday007/V5}"
conclusion=$(gh api "repos/$repo/actions/runs/$run" --jq .conclusion)
[ "$conclusion" = "success" ] || { echo "run $run concluded $conclusion"; exit 1; }
log=$(mktemp)
trap 'rm -f "$log"' EXIT
# The run's own output, as GitHub stored it (the job log), read through the API.
for job in $(gh api "repos/$repo/actions/runs/$run/jobs" --jq '.jobs[].id'); do
  gh api "repos/$repo/actions/jobs/$job/logs" >> "$log" 2>/dev/null || true
done
grep -q 'ADMIN: OK' "$log" || { echo "run $run printed no ADMIN: OK"; exit 1; }
for pattern in "$@"; do
  grep -qE -- "$pattern" "$log" || { echo "run $run lacks: $pattern"; exit 1; }
done
echo "run $run: production printed every expected line"
