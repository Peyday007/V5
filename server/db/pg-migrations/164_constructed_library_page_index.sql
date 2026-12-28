-- The constructed library is read in project order and paged by this key.
CREATE INDEX IF NOT EXISTS idx_monetization_paths_constructed_page
  ON monetization_paths (project_id, created_at, id)
  WHERE design_signature IS NOT NULL;
