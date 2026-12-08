-- Configurable underlying LLM providers and active default provider selection.
-- When no row is active (or before migration), deployment defaults remain DeepSeek.
CREATE TABLE ai_providers (
  provider_id TEXT PRIMARY KEY CHECK (provider_id IN ('deepseek', 'openrouter')),
  base_url TEXT NOT NULL,
  api_key TEXT NOT NULL DEFAULT '',
  default_analysis_model TEXT NOT NULL,
  default_reasoning_model TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  updated_at TEXT NOT NULL
);
