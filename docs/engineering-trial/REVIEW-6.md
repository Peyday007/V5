# Review 6: intent-gate correction, trial acceptance, engineering-cycle dispatch (2026-12-03)

Each pass was made by a reviewer in a fresh context, holding the owner's verbatim words (2026-12-03T20:16Z).
Each finding was corrected and then re-checked.

## 6a. Engineering-cycle dispatch from Deploy's hand-off (`fbced78e`)

**Verdict: approve.**

**Findings that were corrected (`4a29f2e6`):**
- **The reading would miss its own Deploy.** The cycle was dispatched from inside the Deploy run, but it reads only runs that have completed. It now receives `after_run` and waits for that run to finish, with a bounded wait.
- **An earlier failing step would skip the dispatch.** The dispatch step now runs on `!cancelled()`.
- **A failed human Deploy was not read.** The `workflow_run` trigger now fires on failed human Deploys too.

## 6b. Intent-gate correction

**First pass (`dbc3dc0d`): REJECT.**
- **B1.** A read of the trial-records branch, which the session can write itself, was accepted as demonstration evidence.
- **B2.** Plausible owner production demands were classified as exempt.
- **B3.** The tests approved any reclassification.

**Second pass (`5a20d0fe`): REJECT for the gate.** The gate was now exemption-only, but its word rules still exempted demands such as:
- "Never skip the production deploy"
- "Report and fix any production errors"
- "Do not ship anything that is not live"

Three widening mutations went undetected. The reviewer recommended an allow-list.

**Third pass (`81dea577`): APPROVE WITH CHANGES.**
- **Confirmed exemption-only.** Old and new gates were run over 18,618 repository lines plus constructed sentences:
  - 44 texts pass now that failed before, every one of them a listed sentence;
  - nothing that was unlisted is loosened.
- **The sentences.** The reviewer judged each of the 34 listed sentences individually: each is a constraint on the agent's own action, or report content.

**Changes the third pass required, made in the commit after `f2cf38d7`:**
- **Lead-ins.** A lead-in is no longer stripped. "Show on the deployed site: What outcomes were demonstrated." matched an exemption; it is now strict.
- **The list is pinned by digest.** Its SHA-256 is fixed in `scripts/intent.ts`. If the list differs, no sentence is exempt and the gate refuses. Editing the list therefore takes a reviewed code change.
- **Provenance.** Each entry's `why` now cites this review. The dormant-capability paragraph is described accurately.
- **Path.** The list is resolved from the script's own location, not from the working directory.

## 6c. Trial acceptance conditions (`fe78fcca`)

**Second pass: APPROVE WITH CHANGES.**
- A1 counted undetermined and unjudged labels.
- A6 counted a wrong rejection followed by an acceptance as a correction.
- A7 counted re-claiming finished work as continuation.
- The caveat did not disclose the shared-identity limitation.

All four were corrected in `f2cf38d7`.

**Third pass: APPROVE.**
- The Wilson intervals were verified against the reference formula.
- A7 was tightened so the earlier claim's label is not MET, and a stale doc comment was updated.

## What these reviews do not establish

- **Same identity.** The reviewers share the implementer's model family, and its GitHub identity.
- **Editing is not prevented.** The digest pin makes an edit visible, not impossible. Only CODEOWNERS plus the ruleset (`admin/APPLY.md` steps 0–2) bind it.
