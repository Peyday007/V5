-- Committed before each potentially billable Firecrawl request.
CREATE TABLE firecrawl_daily_credits (
  utc_day TEXT PRIMARY KEY NOT NULL,
  used BIGINT CHECK (used >= 0)
);

-- Previous versions did not record every attempt before sending. Close the
-- remainder of the cutover UTC day instead of granting a second allowance.
INSERT INTO firecrawl_daily_credits (utc_day, used) VALUES (date('now'), NULL);
