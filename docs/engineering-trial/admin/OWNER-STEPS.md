# What only the owner can do — exact steps (2026-12-03)

Owner authorization, 2026-12-03T20:16Z, items 1–2:

> Prepare the exact steps for granting the scheduled carrier the minimum necessary repository access.
> Prepare the separate GitHub Write-role identity and protected repository enforcement configuration.

All of these facts were observed today, not assumed:
- `Peyday007/V5` is a **public** repository owned by a **user account**, not an organization.
- Sessions act on GitHub as `Peyday007`, with `permissions.admin: true`.
- The repository has **0 rulesets**.
- The environments are `Default` (`env_01LcuTCFv1duNXdPi2qun6BD`) and `V1` (`env_01UpEZ7tNouciRZB7PTwo4XS`).

---

## 1. Give the scheduled carrier access to the repository (about 2 minutes)

**What fails now.**
- The scheduled task *Engineering claim trial carrier* (`trig_015jNHgXM6xVTVUNVzML1vTA`, every 3 h at :23) runs in environment **V1**.
- Its 21:23Z run read the claim and formed its verdict. It then could not record the verdict:

  > denied by the git proxy: Peyday007/V5 is not in this session's authorized repository set … To fix, add the repository to the session's sources.

- The session cannot widen its own access, by design. You can.

**Minimum access.**
- Add **only `Peyday007/V5`** to environment **V1**'s Repositories list.
- Change nothing else:
  - no network hosts;
  - no variables;
  - no setup script;
  - no other repositories.
- The carrier's prompt and `docs/engineering-trial/CARRIER.md` already limit what it does with that access. It pushes only to the data-only `engineering-trial-records` branch, through `npm run trial`. It opens no PRs and commits no code.

**Steps.**
1. Open any Claude Code session on the web or in the app. In the session's title bar, open the **cloud environment** menu.
2. Next to **V1**, choose **Edit**.
3. Under **Repositories**, add `Peyday007/V5`, then save.
4. If GitHub asks you to approve the Claude GitHub App for this repository, approve it for `Peyday007/V5` only.

**How it is verified (no action from you).**
- The carrier's next run, at 00:23Z, 03:23Z or later, pushes a `verdict.json` for a claim other than `1357a350` to `engineering-trial-records`.
- The check is `scratchpad/sched_verdict.sh` in the claiming session, which is ledger requirements R36/R117.
- If you would rather not run it every 3 h, disable the task under scheduled tasks instead. The trial then has no unattended judge, and its A7 condition (continuation across sessions) cannot be met.

**Blast radius.** Every future session that runs in V1 can read and push to `Peyday007/V5`. Today, sessions you start on this repository already can.

---

## 2. A separate Write-role identity for sessions (about 10 minutes)

**Why.**
- While sessions act as you, a code-owner review by `@Peyday007` is not independent. GitHub also refuses an author's approval of their own PR.
- An admin bypass would let every session bypass too.
- So every protection in §3 needs this step first.

1. **Create a second GitHub account**, for example `peyday-claude`, with its own email address. GitHub requires an email you control; any address works.
2. **Invite it to the repository.** Signed in as `Peyday007`:
   - open https://github.com/Peyday007/V5/settings/access;
   - choose **Add people** and enter the new account.

   A collaborator on a user-owned repository receives **write** access. GitHub offers no admin role there. This is the Write role the plan calls for.
3. **Accept the invitation.** Signed in as the new account, open the invitation email, or https://github.com/Peyday007/V5/invitations, and accept.
4. **Switch Claude's GitHub connection to the new account.**
   - In the browser, sign out of GitHub as `Peyday007` and sign in as the new account.
   - Open https://claude.ai/connect-github and connect.
   - If the Claude GitHub App is not yet installed for the new account's access to `Peyday007/V5`, install it on that repository only.

   **Effect:** every Claude Code session you start from then on acts as the new account.
5. **Confirm.** Start a session and ask it to run:
   ```bash
   gh api user --jq .login                                   # the new account, not Peyday007
   gh api repos/Peyday007/V5 --jq .permissions.admin         # false
   ```
   If either still shows `Peyday007` or `true`, step 4 did not take. Repeat it in a private browser window.

**Not affected.** Factory, whose PRs come from `calebjbaker0919` and are merged by `github-actions[bot]`. The Deploy workflow, which uses its own `GITHUB_TOKEN`.

---

## 3. Protected enforcement (after step 2; about 5 minutes, once a session has prepared the PR)

The configuration is staged in this folder. The order matters.

1. **CODEOWNERS.**
   - A session opens a PR that copies `admin/CODEOWNERS` to `.github/CODEOWNERS`.
   - **You** review and merge it as `Peyday007`.
   - It owns only the paths that decide whether work counts as done:
     - the hooks and `settings.json`;
     - the workflows;
     - `CANONICAL_BRANCH`;
     - `scripts/intent.ts`;
     - `objectives/intents/` (which holds the gate's exemption list);
     - the trial;
     - CODEOWNERS itself.
2. **The ruleset.** On your own computer, signed in to `gh` as `Peyday007` (`gh auth login`), from a checkout of the repository:
   ```bash
   gh api -X POST repos/Peyday007/V5/rulesets --input docs/engineering-trial/admin/ruleset-production.json
   gh api repos/Peyday007/V5/rulesets --jq '.[] | [.id, .name, .enforcement] | @tsv'   # one active ruleset
   ```
   It sets the following on `production`:
   - no deletion;
   - no force-push;
   - changes by PR only;
   - code-owner approval required on owned paths;
   - the PR's Postgres impacted-tests check required;
   - no bypass actors.

   A public repository on a user account supports rulesets without a paid plan.
3. **Protect the records branch from rewriting** (APPLY.md step 3b). Add `refs/heads/engineering-trial-records` to the ruleset's `include`, with `deletion` and `non_fast_forward` only.
4. **The check that it bites.** A session runs APPLY.md step 3:
   - a docs-only PR merges;
   - a PR touching `.claude/hooks/finish-job.mjs` waits for your approval;
   - a direct push to `production` is refused.

   If the second one merges without you, set `required_approving_review_count` to 1.

**What stays possible after all three.** A session can still write a forged record to `engineering-trial-records`, because writing records is its job. The trial's caveat says so. Only a separate judge identity would close that, and it is not proposed now.
