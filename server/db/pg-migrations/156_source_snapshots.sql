-- ---------------------------------------------------------------------------
-- SAVED SOURCE SNAPSHOTS (2026-11-30, §126; SQLite 165)
-- ---------------------------------------------------------------------------
--
-- `brain_fetch_source` and the free research lane opened every page afresh for
-- every fragment and kept nothing but a SOURCE_ACCESS event: the same pricing
-- page was fetched, parsed and handed to a model once per question that cited
-- it. A snapshot is one distinct text Brain read at one URL: its URL, when it
-- was first retrieved and last confirmed, its hash, the route that read it and
-- the item it was first read for. The same text seen again confirms the row
-- (`last_checked_at`, `check_count`); a different text is a new row, and the
-- older one is marked superseded, never overwritten (invariant 17).
-- ---------------------------------------------------------------------------

CREATE TABLE source_snapshots (
  id TEXT PRIMARY KEY,
  url_key TEXT NOT NULL,
  requested_url TEXT NOT NULL,
  final_url TEXT NOT NULL,
  status INTEGER,
  content_type TEXT,
  sha256 TEXT NOT NULL,
  text TEXT NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0,
  total_chars INTEGER NOT NULL DEFAULT 0,
  method TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  last_checked_at TEXT NOT NULL,
  check_count INTEGER NOT NULL DEFAULT 1,
  supersedes_id TEXT,
  superseded_at TEXT,
  caller TEXT NOT NULL,
  project_id TEXT,
  work_item_id TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_source_snapshots_text ON source_snapshots (url_key, sha256);
CREATE INDEX idx_source_snapshots_current ON source_snapshots (url_key, superseded_at, retrieved_at);
