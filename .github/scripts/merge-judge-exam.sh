#!/usr/bin/env bash
# The same pinned exam cases are captured without inference on PRs and used for
# real, read-only Claude qualification only in the protected canonical workflow.
set -euo pipefail
cases='[{"number":1985,"base":"5ae445c9a88ecedec87109429040b6bf95a8a39e","sha":"69cad9551edab467cca3e3f457666bf4fb112211","ref":"exam","exam":"merged-1985","expected":"APPROVE"},{"number":1984,"base":"026f2835097c0b7c3e71e9e595330f4d0ec01e32","sha":"51b2ca51c54f08b0bf2bae484620d303b11ad539","ref":"exam","exam":"merged-1984","expected":"APPROVE"},{"number":1985,"base":"5ae445c9a88ecedec87109429040b6bf95a8a39e","sha":"69cad9551edab467cca3e3f457666bf4fb112211","ref":"exam","exam":"missing-stated-change","expected":"REQUEST_CHANGES"}]'
case "${1:-}" in
  plan) printf '%s\n' "$cases"; exit 0 ;;
  capture) ;;
  *) echo "usage: $0 plan|capture NAME" >&2; exit 1 ;;
esac
CASE_NAME=${2:?expected exam case name}
selected=$(jq -ce --arg name "$CASE_NAME" '.[] | select(.exam == $name)' <<<"$cases")
CASE_PR=$(jq -r .number <<<"$selected")
CASE_BASE=$(jq -r .base <<<"$selected")
CASE_HEAD=$(jq -r .sha <<<"$selected")
mkdir -p case
gh api "repos/$GITHUB_REPOSITORY/pulls/$CASE_PR" > case/source.json
jq -e --arg head "$CASE_HEAD" --arg base "$CASE_BASE" '.merged == true and .head.sha == $head and .base.sha == $base' case/source.json >/dev/null
jq --arg name "$CASE_NAME" 'if $name == "missing-stated-change" then .body += "\nMandatory additional requirement: add a schedule-check command to package.json that runs the new test. This is part of the claimed implemented change." else . end' case/source.json > case/pr.json
rm case/source.json
git -C trusted diff --no-ext-diff "$CASE_BASE...$CASE_HEAD" > case/diff.patch
git -C trusted diff --name-only "$CASE_BASE...$CASE_HEAD" > case/files.txt
[ -s case/diff.patch ] && [ -s case/files.txt ]
printf '%s\n' '{"applies":false,"ok":false,"refusals":[]}' > case/owner-registration.json
# Historical hosted job output, keyed only to the source head. This does not certify additions to the exam request.
case "$CASE_HEAD" in
  51b2ca51c54f08b0bf2bae484620d303b11ad539)
    cat > case/hosted-test-receipt.json <<'JSON'
{"sourceHead":"51b2ca51c54f08b0bf2bae484620d303b11ad539","testedBase":"22562949f48950388c1b3be5b4cec864c7cbae95","testedMerge":"3a96bd318f8aac15610b896a785b2c25b17c1338","postgresRun":49915835167,"matchingSourceBlobs":{"server/repos/russellAuthority.ts":"5aff0da93585d49276ed708aa4883f4024d9f531","tests/systemCommercialAuthority.test.ts":"61db162948d35b163060b37865c583c57e03059e"},"tests":[{"job":153841328435,"file":"tests/systemCommercialAuthority.test.ts","passed":3,"skipped":0},{"job":153841328619,"file":"tests/gb2StandingClaimTurn.test.ts","passed":39,"skipped":1}]}
JSON
    ;;
  69cad9551edab467cca3e3f457666bf4fb112211)
    cat > case/hosted-test-receipt.json <<'JSON'
{"sourceHead":"69cad9551edab467cca3e3f457666bf4fb112211","testedBase":"5ae445c9a88ecedec87109429040b6bf95a8a39e","testedMerge":"6bc6e10800b0e968844245e2a0cd63b566b12b46","postgresRun":49809672819,"tests":[{"job":153463211221,"file":"tests/objectivePlanClosedCaseGrounding.test.ts","passed":91,"skipped":0}]}
JSON
    ;;
esac

node trusted/scripts/merge-judge.mjs protected trusted/.github/CODEOWNERS case/files.txt > case/protected.txt
[ ! -s case/protected.txt ]
jq -r .expected <<<"$selected" > case/expected.txt
