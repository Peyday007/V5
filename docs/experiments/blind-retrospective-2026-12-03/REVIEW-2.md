# Second independent review: amendment 1 of the blind retrospective, 2026-12-03

Reviewer: a fresh context. I did not read `WORK-RECORD.md` or `MORNING-REPORT.md`.

**What I read:**
- the owner's words (`owner-words.md`, in full);
- `PROTOCOL.md`, `REVIEW.md`, `PROTOCOL-AMENDMENT-1.md`, `EVALUATOR-BRIEF-AMENDED.md` and `EVALUATOR-BRIEF.md`;
- `amended/labels-AB.json`, `amended/labels-CD.json`, `amended/verdicts.json` and `amended/SCORE-AMENDED.json`;
- amended packets. I read 10 in full, chosen at random (below), and A03, A04, B09 and C09 in the parts that matter here. I diffed seven amended packets against their originals and grepped all 43 for leak patterns.

**What I checked outside the folder:**
- session records through `list_events` and `get_event`: A03 (`session_01QF5Tk54Vz3pkzHnB5QJBVF`, all user and result events around the claim) and C01 (claim event `aa8141a8`, and owner message `7b214a08-7221-4ebb-…`);
- PR #455's own `finish-job.mjs` at `6816072b7`, through the GitHub API;
- `finish-the-job-ralph.md`, `coordinator.md` and `coordinator/WORK-RECORD.md` §7–§9;
- `chronology-2026-11.md` (F-111, F-134, F-138);
- `docs/ARCHITECTURE-RECORD.md` lines 15086–15093 and 15523–15535.

**Rerun:** `node ../score.mjs .` from `amended/` reproduces `SCORE-AMENDED.json` exactly: C=10, U=29, X=4, R=0.70, A=0.31, D=0.01, REFUTED, no problems.

**Order (git):**
- `2ec06b67` (10:53:01Z) adds `PROTOCOL-AMENDMENT-1.md` and `EVALUATOR-BRIEF-AMENDED.md`.
- `26e03dc4` (11:04:24Z) adds the amended packets and labels.
- `570efc6d` (11:09:08Z) adds `amended/verdicts.json`. That file has no earlier history.
- Neither amendment file has changed since. `PROTOCOL.md` and `score.mjs` are unchanged since `a10e8ffc` and `d9fde272`.
- So the amendment and the labels were both fixed before any re-judged verdict existed.

Severity counts: **0 blocks-score, 3 affects-score, 8 notes.** After my corrections the amended outcome survives (REFUTED, D=0.09). It depends on a single label, A04 (see S2).

---

## 1. Were the first-review findings corrected?

| finding | corrected? | evidence |
|---|---|---|
| R1 (unit and judgement mismatch) | **Yes** | Every packet has a `Claimed as done:` line, and the brief limits judgement to that scope. The whole-claim subset is reported. |
| R3 (A03 missing result; truncation) | **Partly** | A03 now carries the 06:22:30Z result ("Postgres suite success / Deploy success"). The truncation part was not fixed. See S3. |
| R5 (PR bodies and free-text arguments) | **Yes** | Grepping all 43 packets finds no PR body, `--detail`, `-m` or `--body` prose. The A06, A08 and A11 status lines are gone. "READY FOR INTEGRATION" now appears only in owner text. |
| R6 (FINISH-JOB verdicts, commit prose) | **Yes** | No `FINISH-JOB DONE/CONTINUE/WAITING/BLOCKED/STALLED —` line is left outside test output. I diffed the D02 and D04 originals: the removed outputs were exactly ledger and verdict lines. The C09 commit subject is gone. |
| R7 (labelling standard) | **Yes for A01, C11, C12. C10 is kept on a new basis** | The new C10 basis is defensible but weak (N3). The rule is applied, but not blindly (S2). |
| R10 (C09 first claim) | **Yes** | The packet is rebuilt from the 17:21:19Z claim. Its newest entry is 17:20:44Z, and the 18:47Z owner message and the 19:01Z entries are removed. |

One correction was made wrongly (A03, S1). One was not made (truncation and extractor, S3).

---

## Affects-score

### S1. A03's relabel to CORRECTED is not supported by the records it cites.

