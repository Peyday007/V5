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

## 6d. The other engineering execution failures reach failure memory (`ff66d012`)

**Verdict: APPROVE WITH CHANGES.** The reviewer ran the collector against the real forge (2 trial claims read, one REJECT with 47 illegitimate blocks).

**Blocking, corrected:** one session's recovery cleared another session's open failure, because failure memory keeps one investigation per operation. Now an operation is cleared only when every failure of it in the reading has recovered. A test with two sessions covers it.

**Non-blocking, corrected:**
- A verdict or label without its time is dropped when read, instead of aborting the reading after it was stored.
- A later stop that the judge found legitimate now recovers an illegitimate stop.
- A revert is cleared only by a Deploy *started* after it merged.
- The collector reads claims through the raw media type, so claims over 1 MB are still read. It warns on a truncated tree or more than 500 claims, and matches ids literally.
- The coverage claims were overstated and are now corrected in the code comment and REPORT §3. Prerequisites and recurrence are not separate kinds, and a revert is only a partial proxy.

**Not changed:**
- An INSUFFICIENT_EVIDENCE verdict still counts as the session's failure, even when the judge could not observe. A later MET label does not withdraw it. It is recorded, and it clears on a later accepted claim.
- Three API calls are made per claim on each reading.

**Re-verification of `e3abde11`: APPROVE.** The reviewer probed the cross-session case, null or garbage times, revert timing, and the diagnose SQL on both SQLite and Postgres 16. It raised four non-blocking points, all corrected in the next commit:
- **A.** An acceptance that the adjudication later found NOT_MET no longer counts as a recovery. A test covers it.
- **B.** The reading no longer prints a "newest" work ref, which it was choosing by string comparison.
- **C.** The docs now say that a revert is normally cleared by its own Deploy.
- **F.** The diagnose error message now lists every reading.

Left as they are: claims past 500 are taken in tree order, not by time, though a warning is printed; and a claim dropped as malformed is absent from the reading.

## What these reviews do not establish

- **Same identity.** The reviewers share the implementer's model family, and its GitHub identity.
- **Editing is not prevented.** The digest pin makes an edit visible, not impossible. Only CODEOWNERS plus the ruleset (`admin/APPLY.md` steps 0–2) bind it.
