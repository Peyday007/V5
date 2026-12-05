#!/bin/bash
# This assignment's merged PRs since the instruction (branches dreamy-carson / execution-repair-glass-balls-wyjmoh, the sessions holding it) are judge/enforcement or glass-ball work only.
set -euo pipefail
L=$(for pg in 1 2 3; do gh api "repos/Peyday007/V5/pulls?state=closed&base=production&sort=updated&direction=desc&per_page=100&page=$pg" --jq '.[]|select(.merged_at!=null and .merged_at>"2026-12-04T10:37:37Z")|select(.head.ref|test("dreamy-carson|wyjmoh"))|"#\(.number) \(.head.ref) \(.title)"'; done | sort -u)
echo "$L"; [ -n "$L" ]
if grep -viE 'judge|probe|enforce|owner|gate|glass|execution.repair|authori|finish|trial|ruleset|codeowners|secret|continuation|stop|activation' <<< "$L"; then echo "unrelated merge above"; exit 1; fi
echo "$(wc -l <<< "$L") merged PRs, none unrelated"
