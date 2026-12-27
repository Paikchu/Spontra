-- Shared public event findings are separate from the list of private subscribers.
CREATE TABLE research_news_results (
  run_id TEXT PRIMARY KEY REFERENCES research_runs(run_id),
  subject_key TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  completed_at TEXT NOT NULL
);
CREATE INDEX research_news_by_subject ON research_news_results(subject_key, completed_at DESC);
CREATE UNIQUE INDEX research_news_active ON research_runs(subject_key)
  WHERE skill_id = 'news' AND status IN ('planning','awaiting_plan_approval','running','writing');
-- Close the window between checking for a result and reserving the first author.
CREATE UNIQUE INDEX research_news_first ON research_runs(subject_key)
  WHERE skill_id = 'news' AND parent_run_id IS NULL AND status IN ('planning','running','writing','completed');

ALTER TABLE portfolio_news_sources ADD COLUMN research_run_id TEXT;
ALTER TABLE portfolio_news_sources ADD COLUMN candidate_json TEXT;
ALTER TABLE portfolio_news_sources ADD COLUMN next_retry INTEGER NOT NULL DEFAULT 0;
ALTER TABLE portfolio_news_sources ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX portfolio_news_waiting ON portfolio_news_sources(owner_key, next_retry, reviewed_at)
  WHERE candidate_json IS NOT NULL;
