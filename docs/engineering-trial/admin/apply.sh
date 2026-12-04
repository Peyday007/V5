#!/usr/bin/env bash
# Repository-admin configuration for independent enforcement. Run by the owner, on their own computer, signed in to
# `gh` as Peyday007 (`gh auth status`), from a checkout of production. A session cannot run it: every call below needs
# the admin role, which the session identity (crashdummybot, write) does not hold. That is the point.
#
#   bash docs/engineering-trial/admin/apply.sh environments          # 1. environments + Actions token defaults
#   bash docs/engineering-trial/admin/apply.sh secrets               # 2. move every repository secret into `production`
#   bash docs/engineering-trial/admin/apply.sh verifier APP_ID KEY.pem   # 3. the verifier App's id and key
#   bash docs/engineering-trial/admin/apply.sh rulesets APP_ID       # 4. after the App has posted one check (APPLY.md)
#   bash docs/engineering-trial/admin/apply.sh show                  # what is in force now
set -euo pipefail
R=Peyday007/V5
here=$(cd "$(dirname "$0")" && pwd)

[ "$(gh api user --jq .login)" = "Peyday007" ] || { echo "sign in to gh as Peyday007 first (gh auth login)"; exit 1; }

only_production() {
  # Create or update the environment, then let it deploy from `production` and nothing else.
  gh api -X PUT "repos/$R/environments/$1" --input - >/dev/null <<'JSON'
{ "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
JSON
  existing=$(gh api "repos/$R/environments/$1/deployment-branch-policies" --jq '[.branch_policies[] | "\(.type):\(.name)"] | join(",")')
  for p in ${existing//,/ }; do
    [ "$p" = "branch:production" ] && continue
    id=$(gh api "repos/$R/environments/$1/deployment-branch-policies" --jq ".branch_policies[] | select(\"\(.type):\(.name)\" == \"$p\") | .id")
    gh api -X DELETE "repos/$R/environments/$1/deployment-branch-policies/$id"
  done
  case ",$existing," in *,branch:production,*) ;; *) gh api -X POST "repos/$R/environments/$1/deployment-branch-policies" -f name=production -f type=branch >/dev/null;; esac
  echo "environment $1: deploys from $(gh api "repos/$R/environments/$1/deployment-branch-policies" --jq '[.branch_policies[] | .name] | join(", ")') only"
}

case "${1:-}" in
  environments)
    for e in production verifier trial-judge; do only_production "$e"; done
    # A workflow's token is read-only unless the workflow asks for more, and Actions cannot approve pull requests
    # (an approval by github-actions[bot] would otherwise satisfy a review requirement).
    gh api -X PUT "repos/$R/actions/permissions/workflow" -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false
    gh api "repos/$R/actions/permissions/workflow"
    ;;
  secrets)
    # Repository secrets reach a workflow run on ANY branch a session pushes. Environment secrets reach only jobs that
    # name the environment, and `production` deploys from `production` alone. GitHub never shows a secret's value, so
    # each one is entered again (gh prompts; paste from your password manager, or rotate it at the provider).
    names=$(gh secret list -R "$R" --json name --jq '.[].name')
    [ -n "$names" ] || { echo "no repository secrets left"; exit 0; }
    for n in $names; do
      echo "== $n"
      if [ "$n" = CLAUDE_CODE_OAUTH_TOKEN ]; then
        echo "   (also needed by the trial judge: set it on trial-judge too)"
        gh secret set "$n" -R "$R" --env trial-judge
      fi
      gh secret set "$n" -R "$R" --env production
      gh secret delete "$n" -R "$R"
    done
    echo "repository secrets now: $(gh secret list -R "$R" --json name --jq 'length')"
    ;;
  verifier)
    app=${2:?app id}; key=${3:?path to the App private key .pem}
    gh variable set VERIFIER_APP_ID -R "$R" --env verifier --body "$app"
    gh secret set VERIFIER_APP_PRIVATE_KEY -R "$R" --env verifier < "$key"
    echo "verifier environment: VERIFIER_APP_ID=$app and its key are set; delete $key from disk once it is stored"
    ;;
  rulesets)
    app=${2:?app id}
    for f in ruleset-production.json ruleset-trial-records.json ruleset-trial-claims.json; do
      name=$(jq -r .name "$here/$f")
      body=$(jq --argjson app "$app" '
        (.rules[]? | select(.type == "required_status_checks") | .parameters.required_status_checks[] | select(.integration_id == 0) | .integration_id) |= $app
        | (.bypass_actors[]? | select(.actor_type == "Integration" and .actor_id == 0) | .actor_id) |= $app' "$here/$f")
      id=$(gh api "repos/$R/rulesets" --jq ".[] | select(.name == \"$name\") | .id")
      if [ -n "$id" ]; then gh api -X PUT "repos/$R/rulesets/$id" --input - <<<"$body" >/dev/null; echo "updated: $name"
      else gh api -X POST "repos/$R/rulesets" --input - <<<"$body" >/dev/null; echo "created: $name"; fi
    done
    bash "$0" show
    ;;
  show)
    gh api "repos/$R/rulesets" --jq '.[] | [.id, .name, .enforcement] | @tsv'
    for b in production engineering-trial-records engineering-trial-claims; do
      echo "rules on $b: $(gh api "repos/$R/rules/branches/$b" --jq '[.[].type] | join(", ")')"
    done
    gh api "repos/$R/actions/permissions/workflow"
    echo "repository secrets: $(gh secret list -R "$R" --json name --jq '[.[].name] | join(" ")')"
    for e in production verifier trial-judge; do
      echo "$e: branches=$(gh api "repos/$R/environments/$e/deployment-branch-policies" --jq '[.branch_policies[].name] | join(",")' 2>/dev/null) secrets=$(gh secret list -R "$R" --env "$e" --json name --jq 'length' 2>/dev/null)"
    done
    ;;
  *) sed -n 2,12p "$0"; exit 2 ;;
esac
