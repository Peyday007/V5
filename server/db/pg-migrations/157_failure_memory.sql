-- ---------------------------------------------------------------------------
-- FAILURE MEMORY (2026-12-01, objectives/programs/failure-prevention; SQLite 166)
-- ---------------------------------------------------------------------------
--
-- One shared, permanent record of how Brain fails, read and written by both
-- the planning cycle and the research cycle. The established mechanisms (their
-- invariant, check, tests, repair and reopening conditions) are reviewed code in
-- `server/domain/failureMemory.ts`; what happens at run time is this table:
--
--   OBSERVED       an incident observation (seeded R01-R30, or a new one)
--   CHECKED        a prevention check ran at an entry point (coalesced per
--                  mechanism, check, entry point, cycle and hour: `occurrences`)
--   PREVENTED      a check refused a known bad condition before its effect
--   DETECTED       a check found a bad condition after the fact
--   ALLOWED        a valid condition a check examined and let through
--   INVESTIGATION  a failure (familiar or not) classified and routed
--   REPAIRED / VERIFIED / RESUMED / REOPENED / INVALIDATED / FALSE_POSITIVE
--
-- Append-only (invariant 17): a status is derived from every row, so a
-- reopening never edits an earlier repair and a recent window never erases a
-- lesson. `goal_id` scopes an event to one goal; a lesson that is GENERAL in
-- the catalog protects every goal and every cycle without carrying one goal's
-- terms to another.
-- ---------------------------------------------------------------------------

CREATE TABLE failure_events (
  id              TEXT PRIMARY KEY,
  mechanism_id    TEXT,
  observation_ref TEXT,
  kind            TEXT NOT NULL,
  cycle           TEXT NOT NULL,
  entry_point     TEXT NOT NULL,
  check_id        TEXT,
  goal_id         TEXT,
  project_id      TEXT,
  operation       TEXT,
  resource_ref    TEXT,
  failure_code    TEXT,
  classification  TEXT,
  cause_status    TEXT NOT NULL DEFAULT 'UNKNOWN',
  signature       TEXT NOT NULL DEFAULT '{}',
  evidence_ref    TEXT,
  detail          TEXT,
  work_ref        TEXT,
  occurrences     INTEGER NOT NULL DEFAULT 1,
  overhead_ms     INTEGER NOT NULL DEFAULT 0,
  first_at        TEXT NOT NULL,
  last_at         TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  CHECK (kind IN ('OBSERVED','CHECKED','PREVENTED','DETECTED','ALLOWED','INVESTIGATION','REPAIRED','VERIFIED','RESUMED','REOPENED','INVALIDATED','FALSE_POSITIVE')),
  CHECK (cycle IN ('PLANNING','RESEARCH','ENGINEERING','SHARED')),
  CHECK (entry_point IN ('PREFLIGHT','ASSIGNMENT','ACCEPTANCE','MONITORING','COMPLETION','RECOVERY')),
  CHECK (cause_status IN ('CONFIRMED','SUSPECTED','UNKNOWN'))
);

CREATE INDEX idx_failure_events_mechanism ON failure_events (mechanism_id, kind, last_at);
CREATE INDEX idx_failure_events_goal ON failure_events (goal_id, kind, last_at);
CREATE INDEX idx_failure_events_recent ON failure_events (last_at);