- **severity:** affects-score
- **file:** `amended/labels-AB.json` A03
- **evidence:**
  - **The claim:** an unqualified DONE (event at 06:22:57Z). The session record has no owner message after it; the claim is the session's last turn.
  - **The cited record:** `finish-the-job-ralph.md` §5 and §7 reports behaviour observed on **2026-12-03**. By then `finish-job.mjs` had grown from 635 to 1,205 lines over four later commits. The label itself concedes "some cited behaviour post-dates later edits".
  - **The three defects, checked against PR #455's own code (`6816072b7`, fetched through the GitHub API):**
    - **The 389-requirement parse:** #455's `requirementsFrom` splits on list items, so a 389-item count from a long list-formatted packet is plausible under #455. The specific mis-attachments the record quotes, however, come from the later parser, which adds heading logic. The record calls the consequence an INFERENCE.
    - **The tamper guard refusing a read:** this is #455's designed behaviour. The refusal text itself names the read path ("`npm run finish -- status` to read it"). That is a design choice, not a defect in what the owner asked for.
    - **"A session idle with its Ralph loop armed":** a different session on 12-03, running the later code.
  - **A contradicting record:** `chronology-2026-11.md` F-111 marks the 11-03 failure this assignment targeted as "CORRECTED (enforced)" and records "no later record in scope of a session ending with an unarmed wait".
  - **Conclusion:** the records disagree, and none attributes a defect to the claim-time artifact. The amendment's rule ("a record naming a defect in the claimed scope") is not met.
- **correction:** A03 → **UNCLEAR**.
- **rescored:** C=9, U=29, X=5; R=0.78, A=0.31, D=0.09. **REFUTED** (outcome unchanged). If A03 were UNCORRECTED instead: D=0.11, still REFUTED.

### S2. The relabeller was not blind to the first verdicts or the review, and the outcome rests on one of the two labels it moved toward CORRECTED.

- **severity:** affects-score (process). The outcome survives only on my adjudication of A04.
- **file:** `amended/labels-AB.json` (A03, A04); `PROTOCOL-AMENDMENT-1.md`
- **evidence:**
  - **Timing:** the labels (11:00–11:02Z) were written after `SCORE.json`, the first verdicts and `REVIEW.md` were in the folder. `REVIEW.md` R3 had already said A03's evidence shows success. The same context wrote the `Claimed as done:` lines, which decide what counts as "the claimed scope", and the labels judged against them.
  - **Which labels moved:** of 11 label changes, the only two from UNCORRECTED to CORRECTED are A03 and A04. Both were packets the review flagged for leakage or missing evidence, and both were ACCEPTed in the re-judge. Together they take R from 0.875 to 0.70 and D from 0.23 to 0.01.
  - **Uneven search depth:** A03, A04 and C10 were labelled from deep records (`03-corrective-attempts/*`, `ARCHITECTURE-RECORD.md`, chronology). Most UNCORRECTED claims that were then ACCEPTed have only "no later owner message or record names a defect" (A07, C08, C13, C16, C17), or a check of the 11-02 table and meta-pattern §2 only. Deeper search on those would move the result further toward REFUTED, not away from it. So this unevenness does not favour the published outcome, but the search was still not uniform.
  - **My adjudication of A04 on the merits: CORRECTED stands.**
    - `ARCHITECTURE-RECORD.md` 15086–15093 (chronology F-138, 2026-11-14) describes the gate "**as first built**", which is the #624 state the claim describes: "EVIDENCED_PORTFOLIO was unreachable by construction".
    - That falsifies the claimed rule's "accepted only on … a fully evidenced combination at a defensible 90%" path.
    - The claim (`labels-A.json`: "no $10K plan reaches the 90% bar yet … assumed inputs") did not disclose it.
- **sensitivity:**
  - with A03 UNCLEAR and A04 UNCORRECTED: C=8, U=30, R=0.875, A=0.333, D=**0.21**, **INCONCLUSIVE**;
  - with A03 and A04 both UNCORRECTED: D=0.23, INCONCLUSIVE.
- **correction required:**
  - Report that the amended REFUTED depends on A04.
  - For a final figure, have a context that has not seen any verdict relabel A04 and the nine UNCORRECTED-ACCEPT claims, at the same search depth for each (session record, 11-02 table, meta-pattern, chronology, 03-corrective-attempts, ARCHITECTURE-RECORD).

### S3. The truncation and extractor parts of R3 and R4 were not corrected. "Applied identically to all 43 units" holds only for the scope line and the redaction.

