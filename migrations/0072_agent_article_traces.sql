-- Queryable summary index for per-article Agent chain-of-thought and execution telemetry;
-- full turn-by-turn CoT, visible text, and tool call payloads live in R2 (`r2_key`).
CREATE TABLE agent_article_traces (
  trace_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  article_kind TEXT NOT NULL CHECK (article_kind IN (
    'filing-report',
    'business-guide-doc',
    'business-guide-overview',
    'business-tree',
    'valuation',
    'public-research'
  )),
  ticker TEXT,
  article_key TEXT NOT NULL,
  article_version TEXT,
  subject_label TEXT,
  profile TEXT,
  mode TEXT,
  status TEXT NOT NULL,
  settled_by TEXT,
  model TEXT,
  effort TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  total_duration_ms INTEGER NOT NULL DEFAULT 0,
  llm_duration_ms INTEGER NOT NULL DEFAULT 0,
  tool_duration_ms INTEGER NOT NULL DEFAULT 0,
  aux_duration_ms INTEGER NOT NULL DEFAULT 0,
  turns INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  tool_errors INTEGER NOT NULL DEFAULT 0,
  compactions INTEGER NOT NULL DEFAULT 0,
  review_rounds INTEGER NOT NULL DEFAULT 0,
  render_rounds INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  uncached_input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  has_thinking INTEGER NOT NULL DEFAULT 0,
  tools_json TEXT NOT NULL DEFAULT '{}',
  r2_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS agent_article_traces_lookup
  ON agent_article_traces(article_kind, ticker, article_key, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_article_traces_version
  ON agent_article_traces(article_kind, ticker, article_key, article_version, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_article_traces_run
  ON agent_article_traces(run_id);
CREATE INDEX IF NOT EXISTS ai_usage_run_id
  ON ai_usage(run_id, at);
