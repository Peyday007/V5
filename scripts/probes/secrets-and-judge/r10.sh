#!/bin/bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"; git fetch -q origin production
CO=$(git show origin/production:.github/CODEOWNERS)
echo "$CO" | grep -Eq '^\*\s+@tonycapecod @Peyday007$'
for p in /scripts/merge-judge.mjs /tests/mergeJudge.test.ts /docs/engineering-trial/admin/ /docs/engineering-trial/MERGE-JUDGE-BRIEF.md /docs/engineering-trial/JUDGE-BRIEF.md; do echo "$CO" | grep -Fq "$p" && echo "$CO" | grep -E "^${p//./\\.}\s+@Peyday007$" >/dev/null || { echo "not owner-only: $p"; exit 1; }; done
echo "CODEOWNERS: judge on *, owner alone on verifier paths"
gh api repos/Peyday007/V5/rulesets/28783475 --jq '[.enforcement,.current_user_can_bypass,(.rules[]|select(.type=="pull_request")|.parameters.require_code_owner_review)]|join(" ")' | grep -qx 'active never true'
gh api repos/Peyday007/V5/rulesets/28783476 --jq '[.enforcement,(.conditions.ref_name.include|join(","))]|join(" ")' | grep -qx 'active refs/heads/engineering-trial-records'
echo "rulesets 28783475 (production) and 28783476 (engineering-trial-records) active"
git show origin/production:docs/engineering-trial/admin/APPLY.md | grep -q 'rulesets'; echo "activation commands: docs/engineering-trial/admin/APPLY.md"