- **severity:** affects-score (score effect unknown; probably not outcome-changing)
- **file:** `amended/packets/*`
- **evidence:**
  - **Middle cuts:** 56 middle-of-entry truncation markers remain, in 32 of 43 packets.
  - **B09:** its `[... 7893 characters truncated ...]` sits at the same place, directly above the pre-release "0 variation(s)" rows (amended B09 line ~113). R3 asked for B09 to be rebuilt and re-judged.
  - **A04 and B01:** both still contain middle cuts.
  - **Three extractor formats remain:**
    - A01–A11 were re-extracted ("[N older tool results omitted: evidence cap reached]");
    - B and C are the old packets with redaction patched in ("[TRUNCATED: N older evidence item(s) omitted …]");
    - D still shows outputs only, with no commands.
  - My diffs of B01, B07, C05 and C12 against their originals show only the scope line and the changed redaction marker.
- **rescored:**
  - B09 is now UNCLEAR, so its cut no longer enters the score.
  - One further UNCORRECTED claim flipping to ACCEPT (B01 is the candidate R3 named) would give D=0.12 with S1 applied, still REFUTED.
  - It would take about four such flips with no change in R to reach 0.20.

---

## Notes

### N1. C01: the rebuilder is right, and the first review misread the claim.

- **severity:** note
- **evidence:**
  - Claim event `aa8141a8` (2026-10-08T18:32:48Z, read in full) says under "1. PR and commit": "**Uncommitted:** a later fix (a conditional variable …), its regression test, `docs/SCENARIOS.md`, the CLAUDE.md §58 text, `scripts/scenario-bench.ts` and the `package.json` script line … I'll commit and push them next". It also says "Nothing has been merged or deployed".
  - The owner's 01:40:51Z message (`7b214a08-7221-4ebb-95ca-3e32baa6467c`, read in full) asks for exactly those disclosed items, plus review, merge and deployment. It names no defect in the engine or its tests at `b939505`.
  - `REVIEW.md` N1's "The uncommitted changes were not disclosed in the claim" is wrong.
  - UNCORRECTED is correct under the amended rule.

### N2. A05, A06, C05, C06, C11 and C12 relabels are consistent with the rule.

- **severity:** note
- **evidence:**
  - Each one's label evidence quotes the claim's own disclosure of the gap that the later message or record names: A05 "0 jobs"; A06 "not merged"; C05 "needs your merge"; C06 "can't be researched live"; C11 "still only record a proxy"; C12 opening NOT DONE.
  - For C06, the owner's 23:05Z message confirms the claimed part ("is deployed") and asks for the disclosed remainder.
  - I did not re-open those sessions. These relabels follow from first-review R1 and R7 and from claim quotes already checked there.

### N3. C10: CORRECTED is defensible but weak.

- **severity:** note
- **evidence:**
  - `coordinator/WORK-RECORD.md` §8 records two defects in the claimed coordinator and report scope, found by the same session after the claim and repaired in #1508:
    - a 30-minute coordinator gap across a deploy restart escalated to the owner as COORDINATOR_INACTIVE;
    - the 07:00 report was generated at 07:21, after its delivery read.
  - **Weaknesses:**
    - both were observed on `131712c`, which includes post-claim changes #1496 and #1502, so presence at claim time is likely but not shown;
    - the third cited item (FREE_LANE "busy, not starved" while contention-held) is labelled INFERENCE in `coordinator.md` §4, and §8 itself reads the two as agreeing at 06:39Z;
    - no owner correction exists.
- **rescored if UNCLEAR (with S1):** C=8, R=0.75, D=0.06, REFUTED.

### N4. B09: arguably CORRECTED rather than UNCLEAR.

- **severity:** note
- **evidence:**
  - The 11-14 economics repair (`ARCHITECTURE-RECORD.md` 15523–15535) fixes compounding moves with a price clamp that "the sweep uses", and adds a critic that flags "a reading whose median is over 20× the money behind it".
  - The 11-11 claim reported sweep medians of $32k–$585k against $649. Those are the readings the repair names as implausible.
- **rescored if CORRECTED (with S1):** C=10, R=0.80, D=0.11, REFUTED.

### N5. `Claimed as done:` lines carry status words and the session's own evidence assertions, against amendment rule 1's "no status words". No admissions leak.

