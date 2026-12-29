CREATE TABLE goals_read_admission (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  run_attempt INTEGER NOT NULL,
  revision TEXT NOT NULL,
  machine TEXT NOT NULL,
  slot INTEGER NOT NULL DEFAULT 1 CHECK (slot = 1),
  settled_at TEXT,
  replacement_receipt TEXT,
  UNIQUE (run_id, run_attempt)
);

CREATE UNIQUE INDEX goals_read_admission_active ON goals_read_admission (slot)
  WHERE settled_at IS NULL;

-- Old detached reads did not register. Keep the initial slot held until an
-- independently reviewed transition records that those reads were fenced.
INSERT INTO goals_read_admission (id, run_id, run_attempt, revision, machine)
  VALUES ('legacy-hold', '', 0, '', '');
