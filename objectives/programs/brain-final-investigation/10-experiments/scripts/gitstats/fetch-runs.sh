#!/usr/bin/env bash
# Fetch every run of the named workflow files via REST, one page (100) at a time.
# Usage: fetch-runs.sh OUTDIR deploy.yml postgres-suite.yml ...
# Writes OUTDIR/runs-<file>.json (a JSON array of compact run objects).
set -euo pipefail
out=$1; shift; mkdir -p "$out"
for wf in "$@"; do
  f="$out/runs-$wf.json"; tmp="$out/.tmp-$wf"; : > "$tmp"
  total=$(gh api "repos/Peyday007/V5/actions/workflows/$wf/runs?per_page=1" --jq .total_count)
  pages=$(( (total + 99) / 100 ))
  for ((p=1; p<=pages; p++)); do
    gh api "repos/Peyday007/V5/actions/workflows/$wf/runs?per_page=100&page=$p" \
      --jq '.workflow_runs[] | {id, event, status, conclusion, head_branch, head_sha, created_at, updated_at, run_started_at, run_attempt}'  >> "$tmp"
    sleep 0.3
  done
  node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n").filter(Boolean).map(JSON.parse);const m=new Map(l.map(r=>[r.id,r]));require("fs").writeFileSync(process.argv[2],JSON.stringify([...m.values()]))' "$tmp" "$f"
  rm -f "$tmp"; echo "$wf total=$total saved=$(node -e 'console.log(require(process.argv[1]).length)' "$f")"
done
