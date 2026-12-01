-- ---------------------------------------------------------------------------
-- INTENT VERDICTS (2026-12-01, objectives/programs/instruction-fidelity release 02, §128)
-- ---------------------------------------------------------------------------
--
-- The instruction referee's verdicts: for one subject (a plan, a revision, a
-- review, a task, a repair, a release, a DONE claim) at one lifecycle
-- transition, ACCEPTED or REJECTED with the first divergence, against one
-- intent version and digest. The latest verdict for a subject decides whether
-- its transition may proceed; a REJECTED verdict blocks finalization, release
-- and DONE until a later ACCEPTED one. Semantic judgments by an independent
-- evaluator are rows of their own (evaluator_kind SEMANTIC).
--
-- Append-only (invariant 17): a correction is a new verdict, never an edit.
-- ---------------------------------------------------------------------------

CREATE TABLE intent_verdicts (
  id                TEXT PRIMARY KEY,
  subject_kind      TEXT NOT NULL,
  subject_ref       TEXT NOT NULL,
  stage             TEXT NOT NULL,
  evaluator_kind    TEXT NOT NULL,
  evaluator         TEXT NOT NULL,
  intent_id         TEXT,
  intent_version    INTEGER,
  intent_digest     TEXT,
  verdict           TEXT NOT NULL,
  first_divergence  TEXT,
  divergences       TEXT NOT NULL DEFAULT '[]',
  created_at        TEXT NOT NULL,
  CHECK (verdict IN ('ACCEPTED','REJECTED','FAITHFUL','DIVERGES')),
  CHECK (evaluator_kind IN ('REFEREE','SEMANTIC'))
);

CREATE INDEX idx_intent_verdicts_subject ON intent_verdicts (subject_kind, subject_ref, created_at);
