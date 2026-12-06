-- An opening may be filed under the standing research authority rather than a
-- cash sprint: NULL cash_mode_id means "found by the standing discovery, under
-- no sprint" (§34, §124). The SQLite chain's 171 rebuilds the table for the
-- same change.
ALTER TABLE cash_opportunities ALTER COLUMN cash_mode_id DROP NOT NULL;
