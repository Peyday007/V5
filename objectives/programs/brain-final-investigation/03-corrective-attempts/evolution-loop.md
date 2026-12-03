# Evolution engine / self-improvement loop (§87, §109, §111, §115)

Scope: `server/services/improvement/` (5,210 lines), `server/domain/improvement.ts` (1,052 lines),
`server/services/evolution/` (780 lines), `server/domain/evolution.ts` (452 lines), `evolution-eval.yml`,
`server/services/engineering/cycle.ts` (§115), Hermes / the operator (§106, §109). Labels per `../CONVENTIONS.md`.

## 1. Problem and why chosen (REPORTED, `docs/ARCHITECTURE-RECORD.md`)

| § | date | problem | shape chosen |
|---|---|---|---|
| §87 | 2026-11-03 | "Every piece existed and nothing connected them"; routines answered NO_WORK while the free lane failed 364 of 436 fragments; nothing submitted Brain work to Factory except a person | one register keyed by weakness; detection thresholds (15 occurrences, 10%); archive first; Factory; baseline 72 h; z-test after 12 h; KEPT / KEPT_NO_EFFECT / REVERTED; ≤3 attempts |
| §109 | 2026-11-12 | operator's `submit_fix` had no register row, no measurement; "Do not treat a merged pull request as proof" | director: diagnose → decide intervention → commission → route → measure → RESOLVED only on KEPT |
| §111 | 2026-11-15 | "Of the operator's first nine commissions none was RESOLVED"; one approach per deficiency | ≥2 alternative variants per deficiency; hidden-case evaluator; selection by code; approach statistics and retirement |
| §115 | 2026-11-22 | nothing measured the whole engineering cycle | forge-derived cycle stages; limiting stage becomes a deficiency; `ENGINEERING_CYCLE_HOURS_MEDIAN` |

INFERENCE: each section was added because the previous one did not produce verified improvements; none of the four
replaced its predecessor, they compose (§111 "extends §87 and §109; it adds no second register").

## 2. Production record

| reading | value | source |
|---|---|---|
| §87 first pass | "most of a day's 246 citation drops predated the fix shipped at 17:20Z" — detection lagged a manual fix | REPORTED §87 text |
| §111 on 2026-11-16 05:40Z | "Experiments initiated / completed / alternatives rejected / adopted: 0 / 0 / 0 / 0"; "Verified improvement cycles 0"; six evaluator plumbing defects fixed that night (e.g. "every result carried sha 'unknown'", so "no baseline ever matched production") | REPORTED `docs/evolution/CHECKPOINT-8H-2026-11-16.md:3,13,17-26,57` |
| research rounds abandoned | "116 research rounds abandoned in 7 days" (11-16, dfx_2b21d109a13d) → "162 rounds ABANDONED in 7 days" (12-03) | REPORTED CHECKPOINT-8H §D; `AUDIT-consolidation…T0430Z.md` §11 item 3 |
| operator diagnosis | 4 code root-cause questions sent to web research and closed REJECTED | REPORTED `autonomous-engineering/WORK-RECORD.md` §1 |
| regression detection | 5 revert campaigns opened on measured regressions (z = 2.27, −2.29, −1.97, −5.50, 2.56); 1 merged | REPORTED `factory-delegation-audit…:90-95` |
| follow-up after merged attempts | 7 chains where a new attempt opened after an earlier one merged (metric did not move) | REPORTED same, "Automatic follow-up attempts" |
| §115 | RELEASE_QUEUE 72% of critical path, median 166 min; cycle median 7.3 h (72 h to 2026-12-03 01:46Z); deficiency dfx_9f48b5843ef7 | REPORTED `REPORT-surge…` §A row 3, §H |
| §115 correction | release-on-push (2026-12-03) implemented by a session, not by the loop | FACT `51ea7acba`; `release-on-push.yml:8-10` cites the deficiency |
| verified improvements | count of KEPT / ADOPT on production: UNKNOWN (database not read). No file in the repository reports an ADOPT. | UNKNOWN |
| 0.90 target | the planning-reliability suite's `target: 0.9` came from the model-written COMPLETION-SPEC; the director turned it into CAPABILITY_BELOW_TARGET work and Factory variant objectives | REPORTED `instruction-fidelity/WORK-RECORD.md:28-33` |

## 3. Analysis

- INFERENCE: the measurement half of the loop works (it detects regressions with statistics, notices that merged
  fixes did not move metrics, and names the limiting stage). The actuation half depends on Factory (see
  `factory-repair-path.md`): plan bins stalled, grants missing, rollback impossible, release lane red.
- INFERENCE: the loop optimized benchmark targets that were themselves proxies (the 0.90 target) until §128 removed
  them on 2026-12-01; a self-improvement loop amplifies whatever target it is given.
- INFERENCE: §115 identified the release queue as the bottleneck; the correction arrived through an owner-ordered
  session program ~11 days later rather than through the loop that named it.

## 4. Verdict

**Suppressed / unknown.** Measurement and detection are real (REPORTED, with statistics). No repository evidence of a
completed adopt-and-verify cycle on production. Same category (abandoned research rounds, idle capacity) recurred over
the whole period the loop existed.
