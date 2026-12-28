-- Intake history belongs to the same owner and expires with the existing seven-day source row.
-- Keep the original public lead plus hashes of the editions that described this development.
ALTER TABLE portfolio_news_sources ADD COLUMN intake_json TEXT CHECK(intake_json IS NULL OR json_valid(intake_json));
