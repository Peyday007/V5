# Brain architecture program (Factory program, §96/§97)

Scope: `objectives/programs/brain-architecture/release-01.md` (201,796 bytes; 41 `##` sections; "Working draft
v1.4 — November 9, 2026 … OPEN FOR ADDITIONS. NOT APPROVED AS A FINAL IMPLEMENTATION SPECIFICATION"),
`release-01.map.json` (175 mapped requirements), `server/services/factory/program/`, §96, §97. Labels per
`../CONVENTIONS.md`.

## 1. Problem and why chosen

- REPORTED (§96, `docs/ARCHITECTURE-RECORD.md`): "Nothing sat above a campaign. A large architecture had to be cut into
  dozens of objectives by hand, and every cut was a place a requirement could fall out unseen … 'all PRs merged' was the
  only reading of done." The program layer stores the source verbatim, splits it into items, refuses an omitted
  normative item, and declares DONE only when every requirement is verified on production.
- REPORTED (`release-01.md` R01-B): "Protect full-spec coverage and establish one program-level implementation owner.
  … Do not ask Factory to swallow 25,000 words in one prompt and trust its summary."
- FACT: filed as the first program on 2026-11-09 (`d86c8f69a`).

## 2. What was implemented

- FACT: program layer under `server/services/factory/program/` (migrations SQLite 140 / Postgres 131, per §96);
  `program-status` printing each unverified requirement's last production answer (`4b7c7dafe`, #991); "a reopened
  requirement is asked again at every new revision" (`4b861f736`); cash-goal ledger status beside architecture coverage
  (`dcd5b1acf`).
- FACT: `release-01.map.json` holds 175 requirements, each with `existing`, `missingWork`, `verification`, `priority`;
  no status field is stored in the repository (status lives in database rows not read here).
- FACT: the folder has no `WORK-RECORD.md` and no `LEDGER.md`, unlike the four later programs.

## 3. Production record

- UNKNOWN: current per-requirement verification status of the 175 requirements (database; production not queried).
- REPORTED (`autonomous-engineering/evidence/factory-delegation-audit-2026-12-02.md:113-117`): "Program repairs
  ('Repair requirement X … failed its checks after release') are 17 PRs. 1 was verified (#640). 11 were merged by the
  owner account, unverified … 4 are open on no grant … Some requirements recur after a merged repair: OPP-04
  (#879 merged → #1351 open), RES-15-5 (#1026, #1054 merged → #1066 open), AUTO-20-1 (#912 → #924), CAP-16-3
  (#993 → #1232 *'3 repairs did not hold'*)."
- REPORTED (`release-01.md` R01-C): two independent statuses were required (cash goal; architecture coverage). The
  later owner programs of 2026-11-30 → 12-03 (planning-system, research-system, failure-prevention,
  instruction-fidelity, execution-reliability, coordinator, autonomous-engineering) were filed as separate programs in
  `objectives/programs/`, not as releases of this program. FACT: `git log -- objectives/programs/brain-architecture`
  shows one commit (`d86c8f69a`).
- INFERENCE: §97's rule "a specification grows by releases" was not used for the later corrective work; each new owner
  message became a new program with its own record format, ledger generator and governing intent (or none).

## 4. Verdict

**Unknown (production status); superseded in practice.** The program layer exists and its requirement-recurrence
signal works (it reopened requirements whose repairs did not hold). Its repairs were mostly merged without
verification. The program was not the vehicle for the later engineering programs, which bypassed its single
traceability owner.
