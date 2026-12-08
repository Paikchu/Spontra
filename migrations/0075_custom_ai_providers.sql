-- Allow up to 3 user-defined LLM providers with pre-fetched reasoning effort capabilities,
-- expand ai_tool_settings efforts to include 'off' and 'minimal', and store provider_id per tool.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE ai_providers_next (
  provider_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key TEXT NOT NULL DEFAULT '',
  default_analysis_model TEXT NOT NULL,
  default_reasoning_model TEXT NOT NULL,
  supported_efforts TEXT NOT NULL DEFAULT '[]',
  default_effort TEXT,
  effort_source TEXT NOT NULL DEFAULT 'catalog',
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

INSERT INTO ai_providers_next (
  provider_id,
  display_name,
  base_url,
  api_key,
  default_analysis_model,
  default_reasoning_model,
  supported_efforts,
  default_effort,
  effort_source,
  is_active,
  sort_order,
  updated_at
)
SELECT
  provider_id,
  CASE provider_id
    WHEN 'deepseek' THEN 'DeepSeek'
    WHEN 'openrouter' THEN 'OpenRouter'
    ELSE provider_id
  END AS display_name,
  base_url,
  api_key,
  default_analysis_model,
  default_reasoning_model,
  CASE provider_id
    WHEN 'deepseek' THEN '["low","high","max"]'
    WHEN 'openrouter' THEN '["off","low","medium","high"]'
    ELSE '["low","medium","high"]'
  END AS supported_efforts,
  CASE provider_id
    WHEN 'deepseek' THEN 'high'
    WHEN 'openrouter' THEN 'medium'
    ELSE 'high'
  END AS default_effort,
  'catalog' AS effort_source,
  is_active,
  CASE provider_id WHEN 'deepseek' THEN 0 ELSE 1 END AS sort_order,
  updated_at
FROM ai_providers;

DROP TABLE ai_providers;
ALTER TABLE ai_providers_next RENAME TO ai_providers;

CREATE TABLE ai_tool_settings_next (
  tool TEXT PRIMARY KEY,
  provider_id TEXT,
  model TEXT,
  effort TEXT CHECK (effort IS NULL OR effort IN ('off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')),
  updated_at TEXT NOT NULL
);

INSERT INTO ai_tool_settings_next (tool, provider_id, model, effort, updated_at)
SELECT tool, NULL AS provider_id, model, effort, updated_at
FROM ai_tool_settings;

DROP TABLE ai_tool_settings;
ALTER TABLE ai_tool_settings_next RENAME TO ai_tool_settings;
