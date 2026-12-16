-- Committed before each potentially billable Firecrawl request.
CREATE TABLE firecrawl_daily_credits (
  utc_day TEXT PRIMARY KEY NOT NULL,
  used BIGINT CHECK (used >= 0)
);

-- Only the backend table owner can manage claims. No API role policies.
ALTER TABLE firecrawl_daily_credits ENABLE ROW LEVEL SECURITY;

-- Previous versions did not record every attempt before sending. Close the
-- remainder of the cutover UTC day instead of granting a second allowance.
INSERT INTO firecrawl_daily_credits (utc_day, used) VALUES (to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD'), NULL);
