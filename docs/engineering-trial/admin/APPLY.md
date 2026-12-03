# Repository-admin configuration for independent enforcement (staged; the owner applies it)

Nothing here is active. A session cannot apply it: `branches/production/protection` and `collaborators` return 403
through the session's proxy. It also must not apply it, because it changes the root of trust (overnight addendum §3).

## Step 0 — decisive: sessions must not act as you

[F] Sessions act on GitHub as **you**:

- PRs #1568 and #1573 were opened by `Peyday007` and merged by `Peyday007`.
- The session's token reports `permissions.admin: true`. Only the proxy stops it on the admin paths tried.

**Consequence.** A code-owner review by `@Peyday007` cannot be independent:

- GitHub does not let an author approve their own PR, so every session PR touching an owned path would be unmergeable.
- Making `Peyday007` an admin bypass actor would let any session bypass too.
- [U] Whether the proxy refuses `POST/PUT/DELETE repos/…/rulesets` was not tested. Testing it would mean attempting a
  privileged change.

**What it takes.** Connect Claude Code's GitHub access to a **separate account** with the *Write* role, not *Admin*
(Settings → Collaborators). Factory already works this way: its PRs come from `calebjbaker0919` and are merged by
`github-actions[bot]`. Until sessions use such an identity, steps 1–2 can only stop a session that cannot also act as
you.

## Step 1 — CODEOWNERS (after step 0)

Copy `docs/engineering-trial/admin/CODEOWNERS` to `.github/CODEOWNERS`, in a PR you review and merge.

It covers only the paths that decide whether work counts as done:

- the hooks and `settings.json`;
- the workflows and `CANONICAL_BRANCH`;
- the intent judge and the trial;
- `objectives/intents/`;
- CODEOWNERS itself.

Every other path stays mergeable by sessions and by Factory.

## Step 2 — the ruleset (after step 1 is on `production`)

On your own machine, signed in to `gh` as `Peyday007`:

```bash
gh api -X POST repos/Peyday007/V5/rulesets --input docs/engineering-trial/admin/ruleset-production.json
gh api repos/Peyday007/V5/rulesets --jq '.[] | [.id, .name, .enforcement] | @tsv'
```

What it sets on `production`:

- no deletion and no force-push;
- every change arrives by PR;
- a code-owner approval on owned paths;
- the PR's own `The impacted tests that reach the database, against Postgres` (GitHub Actions, app id 15368) must pass;
- **no bypass actors**, so admins are bound too.

Why this check: it already runs on every PR to `production`, Factory's included (verified on #1571 and #1573).
`release-on-push`, Deploy's tag push (`deployed/production` is a tag, not the branch) and Factory's API merge keep
working.

## Step 3 — verify it bites (one session task, after step 2)

1. A session opens a PR changing only `docs/` → it merges once the impacted check passes.
2. A session opens a PR touching `.claude/hooks/finish-job.mjs` → the merge is refused until you approve.
3. A session tries `git push origin HEAD:production` → refused.

[U] Unverified: whether `required_approving_review_count: 0` together with `require_code_owner_review: true` still
demands the code owner's approval. Step 3.2 settles it. If it merges without you, set the count to 1.

## Step 3b — the trial's records branch

Add `refs/heads/engineering-trial-records` to the ruleset's `include`, with only `deletion` and `non_fast_forward`.
That prevents rewriting history. It does not stop a session acting as you from adding a forged record; only step 0
does that.

## Step 4 — only if the trial passes

When the claim trial (`docs/engineering-trial/README.md`) passes the rule you set, add its verdict as a required check
in the same ruleset. That check does not exist yet, deliberately: an unproven judge would block the release lane.
