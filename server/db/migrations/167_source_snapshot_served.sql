-- How often a saved snapshot was served without a network read (§126; planning-system release 03).
-- `check_count` counts network reads that confirmed the same text; a read answered from the saved store left no
-- trace, so a goal's saved-versus-network reads could not be reported. Counted per snapshot, never per caller.
ALTER TABLE source_snapshots ADD COLUMN served_count INTEGER NOT NULL DEFAULT 0;
