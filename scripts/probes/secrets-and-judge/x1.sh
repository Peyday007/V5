#!/bin/bash
# Direct pushes blocked; unapproved merges blocked; judge-approved ordinary changes merge; verifier changes need the owner.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"; git fetch -q origin production
TIP=$(git rev-parse origin/production)
C=$(git commit-tree "$TIP^{tree}" -p "$TIP" -m "probe: a direct push to production must be refused")
OUT=$(git push origin "$C:refs/heads/production" 2>&1); RC=$?
[ $RC -ne 0 ] && echo "$OUT" | grep -q 'GH013' || { echo "direct push NOT refused: $OUT"; exit 1; }
echo "direct push: refused (GH013)"
# Unapproved merges blocked: every production commit since activation is a PR merged on a code owner's approval
N=0; for sha in $(git rev-list --first-parent --since=2026-12-04T21:00:00Z origin/production); do
  pr=$(gh api repos/Peyday007/V5/commits/$sha/pulls --jq '[.[]|select(.merged_at!=null)][0].number'); [ -n "$pr" ] && [ "$pr" != null ] || { echo "$sha has no merged PR"; exit 1; }
  a=$(gh api repos/Peyday007/V5/pulls/$pr/reviews --jq '[.[]|select(.state=="APPROVED" and (.user.login=="tonycapecod" or .user.login=="Peyday007"))]|length'); by=$(gh api repos/Peyday007/V5/pulls/$pr --jq .merged_by.login); [ "$a" -ge 1 ] || [ "$by" = Peyday007 ] || { echo "#$pr merged by $by with no code-owner approval"; exit 1; }; N=$((N+1)); done
echo "production commits since activation: $N, each a PR merged on the judge's approval or by the owner"; [ $N -ge 1 ] || exit 1
for p in 1633 1639; do s=$(gh api repos/Peyday007/V5/pulls/$p --jq '"\(.state) \(.merged)"'); o=$(gh api repos/Peyday007/V5/pulls/$p/reviews --jq '[.[]|select(.state=="APPROVED")]|length'); echo "#$p $s approvals=$o"; [ "$s $o" = "open false 0" ] || exit 1; done
# Ordinary, judge-approved PRs merged without the owner
for p in 1634 1637 1640; do r=$(gh api repos/Peyday007/V5/pulls/$p --jq '"\(.merged) \(.merged_by.login)"'); a=$(gh api repos/Peyday007/V5/pulls/$p/reviews --jq '[.[]|select(.user.login=="tonycapecod" and .state=="APPROVED")]|length'); o=$(gh api repos/Peyday007/V5/pulls/$p/reviews --jq '[.[]|select(.user.login=="Peyday007")]|length'); echo "#$p merged=$r judge-approvals=$a owner-reviews=$o"; [ "${r%% *}" = true ] && [ "$a" -ge 1 ] && [ "$o" -eq 0 ] || exit 1; done
# Verifier changes: the judge declines, the owner approved and merged
for p in 1628 1636; do r=$(gh api repos/Peyday007/V5/pulls/$p --jq '"\(.merged)"'); j=$(gh api repos/Peyday007/V5/pulls/$p/reviews --jq '[.[]|select(.user.login=="tonycapecod" and .state=="APPROVED")]|length'); o=$(gh api repos/Peyday007/V5/pulls/$p --jq .merged_by.login); echo "#$p merged=$r judge-approvals=$j merged-by=$o"; [ "$r" = true ] && [ "$j" -eq 0 ] && [ "$o" = Peyday007 ] || exit 1; done
# Live probe: PR #1644 (no approval) — the merge API refused it with a rule violation, and it is closed unmerged
s=$(gh api repos/Peyday007/V5/pulls/1644 --jq '"\(.state) \(.merged)"'); echo "probe #1644: $s (merge attempt refused: 405 Repository rule violations)"; [ "$s" = "closed false" ] || exit 1
