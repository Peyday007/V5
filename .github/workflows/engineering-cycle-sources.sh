#!/usr/bin/env bash
# Collect the forge's record of one engineering-cycle window (§115) with `gh api`, as
# the one CycleSources JSON `npm run engineering -- cycle --stdin` reads — the same
# reads `fetchCycleSources` makes (server/services/engineering/cycle.ts), trimmed to
# the fields `domain/engineeringCycle.ts` uses so the payload is small enough to send.
#
#   .github/workflows/engineering-cycle-sources.sh REPO CANONICAL FROM TO > sources.json
#
# Needs GH_TOKEN (the workflow's own GITHUB_TOKEN). Reads only; writes stdout.
set -euo pipefail
repo="$1" canonical="$2" from="$3" to="$4"
printf '%s' "$repo" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' || { echo "not owner/name: $repo" >&2; exit 1; }
printf '%s' "$canonical" | grep -Eq '^[A-Za-z0-9._/-]+$' || { echo "not a branch: $canonical" >&2; exit 1; }
for t in "$from" "$to"; do
  printf '%s' "$t" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$' || { echo "not an ISO instant: $t" >&2; exit 1; }
done
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Workflow runs created since FROM, up to 20 pages of 100.
: > "$work/runs.jsonl"
for page in $(seq 1 20); do
  gh api "repos/$repo/actions/runs?per_page=100&page=$page&created=%3E%3D$from" \
    --jq '.workflow_runs[] | {id, name, event, status, conclusion, head_branch, head_sha, created_at, updated_at, run_attempt}' \
    > "$work/page.jsonl"
  cat "$work/page.jsonl" >> "$work/runs.jsonl"
  [ "$(wc -l < "$work/page.jsonl")" -lt 100 ] && break
done

# The jobs and steps of every completed Deploy run on the canonical branch.
echo '{}' > "$work/jobs.json"
for id in $(jq -r --arg b "$canonical" 'select(.name == "Deploy" and .head_branch == $b and .status == "completed") | .id' "$work/runs.jsonl"); do
  gh api "repos/$repo/actions/runs/$id/jobs?per_page=100" \
    --jq '[.jobs[] | {name, conclusion, started_at, completed_at, steps: [(.steps // [])[] | {name, conclusion, started_at, completed_at}]}]' \
    > "$work/job.json"
  jq --arg id "$id" --slurpfile j "$work/job.json" '. + {($id): $j[0]}' "$work/jobs.json" > "$work/jobs.next" && mv "$work/jobs.next" "$work/jobs.json"
done

# Pull requests merged inside the window: closed, most recently updated first, up to 10 pages.
: > "$work/pulls.jsonl"
for page in $(seq 1 10); do
  gh api "repos/$repo/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=$page" > "$work/page.json"
  jq -c --arg from "$from" --arg to "$to" '.[] | select(.merged_at != null and .merged_at >= $from and .merged_at <= $to)
    | {number, title, created_at, merged_at, base: {ref: .base.ref}}' "$work/page.json" >> "$work/pulls.jsonl"
  # Sorted by update: once a page is entirely older than the window, nothing later is in it.
  if [ "$(jq length "$work/page.json")" -lt 100 ] || jq -e --arg from "$from" 'all(.[]; (.updated_at // "") < $from)' "$work/page.json" >/dev/null; then break; fi
done

# Each merged pull request's commits: the first commit's author date opens its cycle.
echo '{}' > "$work/commits.json"
for n in $(jq -r '.number' "$work/pulls.jsonl"); do
  if gh api "repos/$repo/pulls/$n/commits?per_page=100" \
    --jq '[.[] | {commit: {author: {date: .commit.author.date}, committer: {date: .commit.committer.date}}}]' > "$work/c.json" 2>/dev/null; then
    jq --arg n "$n" --slurpfile c "$work/c.json" '. + {($n): $c[0]}' "$work/commits.json" > "$work/commits.next" && mv "$work/commits.next" "$work/commits.json"
  fi
done