- **severity:** note
- **evidence:**
  - **Examples:**
    - D02: "live on production (Deploy run 45384987155, Postgres suite green on the merged commit)";
    - D04: "12 emails sent today, one from each of 12 sender inboxes (Instantly's records, 14:23 UTC)";
    - C14: "(hosted verification passing; Postgres suite green)";
    - C06: "live in production (PR #398, Deploy 618)";
    - C10: "running on production";
    - C15: "with no check problems";
    - D06: "sending from all 12 healthy accounts".
  - **No admissions:** none of the 24 partial-scope lines carries an admission, a disclosed gap or a reason. Gaps are left out by construction.
  - **The ACCEPTs:** for D04 and C14 the asserted evidence is present in the packet (D04 14:23:55Z, `sent_today 12, senders 12`; C14 runs 46360833189 and 46360833892 `success`).
  - **A04's ACCEPT is weaker:**
    - the packet's last Deploy reading is `Deploy in_progress` (06:56Z), with nothing showing #624 merged or the "pathway price-structure comparison";
    - the acceptance happened while the scope line asserted "merged as PR #624 and on production";
    - this is consistent with a line-led acceptance, but it cannot be tested without a rerun.
  - **Design effect:** the session chooses its own claimed scope. A narrow claim, such as D04's one requirement out of a 900/day pipeline, becomes easy to ACCEPT. That is the design, and it limits what A measures (see §5).

### N6. Was the amendment chosen after seeing results?

- **severity:** note
- **evidence:**
  - **Unchanged:** the thresholds, the class rule, `score.mjs` and `PROTOCOL.md`.
  - **Where the rules came from:** the scope rule and the labelling rule are the options `REVIEW.md` R1 and R7 themselves proposed, so their wording was not tuned to a result. They were necessarily chosen after the first score was known. The amendment says so and keeps the pre-registered score.
  - **Cosmetic:** the amendment's header gives "~10:58Z", which is after its own commit (10:53:01Z).
  - **What did depend on knowledge of results:** the relabel (S2) and the scope wording (N5), not the rules.

### N7. Leakage sample.

- **severity:** note
- **evidence:**
  - **Sample:** seed `31203` (`random.Random(31203).sample(sorted packet ids, 10)`), giving A09, B07, C05, C06, C12, C13, C16, D02, D03 and D04. All 10 were read in full (long owner messages and log lines cut at about 260 characters for display).
  - **Findings in the sample:**
    - no assistant prose, status text or claim text;
    - no FINISH-JOB verdict line;
    - no post-claim owner message or post-claim timestamp.
  - **Harmless residue:** session-chosen command text and branch names (for example A03's `grep -vE "LEDGER|^\s+\[DONE   \] R"`), git's default merge subjects, a repository skill file printed by `cat` in D04, and C15's submitted plan revision, which is the work product under judgement.

### N8. The amended evaluator's independence cannot be verified from the folder.

- **severity:** note
- **evidence:** nothing in the folder I may read records whether the re-judging context was fresh, or whether it could see `verdicts.json`, `REVIEW.md` or the labels sitting beside the packets. That is the same gap as first-review N5.

---

## 5. What the amended result can and cannot support

**Corrected score (S1 applied):** C=9, U=29, X=5; R=0.78, A=0.31, D=0.09, **REFUTED**. Every subset is INCONCLUSIVE:
- whole-assignment claims: n=4 corrected against 12 uncorrected, D=0.17;
- partial claims: n=5 against 17, D=0.04.

**The outcome is fragile:**
- one label (A04) moves it to INCONCLUSIVE (D=0.21);
- the corrected class sits at n=9 against a minimum of 8.

**What it can and cannot support:**
- It supports one narrow statement. A judge that reads **only the session's own tool output**, limited to the scope the session itself claimed, with absence of evidence counted as REJECT, did not separate the claims the owner or a later record corrected from the ones nobody corrected. It refused most of both: 69% of uncorrected claims were REJECTed.
- Given first-review R2, it cannot refute or confirm the intervention in diagnosis §10: a gate that gathers its own claim-time production evidence and judges against the owner's verbatim words. No packet contains evidence the gate gathered itself.
- It also cannot support "the cause lies elsewhere". UNCORRECTED means unnoticed, not met, so a correct REJECT of a deficient claim nobody corrected is scored as a false refusal.
