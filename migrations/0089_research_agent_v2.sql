-- Spontra Agent architecture refactor v2:
-- 1. Create research_skills, research_runs, research_steps, research_publications, research_current_publications.
-- 2. Drop retired legacy report/analysis/translation/tag/valuation/public-research tables (no legacy compatibility).
-- 3. Remove retired task rows from pipeline_due, ai_tool_settings, sec_cache, and pipeline_versions.

CREATE TABLE IF NOT EXISTS research_skills (
  skill_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  display_name TEXT NOT NULL,
  provider_id TEXT,
  model_id TEXT NOT NULL,
  reasoning_effort TEXT NOT NULL DEFAULT 'high',
  web_search_enabled INTEGER NOT NULL DEFAULT 1,
  max_wall_ms INTEGER NOT NULL DEFAULT 1200000,
  max_tokens INTEGER NOT NULL DEFAULT 3000000,
  max_searches INTEGER NOT NULL DEFAULT 16,
  max_followup_rounds INTEGER NOT NULL DEFAULT 2,
  default_objective TEXT NOT NULL,
  instructions_md TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  PRIMARY KEY (skill_id, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS research_skills_active_idx
  ON research_skills(skill_id) WHERE is_active = 1;

CREATE TABLE IF NOT EXISTS research_runs (
  run_id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  skill_version INTEGER NOT NULL,
  trigger_mode TEXT NOT NULL,
  subject_key TEXT NOT NULL,
  ticker TEXT NOT NULL,
  accession_number TEXT,
  source_fingerprint TEXT,
  objective TEXT NOT NULL,
  reference_inputs_json TEXT,
  status TEXT NOT NULL,
  plan_json TEXT,
  plan_revision INTEGER NOT NULL DEFAULT 0,
  followup_round INTEGER NOT NULL DEFAULT 0,
  max_followup_rounds INTEGER NOT NULL DEFAULT 2,
  progress_summary TEXT,
  sources_read_json TEXT,
  model_calls INTEGER NOT NULL DEFAULT 0,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  searches_used INTEGER NOT NULL DEFAULT 0,
  execution_ms INTEGER NOT NULL DEFAULT 0,
  publication_id TEXT,
  error_message TEXT,
  parent_run_id TEXT,
  created_at TEXT NOT NULL,
  execution_started_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS research_runs_status_idx ON research_runs(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS research_runs_ticker_idx ON research_runs(ticker, skill_id, created_at DESC);
CREATE INDEX IF NOT EXISTS research_runs_subject_idx ON research_runs(subject_key, created_at DESC);

CREATE TABLE IF NOT EXISTS research_steps (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  phase TEXT NOT NULL,
  step_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE IF NOT EXISTS research_publications (
  publication_id TEXT PRIMARY KEY,
  subject_key TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  ticker TEXT NOT NULL,
  accession_number TEXT,
  version_number INTEGER NOT NULL,
  run_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  toc_json TEXT NOT NULL,
  body_r2_key TEXT NOT NULL,
  materials_r2_prefix TEXT,
  content_sha256 TEXT NOT NULL,
  data_as_of TEXT NOT NULL,
  published_at TEXT NOT NULL,
  UNIQUE(subject_key, version_number)
);
CREATE INDEX IF NOT EXISTS research_publications_list_idx
  ON research_publications(skill_id, ticker, published_at DESC);

CREATE TABLE IF NOT EXISTS research_current_publications (
  subject_key TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  ticker TEXT NOT NULL,
  accession_number TEXT,
  publication_id TEXT NOT NULL,
  version_number INTEGER NOT NULL,
  published_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS research_current_ticker_idx
  ON research_current_publications(ticker, skill_id, published_at DESC);

-- Drop retired legacy report/analysis/translation/tag/valuation/public-research tables.
DROP TABLE IF EXISTS analysis_artifact_translations;
DROP TABLE IF EXISTS analysis_artifact_checks;
DROP TABLE IF EXISTS analysis_artifact_versions;
DROP TABLE IF EXISTS analysis_artifacts;
DROP TABLE IF EXISTS i18n_strings;
DROP TABLE IF EXISTS scheduled_translation_company;
DROP TABLE IF EXISTS sec_filing_summaries;
DROP TABLE IF EXISTS filing_analyses;
DROP TABLE IF EXISTS filing_run_summary;
DROP TABLE IF EXISTS sec_analysis_jobs;
DROP TABLE IF EXISTS sec_memory_events;
DROP TABLE IF EXISTS business_map_current;
DROP TABLE IF EXISTS business_map_versions;
DROP TABLE IF EXISTS business_map_documents;
DROP TABLE IF EXISTS business_classifications;
DROP TABLE IF EXISTS sec_business_links;
DROP TABLE IF EXISTS sec_peer_pairs;
DROP TABLE IF EXISTS sec_business_tags;
DROP TABLE IF EXISTS sec_business_units;
DROP TABLE IF EXISTS sec_company_memory_threads;
DROP TABLE IF EXISTS sec_memory_items;
DROP TABLE IF EXISTS sec_memory_jobs;
DROP TABLE IF EXISTS public_research_claim_invalidations;
DROP TABLE IF EXISTS public_research_claims;
DROP TABLE IF EXISTS public_research_dependencies;
DROP TABLE IF EXISTS public_research_runs;
DROP TABLE IF EXISTS public_research_versions;
DROP TABLE IF EXISTS public_research_reports;
DROP TABLE IF EXISTS valuation_current;
DROP TABLE IF EXISTS valuation_versions;
DROP TABLE IF EXISTS valuation_company_inputs;
DROP TABLE IF EXISTS user_valuation_adjustments;
DROP TABLE IF EXISTS agent_article_traces;

-- Clean retired rows from retained infrastructure tables.
DELETE FROM pipeline_due WHERE task NOT IN (
  'collect', 'history', 'reproject', 'maintenance', 'transcript', 'archive', 'filing-material',
  'map-derive', 'archive-prune', 'fundamentals', 'events', 'extract',
  'research-business', 'research-earnings', 'storage-sweep', 'presentation'
);

DELETE FROM ai_tool_settings WHERE tool IN (
  'business-classification', 'business-classification-review',
  'business-tags', 'business-tags-review',
  'memory', 'business-guide', 'valuation', 'filing',
  'topic-router', 'translate', 'artifact-review', 'macro', 'industry'
);

DELETE FROM sec_cache WHERE
  cache_key GLOB 'valuation:*'
  OR cache_key GLOB 'business-guide:*'
  OR cache_key GLOB 'report-topic:*'
  OR cache_key GLOB 'filing-quarter-alias:*'
  OR cache_key GLOB 'filing-shared:*'
  OR cache_key GLOB 'peers:*'
  OR cache_key GLOB 'pipeline:workflow:*'
  OR cache_key GLOB 'pipeline:workflow-failed:*';

UPDATE pipeline_versions
SET payload = json_remove(
  payload,
  '$.valuation',
  '$.translate',
  '$.memory',
  '$.business-classification',
  '$.business-tags',
  '$.peers',
  '$.business-guide',
  '$.filing-analysis'
)
WHERE id = 'tasks' AND json_valid(payload);
