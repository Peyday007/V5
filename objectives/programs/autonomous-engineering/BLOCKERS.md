# Owner-only blockers, reconciled (release 02, §13)

Every blocker reported earlier, checked against the operation that failed, the identity that performed it, the
permission it lacks, and the routes that already work. Only one remains an owner action, and nothing is blocked by it.

## B2 — "Allow GitHub Actions to create and approve pull requests". Reclassified: BLOCKED BUT FIXABLE, not owner-only

- **Operation that failed:** `POST /repos/Peyday007/V5/pulls`.
  - Factory release's revert, at `scripts/factory-release.ts:543`, inside `factory-release.yml`: 9 of 9 attempts were refused (ENG-ROLLBACK-2).
  - The engineering watch's draft PRs (runs 46865226454, 46865226497).
- **Identity:** `github-actions[bot]`, through the workflow's `GITHUB_TOKEN`.
- **Permission:** the repository setting that lets Actions create pull requests. The workflow's `pull-requests: write` is not enough on its own.
- **Why earlier successes do not contradict it:** every Factory campaign PR (e.g. #1429, head `factory/campaign/fcp_5630ec81348b4a62a7df`) is opened by a routine worker's own GitHub identity (`airynhamilton-byte`), not by Actions. That route works today.
- **Existing authorized routes that resolve it without the owner:**
  - The revert branch is already pushed. A Factory stage (a routine worker) can open and land the revert PR the way it opens every campaign PR. This is ENG-ROLLBACK-2's repair, now commissionable by the standing director (PR #1543).
  - The watch does not need a PR to deliver: its branch and `engineering-verified/*` tags are what review reads, and Factory or a session opens the PR.
- **Owner option (faster, not required):** Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests".
- **Other work continues:** yes. Nothing else waits on it.

## Claude surfaces — Caleb 3-A..D (NO_MCP) and Factory surface 1 (REAUTH_REQUIRED). Owner/member action, not blocking

- **Operation that failed:** an automatic probe of each surface's Brain connector.
  - Caleb 3-A..D: 4 probes each, last at 2026-12-01 22:08–23:28Z.
  - Factory surface 1: 40 probes, last at 2026-12-02 16:49Z.
- **Identity:** the Claude accounts bound to those surfaces. Brain does not record which person holds account `acct_70dda3fae2e1428e944b`, so it does not guess.
- **Permission:** that account's OAuth consent to the Brain connector. Only the account holder can give it; it is a login, so it is `MISSING_AUTHORITY`.
- **Alternatives investigated:** 10 other surfaces are eligible (capacity reading 2026-12-02 20:08Z, ROUTINES pool). Factory and routine work run on them. The routines pool being idle beside ready work is a separate, open scheduling finding, not these surfaces.
- **Other work continues:** yes.

## B1 — `CLAUDE_CODE_OAUTH_TOKEN` (headless Claude delegate from a runner). Optional

- **What it would add:** a second, direct way for the server to hand work to Claude Code. Delegation through Factory → routine workers already runs; the survey commissioned Factory campaign fcp_cdfdae233af04db1ae28 on 2026-12-02 without it.
- **Owner action, only if wanted:** run `claude setup-token` and store the result as the repository secret `CLAUDE_CODE_OAUTH_TOKEN`.
- **Other work continues:** yes.
