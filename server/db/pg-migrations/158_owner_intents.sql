-- ---------------------------------------------------------------------------
-- OWNER INTENTS (2026-12-01, objectives/programs/instruction-fidelity, §128)
-- ---------------------------------------------------------------------------
--
-- The authoritative record of what the owner asked, kept apart from every
-- interpretation of it (`server/domain/instructionFidelity.ts`).
--
--   owner_intents        an owner instruction, verbatim, versioned and hash-
--                        chained: `digest` covers the row and `prev_digest`,
--                        so an edit to any stored version is detected on read.
--                        Only an owner instruction is ever written here.
--   intent_requirements  every requirement proposed from an intent, with its
--                        class, quotation, derivation and the gate's decision.
--                        A refused proposal is kept with its refusal.
--   intent_bindings      specifications, plans, tests, forecasts, reviews and
--                        completion claims bound to one intent version and
--                        digest. Whether a binding is current is derived on
--                        read from the governing version; a supersession adds
--                        an INVALIDATED row to failure_events naming why.
--
-- Append-only (invariant 17): nothing here is updated or deleted. The
-- repository (`server/repos/intents.ts`) exposes inserts and reads only.
-- ---------------------------------------------------------------------------

CREATE TABLE owner_intents (
  intent_id           TEXT NOT NULL,
  version             INTEGER NOT NULL,
  verbatim            TEXT NOT NULL,
  source_locator      TEXT NOT NULL,
  actor               TEXT NOT NULL,
  actor_kind          TEXT NOT NULL,
  created_at          TEXT NOT NULL,
  scope               TEXT NOT NULL,
  supersedes_version  INTEGER,
  observable_outcome  TEXT NOT NULL,
  prev_digest         TEXT,
  digest              TEXT NOT NULL,
  PRIMARY KEY (intent_id, version),
  CHECK (actor_kind = 'OWNER')
);

CREATE UNIQUE INDEX idx_owner_intents_digest ON owner_intents (digest);

CREATE TABLE intent_requirements (
  id                    TEXT PRIMARY KEY,
  requirement_id        TEXT NOT NULL,
  intent_id             TEXT NOT NULL,
  intent_version        INTEGER NOT NULL,
  classification        TEXT NOT NULL,
  statement             TEXT NOT NULL,
  quotation             TEXT,
  derivation            TEXT,
  acceptance_evidence   TEXT NOT NULL,
  forbidden_substitutes TEXT NOT NULL DEFAULT '[]',
  affected_components   TEXT NOT NULL DEFAULT '[]',
  criterion             TEXT,
  proposed_by           TEXT NOT NULL,
  decision              TEXT NOT NULL,
  violations            TEXT NOT NULL DEFAULT '[]',
  created_at            TEXT NOT NULL,
  CHECK (classification IN ('OWNER','DERIVED','HISTORICAL','EXAMPLE')),
  CHECK (decision IN ('VALID','STALE','REFUSED'))
);

CREATE INDEX idx_intent_requirements_intent ON intent_requirements (intent_id, intent_version, requirement_id);

CREATE TABLE intent_bindings (
  id               TEXT PRIMARY KEY,
  artifact_kind    TEXT NOT NULL,
  artifact_ref     TEXT NOT NULL,
  intent_id        TEXT NOT NULL,
  intent_version   INTEGER NOT NULL,
  intent_digest    TEXT NOT NULL,
  requirement_ids  TEXT NOT NULL DEFAULT '[]',
  created_at       TEXT NOT NULL
);

CREATE INDEX idx_intent_bindings_intent ON intent_bindings (intent_id, intent_version);
CREATE INDEX idx_intent_bindings_artifact ON intent_bindings (artifact_kind, artifact_ref);
