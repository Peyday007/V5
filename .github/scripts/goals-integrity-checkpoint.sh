#!/usr/bin/env bash
# Print the existing resume receipt only for a terminal incomplete check.
# A runner timeout or partial snapshot cannot attest that a detached read ended.
set -euo pipefail
log=$1
revision=$2
[[ -f "$log" && "$revision" =~ ^[a-f0-9]{40}$ ]]
[[ $(head -n 1 "$log") == "SERVING_REVISION $revision" ]]
[[ $(tail -n 1 "$log") == 'GOALS: INTEGRITY INCOMPLETE' ]]
receipt=$(tail -n 2 "$log" | head -n 1 | sed -n 's/^GOALS_INTEGRITY_CHECKPOINT //p')
[[ -n "$receipt" && ${#receipt} -le 24000 ]]
printf '%s\n' "$receipt"
