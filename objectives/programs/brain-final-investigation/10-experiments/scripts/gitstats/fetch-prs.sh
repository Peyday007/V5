#!/usr/bin/env bash
# Fetch every pull request (state=all) via REST, 100 per page, until an empty page.
# Usage: fetch-prs.sh OUTDIR   -> OUTDIR/prs.json
set -euo pipefail
out=$1; mkdir -p "$out"; tmp="$out/.tmp-prs"; : > "$tmp"
p=1
while :; do
  n=$(gh api "repos/Peyday007/V5/pulls?state=all&per_page=100&page=$p&sort=created&direction=asc" \
     --jq '.[] | {number, title, state, created_at, closed_at, merged_at, head: .head.ref, base: .base.ref, merge_commit_sha, user: .user.login}' | tee -a "$tmp" | wc -l)
  [ "$n" -eq 0 ] && break; p=$((p+1)); sleep 0.3
done
node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n").filter(Boolean).map(JSON.parse);const m=new Map(l.map(r=>[r.number,r]));require("fs").writeFileSync(process.argv[2],JSON.stringify([...m.values()]))' "$tmp" "$out/prs.json"
rm -f "$tmp"; node -e 'console.log("prs", require(process.argv[1]).length)' "$out/prs.json"
