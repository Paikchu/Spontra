-- Keep the first verified brief readable while a separate review is in progress.
ALTER TABLE sec_activity ADD COLUMN review TEXT;
ALTER TABLE sec_activity ADD COLUMN review_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sec_activity ADD COLUMN historical INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sec_activity ADD COLUMN material_version TEXT;
CREATE INDEX sec_activity_review ON sec_activity(ticker,retry_at)
 WHERE review IS NULL AND summary IS NOT NULL AND historical=0;
