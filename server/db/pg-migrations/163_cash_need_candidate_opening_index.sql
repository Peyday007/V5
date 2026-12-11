-- Research attribution follows candidate IDs to their linked openings.
-- The transactional index build may block writes. Bound both the wait for
-- its table lock and the total statement time so contention rolls back cleanly.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX IF NOT EXISTS idx_cash_needs_candidate_opening
  ON cash_needs (candidate_id, opportunity_id)
  WHERE opportunity_id IS NOT NULL;