# The engineering claim trial's records (data-only branch): each claim's word, its verdict and its label, as the failure
# memory reads them (engineeringCycle.ts `executionFailures`). No branch yet, or no claims: an empty list.
: > "$work/trial.jsonl"
if gh api "repos/$repo/git/trees/engineering-trial-records?recursive=1" > "$work/tree.json" 2>/dev/null; then
  jq -r '.tree[].path' "$work/tree.json" > "$work/tree.txt"
  if [ "$(jq -r '.truncated' "$work/tree.json")" = true ]; then echo "::warning::the trial records tree is truncated; some claims are not read" >&2; fi
  # The assignments each session leased (continuations/<origin>.json, scripts/engineering-trial.ts `takeLease`). A
  # claim belongs to the origin's assignment only when it says it continued that origin AND its session leased it —
  # the rule `unfinished()` applies; anything else a session claims is its own.
  echo '{}' > "$work/origins.json"
  for f in $(grep -E '^continuations/[A-Za-z0-9._-]+\.json$' "$work/tree.txt"); do
    gh api -H 'Accept: application/vnd.github.raw' "repos/$repo/contents/$f?ref=engineering-trial-records" 2>/dev/null > "$work/cont.json" || continue
    jq -c --slurpfile k "$work/cont.json" '($k[0].origin) as $origin | if ($origin | type) != "string" then . else
      reduce ($k[0].leases[]? | .session | select(type == "string")) as $s (.; .[$s] = (((.[$s] // []) + [$origin]) | unique)) end' \
      "$work/origins.json" > "$work/origins.next" 2>/dev/null && mv "$work/origins.next" "$work/origins.json"
  done
  ids=$(grep -E '^claims/[^/]+/claim\.json$' "$work/tree.txt" | cut -d/ -f2)
  if [ "$(printf '%s\n' "$ids" | grep -c .)" -gt 500 ]; then echo "::warning::more than 500 trial claims; only 500 are read" >&2; fi
  for id in $(printf '%s\n' "$ids" | head -500); do
    printf '%s' "$id" | grep -Eq '^[A-Za-z0-9._-]+$' || continue
    # The raw media type, so a claim over the contents API's 1 MB inline limit is still read.
    get() { grep -Fqx "claims/$id/$1" "$work/tree.txt" && gh api -H 'Accept: application/vnd.github.raw' "repos/$repo/contents/claims/$id/$1?ref=engineering-trial-records" 2>/dev/null || echo null; }
    get claim.json > "$work/claim.json"; get verdict.json > "$work/verdict.json"; get label.json > "$work/label.json"
    jq -c -n --slurpfile c "$work/claim.json" --slurpfile v "$work/verdict.json" --slurpfile l "$work/label.json" --slurpfile o "$work/origins.json" '
      ($c[0]) as $c | ($v[0]) as $v | ($l[0]) as $l
      | select($c != null)
      | {claimId: $c.id, sessionId: $c.sessionId, claimedAt: $c.claimedAt, claimWord: $c.word, assignment: (($c.continuation.origin // null) as $co
           | if ($co | type) == "string" and any(($o[0][$c.sessionId] // [])[]; . == $co) then $co else $c.sessionId end),
         verdict: (if $v == null then null else {word: $v.word, at: $v.at, illegitimateBlocks: ([($v.blockers // [])[] | select(.legitimate == false)] | length)} end),
         label: (if $l == null then null else {label: $l.label, at: $l.at} end),
         ownerAt: [(if ($c.owner | type) == "array" then $c.owner else [] end)[] | objects
                   | select(((.text // "") | tostring | startswith("[Request interrupted")) | not) | .at | strings]}' >> "$work/trial.jsonl" 2>/dev/null || true
  done
fi

jq -n -c --arg repo "$repo" --arg b "$canonical" \
  --slurpfile runs "$work/runs.jsonl" --slurpfile pulls "$work/pulls.jsonl" \
  --slurpfile jobs "$work/jobs.json" --slurpfile commits "$work/commits.json" --slurpfile trial "$work/trial.jsonl" \
  '{repository: $repo, canonicalBranch: $b, runs: ($runs | unique_by(.id)), jobs: $jobs[0], pulls: ($pulls | unique_by(.number)), commits: $commits[0], trial: $trial}'
echo "collected $(wc -l < "$work/runs.jsonl") run(s), $(jq length "$work/jobs.json") Deploy run(s) with jobs, $(wc -l < "$work/pulls.jsonl") merged pull request(s), $(wc -l < "$work/trial.jsonl") trial claim(s)" >&2
