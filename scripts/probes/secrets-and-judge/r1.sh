#!/bin/bash
set -euo pipefail
python3 "$(dirname "$0")/wf.py"
M=$(gh api "repos/Peyday007/V5/actions/workflows/secrets-to-environment.yml/runs?per_page=20" --jq '[.workflow_runs[]|select(.conclusion=="success")]|length')
[ "$M" -ge 1 ]; echo "successful migration runs: $M"
T=$(gh api "repos/Peyday007/V5/actions/workflows/secrets-to-environment.yml/runs?per_page=20" --jq '[.workflow_runs[]|select(.conclusion=="success")][0].created_at')
N=$(gh api "repos/Peyday007/V5/actions/workflows/deploy.yml/runs?branch=production&per_page=100" --jq "[.workflow_runs[]|select(.conclusion==\"success\" and .created_at > \"$T\")]|length")
[ "$N" -ge 1 ]; echo "successful production Deploys since the migration ($T): $N"
curl -sf -m 20 https://northline-brain.fly.dev/healthz | grep -qx ok; echo "production healthz ok"
