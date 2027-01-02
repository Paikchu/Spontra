-- 1. Retire any older duplicate active runs for the same subject_key before enforcing
--    single active run per subject_key for business, earnings, and expectations
--    (matching existing partial unique indexes on valuation and news).
UPDATE research_runs
SET status = 'failed',
    error_message = COALESCE(error_message, '同标的并发研究已收口，保留最新任务。'),
    completed_at = COALESCE(completed_at, updated_at)
WHERE skill_id IN ('business', 'earnings', 'expectations')
  AND status IN ('planning', 'awaiting_plan_approval', 'running', 'writing')
  AND EXISTS (
    SELECT 1
    FROM research_runs newer
    WHERE newer.subject_key = research_runs.subject_key
      AND newer.skill_id IN ('business', 'earnings', 'expectations')
      AND newer.status IN ('planning', 'awaiting_plan_approval', 'running', 'writing')
      AND (
        newer.created_at > research_runs.created_at
        OR (newer.created_at = research_runs.created_at AND newer.run_id > research_runs.run_id)
      )
  );

CREATE UNIQUE INDEX IF NOT EXISTS research_runs_report_active_subject_idx
  ON research_runs(subject_key)
  WHERE skill_id IN ('business', 'earnings', 'expectations')
    AND status IN ('planning', 'awaiting_plan_approval', 'running', 'writing');

-- 2. Record the publication baseline observed at run launch for publication CAS checks.
ALTER TABLE research_runs ADD COLUMN base_publication_id TEXT;

-- 3. Append-only company research memory table (eliminates read-modify-write races in sec_cache).
CREATE TABLE IF NOT EXISTS research_memory_entries (
  ticker TEXT NOT NULL,
  run_id TEXT NOT NULL,
  publication_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  data_as_of TEXT NOT NULL,
  known_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (ticker, run_id)
);

CREATE INDEX IF NOT EXISTS research_memory_entries_ticker_cutoff_idx
  ON research_memory_entries(ticker, known_at, data_as_of);
