-- Research attribution follows candidate IDs to their linked openings.
CREATE INDEX IF NOT EXISTS idx_cash_needs_candidate_opening
  ON cash_needs (candidate_id, opportunity_id)
  WHERE opportunity_id IS NOT NULL;
